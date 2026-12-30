import { useEffect, useRef, useSyncExternalStore } from 'react';
import { AppRegistry, AppState, NativeModules, Platform } from 'react-native';
import type {
  Activity,
  ReceiveRequest,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { isKnown, sumsOf } from '../amount';
import { copy } from '../design/copy';
import { amountsOf } from '../scenes/activity/visual';
import { callingOut } from '../stage/heldRequests';
import { arrivals, seenIn } from '../stage/useIncoming';
import type { Seen } from '../stage/useIncoming';
import { amountText } from '../theme';
import { recordDiagnostic } from './diagnosticLog';
import { loadFacePreference } from './facePreference';
import { lockMayBeOn } from './lock';
import { alertsOn } from './paymentAlerts';
import { loadBalanceHidden } from './useBalanceVisibility';

/**
 * The payment window (docs/BACKGROUND-PAYMENTS.md): a few minutes in which
 * the wallet goes on working after the app leaves the front, because a
 * payment is on its way or a request is waiting to be paid.
 *
 * Paying a request from another app on the same phone is the everyday case:
 * make it, copy it, switch. Android cuts an app's network five seconds after
 * it leaves the screen and React Native stops its timers sooner than that,
 * so the payment used to reach a phone that could no longer answer (#68).
 *
 * This decides when a window is worth having, and ends it. As the app goes
 * to the background it asks native code for one, if there is something to
 * wait for (`waitingFor`). Android starts a foreground service, which starts
 * the headless task registered here, and the window is open for as long as
 * that task runs: until the app is back, until nothing is left to wait for,
 * or for WINDOW_MS. With nothing to wait for the app leaves as it always
 * has, and the phone rests.
 *
 * A build with no native half, an iPhone's and the one under Jest, never
 * opens a window, and everything here answers as if the app had simply been
 * left.
 */

/** The task PaymentWindow.kt starts. */
export const WINDOW_TASK = 'ChicoryPaymentWindow';

/** Android allows about three minutes, and its half ends at 170 seconds. */
export const WINDOW_MS = 165_000;

/** How long after a request was made, copied or shared it is waited for. */
export const REQUEST_FRESH_MS = 15 * 60_000;

/**
 * How long after a payment went out it is waited for. One stuck for longer
 * is not helped by three more minutes each time the app is left.
 */
export const SEND_FRESH_MS = 10 * 60_000;

/**
 * How long the window stays once the last thing it waited for is done, so
 * the engine can finish what it owes its peer for the payment.
 */
export const SETTLE_MS = 5_000;

/** How often the wallet is read while the window is open. */
export const WINDOW_READ_MS = 5_000;

/** How long a request just made is taken on trust, before a read shows it. */
const UNREAD_MS = 60_000;

interface NativeWindow {
  open(title: string, body: string): void;
  cancel(): void;
  received(title: string, body: string): void;
  clearReceived(): void;
}

const native = (): NativeWindow | undefined =>
  Platform.OS === 'android' ? NativeModules.ChicoryPaymentWindow : undefined;

let isOpen = false;
let finish: (() => void) | null = null;
const listeners = new Set<() => void>();

/** Whether a payment window is open now. */
export const paymentWindowOpen = () => isOpen;

/**
 * Whether the wallet may go on reading: the app is in front, or a payment
 * window keeps it connected behind.
 */
export const walletAwake = () => isOpen || AppState.currentState === 'active';

/** Calls `listener` as a window opens and as it ends. */
export function subscribePaymentWindow(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setOpen(next: boolean) {
  if (isOpen === next) return;
  isOpen = next;
  listeners.forEach(listener => listener());
}

/** Ends the window, and lets go of one that has been asked for. */
export function closePaymentWindow() {
  native()?.cancel();
  finish?.();
}

/**
 * The window itself: open until something ends it. Android stops the service
 * as this settles, and with it the timers, so what listens hears the end
 * before it does.
 */
export async function runPaymentWindow(): Promise<void> {
  // Back in front before the service got here.
  if (AppState.currentState === 'active') return;
  finish?.();
  const began = Date.now();
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => finish?.(), WINDOW_MS);
    const end = () => {
      clearTimeout(timer);
      if (finish === end) finish = null;
      resolve();
    };
    finish = end;
    setOpen(true);
  });
  // Another window may have taken over from this one.
  if (!finish) setOpen(false);
  recordDiagnostic({
    phase: 'payment-window',
    message: `open for ${Math.round((Date.now() - began) / 1000)}s`,
  });
}

AppRegistry.registerHeadlessTask(WINDOW_TASK, () => runPaymentWindow);

interface Offered {
  id: string;
  paymentHash: string;
  expiresAt: number;
  at: number;
}

/** Requests handed to someone from this app, by id, while they may be paid. */
const offered = new Map<string, Offered>();

/**
 * A request was made, copied or shared, so it may be paid any moment now. An
 * offline request is left out: the primary holds what is paid to it until
 * the phone is back.
 */
export function offerRequest(
  request: Pick<
    ReceiveRequest,
    'id' | 'paymentHash' | 'expiresAt' | 'offlineReceive'
  >,
) {
  if (request.offlineReceive) return;
  offered.set(request.id, {
    id: request.id,
    paymentHash: request.paymentHash,
    expiresAt: request.expiresAt,
    at: Date.now(),
  });
}

/** For tests only, so each one starts with nothing offered. */
export function clearOfferedRequests() {
  offered.clear();
}

/**
 * Whether a request is still waiting for its payment. A coin seen on its way
 * to its address is waited for no longer: it needs a block, not this phone.
 */
function unpaid(request: Offered, activity: readonly Activity[], now: number) {
  const row = activity.find(
    item =>
      item.receiveRequest?.id === request.id ||
      item.id === request.id ||
      (!!request.paymentHash && item.paymentHash === request.paymentHash),
  );
  if (!row) return now - request.at < UNREAD_MS;
  if (row.kind !== 'request' || row.status !== 'pending') return false;
  const { phase, method } = row.receiveStatus ?? {};
  return !(method === 'bitcoin' && phase && phase !== 'waiting');
}

export type Waiting = 'sending' | 'receiving';

/**
 * What the wallet has to stay connected for, or null. A payment out comes
 * first: one whose call has not answered, or one the history shows neither
 * settled nor in a transaction. Then a request offered lately that can still
 * be paid.
 */
export function waitingFor(
  activity: readonly Activity[],
  now = Date.now(),
): Waiting | null {
  if (callingOut(now)) return 'sending';
  const sending = activity.some(
    item =>
      item.kind === 'sent' &&
      (item.status === 'pending' || item.status === 'uncertain') &&
      !item.txid &&
      now - item.timestamp < SEND_FRESH_MS,
  );
  if (sending) return 'sending';
  for (const request of offered.values()) {
    if (now >= request.expiresAt || now - request.at >= REQUEST_FRESH_MS) {
      offered.delete(request.id);
    } else if (unpaid(request, activity, now)) {
      return 'receiving';
    }
  }
  return null;
}

/**
 * Says what has arrived since the app was left, for someone who is looking at
 * another app: one notification, which each arrival brings up to date, with a
 * sum for each unit that came in. The amount is left out where the wallet would
 * not show it either: while the balance is hidden, or the app asks to be
 * unlocked, or may. So is one of which nobody knows how much it is.
 */
async function announceArrival(paid: Activity[]) {
  const bridge = native();
  if (!bridge || !(await alertsOn())) return;
  const hidden = (await lockMayBeOn()) || (await loadBalanceHidden());
  const face = await loadFacePreference();
  // Back in front meanwhile, where the wallet says it itself.
  if (AppState.currentState === 'active') return;
  const sums = sumsOf(paid.map(item => amountsOf(item).amount));
  bridge.received(
    copy.home.notice.received(paid.length),
    hidden || !sums.every(isKnown)
      ? copy.home.notice.receivedHidden
      : sums.map(sum => amountText(sum, face.unit, face.symbol)).join(', '),
  );
}

/**
 * Asks for a window as the app leaves the front, reads the wallet while it
 * is open, says what arrives, and closes it once there is nothing left to
 * wait for.
 */
export function usePaymentWindow({
  client,
  snapshot,
  refresh,
}: {
  client: unknown;
  snapshot: WalletSnapshot | null;
  refresh: () => Promise<void>;
}) {
  const latest = useRef({ client, snapshot, refresh });
  latest.current = { client, snapshot, refresh };
  /** What the history held as the app was left, and what has been said since. */
  const seen = useRef<Seen | null>(null);
  /** Every payment that has arrived since the app was left. */
  const arrived = useRef<Activity[]>([]);
  /** Runs once nothing is waited for, and ends the window. */
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const open = useSyncExternalStore(subscribePaymentWindow, paymentWindowOpen);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        seen.current = null;
        closePaymentWindow();
        native()?.clearReceived();
        return;
      }
      if (state !== 'background') return;
      const { client: wallet, snapshot: known } = latest.current;
      const waiting = wallet && known ? waitingFor(known.activity) : null;
      if (!waiting || !known) return;
      seen.current = seenIn(known.activity);
      arrived.current = [];
      native()?.open(copy.home.notice[waiting], copy.home.notice.connected);
    });
    return () => {
      subscription.remove();
      closePaymentWindow();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      latest.current.refresh().catch(() => {});
    }, WINDOW_READ_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(settling.current);
      settling.current = undefined;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // The wallet was closed under the window.
    if (!client || !snapshot) {
      closePaymentWindow();
      return;
    }
    const before = seen.current;
    if (before) {
      const paid = arrivals(before, snapshot.activity);
      seen.current = seenIn(snapshot.activity);
      if (paid.length) {
        arrived.current = [...arrived.current, ...paid];
        announceArrival(arrived.current).catch(() => {});
      }
    }
    if (waitingFor(snapshot.activity)) {
      clearTimeout(settling.current);
      settling.current = undefined;
      return;
    }
    // Left to run through the reads that follow. They come as often as the
    // window takes to settle, so starting it again with each could keep the
    // window open to its limit.
    settling.current ??= setTimeout(closePaymentWindow, SETTLE_MS);
  }, [open, client, snapshot]);
}
