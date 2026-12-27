import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';

export type ReceiptSubscription =
  | {
      provider: 'apns';
      token: string;
      environment: 'development' | 'production';
      binding: string;
    }
  | {
      provider: 'unifiedpush';
      showDetails?: true;
      endpoint: string;
      keys: { p256dh: string; auth: string };
    };

interface NativeReceiptState {
  enabled: boolean;
  removePending: boolean;
  showDetails?: boolean;
  subscription?: ReceiptSubscription;
  error?: string;
  tap?: boolean;
}

interface NativeReceiptAlerts {
  read(scope: string): Promise<NativeReceiptState>;
  enable(scope: string, vapidKey: string | null): Promise<void>;
  resume(scope: string, vapidKey: string | null): Promise<void>;
  disable(scope: string, pending: boolean): Promise<void>;
  setShowDetails(scope: string, show: boolean): Promise<void>;
  acknowledge(scope: string): Promise<void>;
}

function nativeAlerts(): NativeReceiptAlerts {
  const bridge = NativeModules.ChicoryReceiptAlerts as
    | NativeReceiptAlerts
    | undefined;
  if (!bridge)
    throw new Error('This build does not include receipt notifications.');
  return bridge;
}

// Revoking a device on the host also removes its routes. This call drops the local pairing.
export async function forgetControllerAlerts(scope: string): Promise<void> {
  const bridge = NativeModules.ChicoryReceiptAlerts as
    | NativeReceiptAlerts
    | undefined;
  await bridge?.disable(scope, false);
}

type Options = {
  scope: string | null;
  send: (subscription: ReceiptSubscription | null) => Promise<void>;
  vapidKey?: string | null;
  onOpenActivity: () => void;
};

const initial = {
  enabled: false,
  busy: false,
  showDetails: false,
  changingDetails: false,
  ready: false,
  error: null as string | null,
};
const idle = () => Promise.resolve();

function readable(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'Could not update receipt notifications.';
}

function receiptChanges(listener: () => void) {
  const events = NativeModules.ChicoryReceiptEvents;
  const emitter =
    Platform.OS === 'android'
      ? DeviceEventEmitter
      : events && new NativeEventEmitter(events);
  return emitter?.addListener('ChicoryReceiptChanged', listener);
}

/**
 * A receipt tapped for a wallet that is not open must never carry navigation
 * into a later session: `scopes` are the paired wallets that are not.
 */
export function useDiscardControllerReceiptTaps(scopes: readonly string[]) {
  const closed = scopes.join();
  useEffect(() => {
    if (!closed) return;
    const bridge = NativeModules.ChicoryReceiptAlerts as
      | NativeReceiptAlerts
      | undefined;
    if (!bridge) return;
    // Native read consumes only the tap belonging to one exact pairing.
    const discard = () => {
      for (const scope of closed.split(',')) bridge.read(scope).catch(() => {});
    };
    const receipt = receiptChanges(discard);
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') discard();
    });
    discard();
    return () => {
      receipt?.remove();
      foreground.remove();
    };
  }, [closed]);
}

export function useControllerReceiptAlerts(options: Options) {
  const { scope, vapidKey } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const [state, setState] = useState(initial);
  const change = useRef<(details?: boolean) => Promise<void>>(idle);

  useEffect(() => {
    setState(initial);
    if (!scope) return;
    const pairedScope = scope;

    let disposed = false;
    let active = AppState.currentState !== 'background';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sent: string | undefined;
    let queue: Promise<void> = Promise.resolve();
    let toggling = false;
    let revision = 0;
    const current = () => !disposed && callbacks.current.scope === scope;
    const publish = (update: Partial<typeof initial>) => {
      if (current()) setState(previous => ({ ...previous, ...update }));
    };

    // A rotation, foreground return and toggle can coincide. Keep host writes in intent order.
    function enqueue(work: () => Promise<void>): Promise<void> {
      queue = queue.then(async () => {
        if (!current()) return;
        const started = revision;
        try {
          await work();
        } catch (error) {
          if (started !== revision) return;
          publish({ ready: false, error: readable(error) });
          schedule(15_000);
        }
      });
      return queue;
    }

    function schedule(delay: number) {
      clearTimeout(timer);
      if (current() && active)
        timer = setTimeout(() => {
          enqueue(() => sync(false));
        }, delay);
    }

    async function sync(resume: boolean) {
      clearTimeout(timer);
      if (toggling) return;
      const started = revision;
      const native = nativeAlerts();
      if (resume) await native.resume(pairedScope, vapidKey ?? null);
      const next = await native.read(pairedScope);
      if (!current() || started !== revision) return;
      const signature = next.subscription
        ? JSON.stringify(next.subscription)
        : undefined;
      publish({
        enabled: next.enabled,
        showDetails: next.showDetails === true,
        ready: !!signature && sent === signature,
        error: next.error || null,
      });
      if (next.tap) callbacks.current.onOpenActivity();
      if (next.removePending) {
        await callbacks.current.send(null);
        sent = undefined;
        if (!current() || started !== revision) return;
        await native.acknowledge(pairedScope);
      } else if (next.enabled && next.subscription && sent !== signature) {
        await callbacks.current.send(next.subscription);
        sent = signature;
        if (!current() || started !== revision) return;
        publish({ ready: true });
      }
      if (next.enabled) schedule(next.subscription ? 20_000 : 3_000);
    }

    change.current = async (details?: boolean) => {
      if (toggling || !current()) return;
      toggling = true;
      revision++;
      publish({
        busy: details === undefined,
        changingDetails: details !== undefined,
        error: null,
      });
      try {
        const native = nativeAlerts();
        const next = await native.read(scope);
        if (!current()) return;
        if (next.tap) callbacks.current.onOpenActivity();
        if (details !== undefined) {
          await native.setShowDetails(scope, details);
          // A previous update may have reached Umbrel before its reply was lost.
          sent = undefined;
        } else if (next.enabled) {
          // Local cancellation works while a previous host write is in flight.
          await native.disable(scope, true);
        } else {
          if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
            const granted = await PermissionsAndroid.request(
              PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
            );
            if (granted !== PermissionsAndroid.RESULTS.GRANTED)
              throw new Error(
                'Allow Chicory notifications in Android Settings.',
              );
          }
          if (!current()) return;
          await native.enable(scope, vapidKey ?? null);
        }
        publish(
          details === undefined
            ? { enabled: !next.enabled, showDetails: false, ready: false }
            : { showDetails: details, ready: false },
        );
      } catch (error) {
        publish({ error: readable(error) });
        return;
      } finally {
        toggling = false;
        publish({ busy: false, changingDetails: false });
      }
      // Keep duplicate registrations and removals in order on the host.
      if (current()) enqueue(() => sync(false));
    };

    const receipt = receiptChanges(() => {
      if (active) enqueue(() => sync(false));
    });
    const changes = AppState.addEventListener('change', next => {
      active = next === 'active';
      if (active) enqueue(() => sync(true));
      else clearTimeout(timer);
    });
    if (active) enqueue(() => sync(true));

    return () => {
      disposed = true;
      clearTimeout(timer);
      changes.remove();
      receipt?.remove();
      change.current = idle;
    };
  }, [scope, vapidKey]);

  return {
    ...state,
    toggle: () => change.current(),
    setShowDetails: (show: boolean) => change.current(show),
  };
}
