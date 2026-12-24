import { loadWalletLocation } from './controllerSelection';
import type { WalletLocation } from './controllerSelection';
import { isLockEnabled } from './lock';
import { loadNetworkPreferences } from './networks';
import type { NetworkPreferences } from './networks';
import { markBoot } from './perf';
import { loadWalletSession } from './session';
import type { WalletSession } from './session';

/**
 * The few secure store entries a launch cannot draw without, asked for while
 * the app's own code is still loading.
 *
 * Each used to be read by the component that needs it, once the one before it
 * had mounted: the lock, then where the wallet lives, then its session and
 * its networks. The store answers on a thread of its own, so asking early
 * costs the launch nothing and the answers are there when they are wanted.
 *
 * The order is the rule, not a detail. Nothing past the lock is read until
 * the lock is known to be off: a locked app reads nothing about its wallet
 * before its owner has unlocked it. And the phone's own wallet is not read
 * for an app that opens on an Umbrel's.
 *
 * Each answer is given out once. Whoever asks again, a remounted gate or a
 * retry, reads the store afresh, so nothing here can go stale.
 */
interface Ahead {
  lock: Promise<boolean>;
  location: Promise<WalletLocation>;
  session: Promise<WalletSession | null>;
  networks: Promise<NetworkPreferences>;
}

const ahead: Partial<Ahead> = {};

/** Keeps `read`, whose failure is its reader's to report, if one comes. */
function keep<K extends keyof Ahead>(name: K, read: Ahead[K]) {
  ahead[name] = read;
  read.then(
    () => markBoot(`${name}-read`),
    () => {},
  );
}

/** Starts the reads. Only index.js calls it, before it loads the app. */
export function readAhead(): void {
  keep('lock', isLockEnabled());
  ahead
    .lock!.then(async on => {
      if (on) return;
      keep('location', loadWalletLocation());
      if ((await ahead.location!).mode !== 'phone') return;
      keep('session', loadWalletSession());
      keep('networks', loadNetworkPreferences());
    })
    .catch(() => {});
}

function take<K extends keyof Ahead>(name: K, read: () => Ahead[K]): Ahead[K] {
  const kept = ahead[name] as Ahead[K] | undefined;
  delete ahead[name];
  return kept ?? read();
}

export const takeLock = () => take('lock', isLockEnabled);
export const takeLocation = () => take('location', loadWalletLocation);
export const takeSession = () => take('session', loadWalletSession);
export const takeNetworks = () => take('networks', loadNetworkPreferences);
