import { assetMessage } from '@beignet/wallet-core';
import type {
  Activity,
  Conversion,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { unitName } from './amount';
import type { Amount } from './amount';
import { copy } from './design/copy';

/**
 * What a wallet holds and whether it can pay, read from a snapshot in this one
 * place. A wallet holds one unit at a time, bitcoin or an asset, and what it
 * holds of the other is not its balance: the sats of a wallet in an asset lie
 * under its units, and nothing shows them.
 */
export interface Holding {
  total: Amount;
  /** What no payment and no channel keeps back. The primary may still be away. */
  available: Amount;
  /** What is on its way. */
  pending: Amount;
}

/** The balance, in the wallet's unit. What is not known is never 0. */
export function holdingOf({
  balance,
  unit,
  assetBalance,
}: Pick<WalletSnapshot, 'balance' | 'unit' | 'assetBalance'>): Holding {
  if (!unit) {
    return {
      total: balance.totalSats,
      available: balance.availableSats,
      pending: balance.pendingSats,
    };
  }
  return {
    total: { unit, units: assetBalance?.totalUnits ?? null },
    available: { unit, units: assetBalance?.availableUnits ?? null },
    // An asset has no part that is on its way: a payment counts once it is there.
    pending: { unit, units: assetBalance ? '0' : null },
  };
}

/** The two things a wallet's money does, each with a screen of its own. */
export type Way = 'send' | 'receive';

type Standing = Pick<WalletSnapshot, 'unit' | 'conversion'>;

/**
 * Whether a wallet can neither send nor receive, whatever is asked of it: one
 * that switches between units until it is done, and one that holds an asset
 * nobody names yet. What is open for either goes then.
 */
export const isShut = ({ unit, conversion }: Standing): boolean =>
  !!conversion || unit === 'unknown';

/**
 * Why nothing can be sent, or received, in words, or null while it can. In an
 * asset it is what wallet-core says stops it, and this version has no Send for
 * one, since wallet-core prepares a payment from such a wallet in units, which
 * that screen would show as sats.
 *
 * Whatever opens either screen asks this first. `masked` leaves out which asset
 * it is, as a hidden balance does.
 */
export function closedBy(
  snapshot: Standing & Pick<WalletSnapshot, 'assetReceive'>,
  way: Way,
  masked = false,
): string | null {
  const { unit, conversion, assetReceive } = snapshot;
  if (conversion) return conversion.message;
  if (!unit) return null;
  if (unit === 'unknown') {
    return assetMessage(assetReceive?.reason ?? 'INVALID_RESPONSE');
  }
  if (way === 'send') return copy.home.cannotSend(masked ? '' : unitName(unit));
  if (assetReceive?.reason === 'INSUFFICIENT_INBOUND') return copy.home.full;
  return assetReceive?.reason ? assetMessage(assetReceive.reason) : null;
}

/** Which asset, or null for bitcoin. */
const assetIdOf = (unit: WalletSnapshot['unit']) =>
  !unit || unit === 'unknown' ? unit || null : unit.assetId;

/**
 * Whether the request of an old payment can still be paid into the wallet:
 * never while the wallet can receive nothing at all (`isShut`), and never one
 * that asks for something else than what it holds now.
 */
export const canStillBePaid = (
  { asset }: Pick<Activity, 'asset'>,
  snapshot: Standing,
): boolean =>
  !isShut(snapshot) && assetIdOf(asset?.unit) === assetIdOf(snapshot.unit);

/** Whether a switch waits for somebody, rather than going on by itself. */
export const isStopped = (conversion: Conversion | null | undefined): boolean =>
  !!conversion &&
  (!!conversion.held ||
    conversion.phase === 'stuck' ||
    conversion.phase === 'uncertain');
