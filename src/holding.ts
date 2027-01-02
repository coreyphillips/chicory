import { assetMessage } from '@beignet/wallet-core';
import type {
  Activity,
  Conversion,
  WalletSnapshot,
} from '@beignet/wallet-core';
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
    pending: {
      unit,
      units: assetBalance
        ? assetBalance.arrivingUnits === undefined
          ? '0'
          : assetBalance.arrivingUnits
        : null,
    },
  };
}

/** Bitcoin on chain that is in no channel, as far as the balance says. */
export const coinsOf = ({
  pending,
}: Pick<WalletSnapshot['balance'], 'pending'>): number =>
  pending ? pending.unconfirmedSats + pending.confirmedSats : 0;

/**
 * Whether bitcoin on chain stays there for good. A wallet that can hold an
 * asset has one channel, and no coin moves into it but its first deposit, which
 * makes it. So one that holds nothing but coins, and can receive nothing, may
 * still be waiting for that. Nobody is told of the bitcoin under an asset.
 */
export const coinsStay = ({
  wallet,
  unit,
  balance,
}: Pick<WalletSnapshot, 'wallet' | 'unit' | 'balance'>): boolean =>
  !!wallet.assets &&
  !unit &&
  !!balance.pending &&
  (balance.totalSats > coinsOf(balance) || balance.receivableSats > 0);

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
 * asset it is what wallet-core says stops it, and never read from the balance.
 *
 * Whatever opens either screen asks this first.
 */
export function closedBy(
  snapshot: Standing & Pick<WalletSnapshot, 'assetSend' | 'assetReceive'>,
  way: Way,
): string | null {
  const { unit, conversion, assetSend, assetReceive } = snapshot;
  if (conversion) return conversion.message;
  if (!unit) return null;
  const reason = (way === 'send' ? assetSend : assetReceive)?.reason;
  if (unit === 'unknown') return assetMessage(reason ?? 'INVALID_RESPONSE');
  // Nobody named an amount here, so none is too much.
  if (reason === 'INSUFFICIENT_OUTBOUND' || reason === 'INSUFFICIENT_INBOUND')
    return copy.home.full(way);
  return reason ? assetMessage(reason) : null;
}

/** Which asset, or null for bitcoin. */
export const assetIdOf = (unit: WalletSnapshot['unit']) =>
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

/** Whether a switch has ended, whichever way. */
export const isOver = ({ phase }: Pick<Conversion, 'phase'>): boolean =>
  phase === 'done' || phase === 'returned' || phase === 'closed';

/** What keeps a switch from seeing its blocks, as wallet-core codes it. */
const WAITS_FOR = new Set(['CHAIN_NO_ANSWER', 'CHAIN_SILENT']);

/**
 * What a switch under way waits for beside its blocks, as its code, or null.
 * One that is held, or has ended, has its reason in its own words.
 */
export const waitOf = (conversion: Conversion): string | null => {
  const { held, reason } = conversion;
  return reason && WAITS_FOR.has(reason) && !held && !isOver(conversion)
    ? reason
    : null;
};

/** Whether a switch waits for somebody, rather than going on by itself. */
export const isStopped = (conversion: Conversion | null | undefined): boolean =>
  !!conversion &&
  (!!conversion.held ||
    conversion.phase === 'stuck' ||
    conversion.phase === 'uncertain');
