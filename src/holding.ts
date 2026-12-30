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

/**
 * Why nothing can be sent or received, in words, or null while both can be. A
 * wallet that switches between units can do neither until it is done, and this
 * version has no Send and no Receive for an asset.
 *
 * Whatever opens either asks this first, since wallet-core prepares a payment
 * from such a wallet in units, which those screens would show as sats. `masked`
 * leaves out which asset it is, as a hidden balance does.
 */
export function closedBy(
  { unit, conversion }: Pick<WalletSnapshot, 'unit' | 'conversion'>,
  masked = false,
): string | null {
  if (conversion) return conversion.message;
  return unit ? copy.home.cannotPay(masked ? '' : unitName(unit)) : null;
}

/** Which asset, or null for bitcoin. */
const assetIdOf = (unit: WalletSnapshot['unit']) =>
  !unit || unit === 'unknown' ? unit || null : unit.assetId;

/**
 * Whether the request of an old payment can still be paid into the wallet:
 * never while the wallet can receive nothing, and never one that asks for
 * something else than what the wallet holds now.
 */
export const canStillBePaid = (
  { asset }: Pick<Activity, 'asset'>,
  snapshot: Pick<WalletSnapshot, 'unit' | 'conversion'>,
): boolean =>
  closedBy(snapshot) === null &&
  assetIdOf(asset?.unit) === assetIdOf(snapshot.unit);

/** Whether a switch waits for somebody, rather than going on by itself. */
export const isStopped = (conversion: Conversion | null | undefined): boolean =>
  !!conversion &&
  (!!conversion.held ||
    conversion.phase === 'stuck' ||
    conversion.phase === 'uncertain');
