import {
  createContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import type { WalletLocation } from '../services/controllerSelection';
import type { useAppLock } from '../services/useAppLock';
import type { useWalletSession } from '../services/useWalletSession';

/**
 * What the app and the payment sheet share (docs/PAYMENT-SHEET.md).
 *
 * On Android the two are separate activities, each with a React tree of its
 * own, in one JavaScript realm. One engine may run in that realm, so there is
 * one wallet session at a time:
 *
 * - With the app open, though out of sight, the sheet uses the app's session
 *   and its lock, which the app publishes here. A payment then starts on a
 *   wallet that is already running.
 * - With the app closed the sheet opens the wallet itself. Whoever opens one
 *   takes a turn (`useWalletTurn`), and the next waits for it to close, so the
 *   app launched behind a sheet never races it for the wallet's storage.
 */
export type SharedLock = ReturnType<typeof useAppLock>;
export type SharedSession = ReturnType<typeof useWalletSession>;

/** The app's side, while its activity is up. */
export interface AppWallet {
  lock: SharedLock;
  /** Where the wallet is, or null until that is read, as while locked. */
  mode: WalletLocation['mode'] | null;
  /** The phone's own wallet; null before it is drawn and for an Umbrel's. */
  session: SharedSession | null;
}

let gate: Pick<AppWallet, 'lock' | 'mode'> | null = null;
let session: SharedSession | null = null;
let app: AppWallet | null = null;
let turns: object[] = [];
let sheetUp = false;

const listeners = new Set<() => void>();

function changed() {
  app = gate && { ...gate, session };
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The app publishes its lock and where its wallet is. */
export function useShareGate(
  lock: SharedLock,
  mode: WalletLocation['mode'] | null,
) {
  useLayoutEffect(() => {
    gate = { lock, mode };
    changed();
  });
  useEffect(
    () => () => {
      gate = null;
      changed();
    },
    [],
  );
}

/** The app publishes the session of the wallet on this phone. */
export function useShareSession(value: SharedSession) {
  useLayoutEffect(() => {
    session = value;
    changed();
  });
  useEffect(
    () => () => {
      session = null;
      changed();
    },
    [],
  );
}

/** The app's wallet, or null while the app's activity is not up. */
export const useAppWallet = (): AppWallet | null =>
  useSyncExternalStore(subscribe, () => app);

/**
 * Whether the caller may open the wallet: nobody who came first still has it
 * open. A pair with `useEndTurn`, called after the session the turn is for,
 * since React cleans up in the order the hooks were called: the turn is
 * passed on once the session has begun to close, which the next open then
 * waits on (`detachedDevice` in useWalletSession).
 */
export function useWalletTurn(): { mine: boolean; token: object } {
  const [token] = useState<object>(() => ({}));
  useLayoutEffect(() => {
    if (turns.includes(token)) return;
    turns = [...turns, token];
    changed();
  }, [token]);
  const mine = useSyncExternalStore(
    subscribe,
    () => turns.length === 0 || turns[0] === token,
  );
  return { mine, token };
}

export function useEndTurn(token: object) {
  useEffect(
    () => () => {
      turns = turns.filter(turn => turn !== token);
      changed();
    },
    [token],
  );
}

/** Whether the sheet is on the screen, over another app. */
export function setSheetUp(up: boolean) {
  if (sheetUp === up) return;
  sheetUp = up;
  changed();
}

export const useSheetUp = (): boolean =>
  useSyncExternalStore(subscribe, () => sheetUp);

/**
 * True for the app's own screens while the sheet is up. React Native says the
 * app is in front then, which is true of the sheet and not of the screens
 * left behind it: they must not start the camera, answer a terminal or pay a
 * scanned code that nobody is looking at.
 */
export const BehindSheet = createContext(false);

/** For tests only, so each one starts with nothing open. */
export function forgetShared() {
  gate = null;
  session = null;
  turns = [];
  sheetUp = false;
  changed();
}
