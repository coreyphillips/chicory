import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import {
  AppState,
  Dimensions,
  StatusBar,
  StyleSheet,
  View,
} from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { LayoutAnimationConfig } from 'react-native-reanimated';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import type { Network } from '@beignet/wallet-core';
import { ToastProvider } from '../components/Toast';
import { copy } from '../design/copy';
import { palette } from '../design/palette';
import { WhisperProvider } from '../glyphs/Whisper';
import { closedBy } from '../holding';
import { anyPrimaryConnected, isTestNetwork } from '../scenes/home/visual';
import { useOpening, usePrimaryExpected } from '../scenes/home/signals';
import { LockScreen } from '../scenes/phases/Locked';
import { Opening } from '../scenes/phases/Opening';
import { GlyphButton } from '../scenes/send/GlyphButton';
import { channelsWaiting } from '../scenes/send/model';
import { SendScreen } from '../screens/Send';
import type { SendHandle } from '../screens/Send';
import type { WalletLocation } from '../services/controllerSelection';
import { setHapticsEnabled } from '../services/haptics';
import { loadHapticsPreference } from '../services/hapticsPreference';
import { normalizePaymentLink } from '../services/links';
import { useReducedMotion } from '../services/motion';
import {
  paymentWindowOpen,
  subscribePaymentWindow,
  usePaymentWindow,
  waitingFor,
} from '../services/paymentWindow';
import { takeLocation } from '../services/readAhead';
import { useAppLock } from '../services/useAppLock';
import { useWalletSession } from '../services/useWalletSession';
import { useCanvasView } from '../stage/Canvas';
import {
  callingOut,
  completedHere,
  heldRequest,
  subscribeHeld,
} from '../stage/heldRequests';
import { SceneSlot } from '../stage/panes/SceneSlot';
import { derivePhase, phaseInput } from '../stage/phase';
import { useStale } from '../stage/Stage';
import { space } from '../theme';
import {
  closeSheet,
  holdSheet,
  onSheetBack,
  onSheetRequest,
  onSheetShown,
  openWallet,
} from './native';
import { setSheetUp, useAppWallet, useEndTurn, useWalletTurn } from './share';
import type { SharedLock, SharedSession } from './share';

/**
 * The payment sheet (docs/PAYMENT-SHEET.md): a `bitcoin:` or `lightning:`
 * link tapped in a browser, reviewed and paid over it. This is what
 * PaymentSheetActivity.kt draws in its panel, and it is Send, held to the one
 * request the link carried. A link never pays anything by itself: the review
 * waits for the same hold as every other.
 *
 * It pays from the app's own wallet when the app is open behind, and opens
 * the wallet itself when it is not (`share.ts`). Whatever it cannot do, such
 * as making a first wallet or paying from an Umbrel's, it hands to the app
 * along with the link. So it does with a wallet that cannot send
 * (`closedBy`), where the app says why, and with one that holds an asset: the
 * app shows what it holds beside what a payment costs of it.
 */
export default function PaymentSheet({ request = '' }: { request?: string }) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ToastProvider>
          <WhisperProvider>
            <StatusBar barStyle="light-content" />
            <Sheet link={request} />
          </WhisperProvider>
        </ToastProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * How long the app, opened while the sheet has the wallet, waits for a
 * payment the sheet sent to answer before it takes the wallet over. The
 * payment is held either way, and never paid twice.
 */
export const YIELD_MS = 15_000;

/** The request on the sheet, numbered so that each link gets a Send of its own. */
interface Asked {
  link: string;
  key: number;
}

function Sheet({ link }: { link: string }) {
  useReducedMotion();
  useEffect(() => {
    loadHapticsPreference().then(setHapticsEnabled);
  }, []);

  const [asked, setAsked] = useState<Asked>({ link, key: 0 });
  useEffect(() => {
    const requests = onSheetRequest(next =>
      setAsked(last => ({ link: next, key: last.key + 1 })),
    );
    // It is on the screen as it mounts, which was said before anything here
    // could listen.
    setSheetUp(true);
    const shown = onSheetShown(setSheetUp);
    return () => {
      requests.remove();
      shown.remove();
      setSheetUp(false);
    };
  }, []);

  // Nothing is drawn of the wallet until the phone says the app is in front.
  // The app's lock closes on that same word, after a while away, so a wallet
  // that is about to lock is never shown first.
  const [front, setFront] = useState(() => AppState.currentState === 'active');
  useEffect(() => {
    if (front) return;
    if (AppState.currentState === 'active') setFront(true);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setFront(true);
    });
    return () => subscription.remove();
  }, [front]);

  const app = useAppWallet();
  const calling = useSyncExternalStore(subscribeHeld, isCalling);
  const [own, setOwn] = useState(app === null);
  const appOpen = app !== null;
  useEffect(() => {
    if (own === !appOpen) return;
    // The app went away with its wallet, or came and wants it.
    if (own && calling) {
      const timer = setTimeout(() => setOwn(false), YIELD_MS);
      return () => clearTimeout(timer);
    }
    setOwn(!appOpen);
  }, [own, appOpen, calling]);

  if (own) return <OwnWallet asked={asked} front={front} />;
  return (
    <Contents
      asked={asked}
      front={front}
      lock={app?.lock ?? null}
      mode={app?.mode ?? null}
      session={app?.session ?? null}
    />
  );
}

const isCalling = () => callingOut();

/** The sheet with the app closed: its own lock, then the wallet itself. */
function OwnWallet({ asked, front }: { asked: Asked; front: boolean }) {
  const lock = useAppLock();
  const [mode, setMode] = useState<WalletLocation['mode'] | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const shut = lock.checking || lock.locked;
  // Not read until the lock is off, as the app reads it.
  useEffect(() => {
    if (shut || mode) return;
    let current = true;
    takeLocation().then(
      saved => current && setMode(saved.mode),
      () => current && setUnreadable(true),
    );
    return () => {
      current = false;
    };
  }, [shut, mode]);
  if (mode === 'phone') {
    return <OwnSession asked={asked} front={front} lock={lock} />;
  }
  return (
    <Contents
      asked={asked}
      front={front}
      lock={lock}
      mode={mode}
      session={null}
      unreadable={unreadable}
    />
  );
}

const nowhere = () => {};

function OwnSession({
  asked,
  front,
  lock,
}: {
  asked: Asked;
  front: boolean;
  lock: SharedLock;
}) {
  const turn = useWalletTurn();
  const session = useWalletSession({
    tab: 'Wallet',
    onTab: nowhere,
    onCloseSheet: nowhere,
    paused: lock.checking || lock.locked || !turn.mine,
    // A tapped link never makes a first wallet. The app does that.
    savedOnly: true,
  });
  useEndTurn(turn.token);
  usePaymentWindow(session);
  return (
    <Contents
      asked={asked}
      front={front}
      lock={lock}
      mode="phone"
      session={session}
    />
  );
}

/** What the sheet shows of the wallet it was given, or that it hands over. */
function Contents({
  asked,
  front,
  lock,
  mode,
  session,
  unreadable = false,
}: {
  asked: Asked;
  front: boolean;
  lock: SharedLock | null;
  mode: WalletLocation['mode'] | null;
  session: SharedSession | null;
  /** Where the wallet is could not be read, which the app deals with. */
  unreadable?: boolean;
}) {
  const send = useRef<SendHandle>(null);
  const [busy, setBusy] = useState(false);
  const calling = useSyncExternalStore(subscribeHeld, isCalling);
  // For as long as Send itself would not be closed: a payment has gone out
  // and its answer is due on this screen.
  const fixed = busy && calling;
  useHeld({
    prompting: !!lock?.prompting,
    sending:
      calling ||
      (!!session?.snapshot &&
        waitingFor(session.snapshot.activity) === 'sending'),
    fixed,
  });

  useEffect(() => {
    const back = onSheetBack(() => {
      if (send.current?.back() || fixed) return;
      closeSheet();
    });
    return () => back.remove();
  }, [fixed]);

  const phase =
    session && lock ? derivePhase(phaseInput(lock, session)).kind : null;
  const snapshot = session?.snapshot ?? null;
  const closed =
    snapshot !== null &&
    (!!snapshot.unit || closedBy(snapshot, 'send') !== null);
  // As on the canvas, a payment that is out stays until its answer, on the
  // wallet it was made in.
  const payable = useRef<typeof snapshot>(null);
  if (!closed) payable.current = snapshot;
  const shut = closed && !busy;
  const elsewhere =
    front &&
    !!lock &&
    !lock.checking &&
    !lock.locked &&
    (unreadable ||
      mode === 'umbrel' ||
      phase === 'saved' ||
      phase === 'picker' ||
      phase === 'offline' ||
      (phase === 'wallet' && shut) ||
      (phase === 'welcome' && !session?.connecting));
  const { link } = asked;
  // The app takes the link over, unless it has been paid, or may have been.
  const unpaid = () => {
    const request = normalizePaymentLink(link);
    const spent =
      heldRequest(request, snapshot?.activity) ?? completedHere(request);
    return spent ? null : link;
  };
  const handed = shut ? unpaid() : link;
  useEffect(() => {
    if (elsewhere) openWallet(handed);
  }, [elsewhere, handed]);

  let content: ReactNode;
  if (!front || !lock || lock.checking || elsewhere) {
    content = null;
  } else if (lock.locked) {
    content = (
      // The app's bud flies to the mark on its canvas as it opens. There is
      // no mark here to fly to.
      <LayoutAnimationConfig skipExiting>
        <LockScreen
          prompting={lock.prompting}
          error={lock.error}
          onUnlock={lock.prompt}
        />
      </LayoutAnimationConfig>
    );
  } else if (phase === 'wallet' && session?.client && payable.current) {
    content = (
      <Pay
        key={asked.key}
        ref={send}
        request={normalizePaymentLink(link)}
        session={session}
        client={session.client}
        snapshot={payable.current}
        onBusy={setBusy}
      />
    );
  } else {
    content = <Loading network={session?.activeProfile.network} />;
  }

  return (
    <View style={styles.root}>
      <View style={styles.grip} />
      <View style={styles.bar}>
        <GlyphButton
          glyph="close"
          accessibilityLabel={copy.sheet.close}
          accessibilityHint={copy.sheet.closeHint}
          onPress={closeSheet}
          disabled={fixed}
          size={44}
          ground={false}
          color={palette.steam}
        />
        <GlyphButton
          glyph="wallet"
          accessibilityLabel={copy.sheet.openWallet}
          accessibilityHint={copy.sheet.openWalletHint}
          onPress={() => openWallet(unpaid())}
          disabled={fixed}
          size={44}
          ground={false}
          color={palette.steam}
        />
      </View>
      <View style={styles.fill}>{content}</View>
    </View>
  );
}

/**
 * Tells the activity what it may not be closed under. A payment on its way
 * keeps the sheet alive off the screen, so that a wallet it opened itself
 * stays open to hear the answer, until the payment window ends
 * (`paymentWindow.ts`). The phone asking for a fingerprint keeps it too.
 */
function useHeld({
  prompting,
  sending,
  fixed,
}: {
  prompting: boolean;
  sending: boolean;
  fixed: boolean;
}) {
  const open = useSyncExternalStore(subscribePaymentWindow, paymentWindowOpen);
  const wasOpen = useRef(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (wasOpen.current && !open && AppState.currentState !== 'active') {
      setOver(true);
    }
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setOver(false);
    });
    return () => subscription.remove();
  }, []);
  const running = prompting || ((sending || open) && !over);
  useEffect(() => holdSheet(running, fixed), [running, fixed]);
}

/**
 * The wait for the wallet, in the tone of the network it opens on once that
 * is known.
 */
function Loading({ network }: { network?: Network }) {
  return <Opening network={network} known={network !== undefined} />;
}

/** The bar's height over Send, with the grip. */
const BAR = 56;

/** Send, for the one request, on the wallet as it stands. */
function Pay({
  request,
  session,
  client,
  snapshot,
  onBusy,
  ref,
}: {
  request: string;
  session: SharedSession;
  client: NonNullable<SharedSession['client']>;
  snapshot: NonNullable<SharedSession['snapshot']>;
  onBusy: (busy: boolean) => void;
  ref: React.Ref<SendHandle>;
}) {
  const insets = useSafeAreaInsets();
  const view = useCanvasView();
  // As the canvas reads them for its own Send (`stage/Canvas.tsx`), except
  // that while the wallet is still starting (`session.connecting`), the sheet
  // always holds the review until `startWallet` and its first live read have
  // settled, even if the cached snapshot is less than 45 seconds old.
  const stale = useStale(snapshot.updatedAt);
  const coming = session.connecting || !!session.resuming;
  const opening = useOpening(stale, coming) || session.connecting;
  const primary = anyPrimaryConnected(snapshot);
  const channelsReady =
    primary && !channelsWaiting(snapshot.balance, snapshot.fundingHold);
  const primaryExpected = usePrimaryExpected(channelsReady, coming);
  const showWallet = useCallback(() => openWallet(), []);
  // The sheet stands on the bottom of the screen, so where it starts, which
  // the keyboard is measured from, is the screen less its height.
  const [below, setBelow] = useState(0);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setBelow(Math.max(0, Dimensions.get('screen').height - height));
  }, []);
  return (
    <View style={styles.fill} onLayout={onLayout}>
      <SceneSlot label={copy.scene.send} offset={below}>
        <View style={[styles.fill, { paddingBottom: insets.bottom }]}>
          <SendScreen
            ref={ref}
            single
            client={client}
            initialRequest={request}
            disabled={stale && !opening}
            opening={opening}
            primaryConnected={primary}
            primaryExpected={primaryExpected}
            quoteRevision={snapshot.updatedAt}
            balance={snapshot.balance}
            hold={snapshot.fundingHold}
            activity={snapshot.activity}
            onActivity={showWallet}
            onRefresh={session.refresh}
            onBusy={onBusy}
            onDetail={showWallet}
            onDone={closeSheet}
            masked={view.hidden}
            unit={view.unit}
            symbol={view.symbol}
            test={isTestNetwork(snapshot.wallet.network)}
            network={snapshot.wallet.network}
          />
        </View>
      </SceneSlot>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.roast },
  fill: { flex: 1 },
  grip: {
    position: 'absolute',
    top: space.xs,
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: palette.husk,
  },
  bar: {
    height: BAR,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: space.sm,
  },
});
