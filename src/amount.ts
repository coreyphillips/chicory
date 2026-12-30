import { formatUnits } from '@beignet/wallet-core';
import type { AssetPart, AssetUnit, SendReview } from '@beignet/wallet-core';

/**
 * One type for an amount. A wallet holds bitcoin or one asset, and its Activity
 * can hold rows in either, so whatever draws, speaks or enters an amount takes
 * both.
 *
 * Bitcoin is whole sats in a number, as it always was. An asset's amount is the
 * exact string of its units, which can reach 2^64-1, more than a number holds.
 * Nothing turns one into a number or hands it to `Intl`: wallet-core's
 * `formatUnits` and `parseUnits` do the text, and the rest works on the digits.
 */

/**
 * Units of an asset, in the shape wallet-core gives a payment's and either
 * side's of a switch, so one is passed on as it is. `units` is null when it is
 * not known, which is never 0, and `unit` is `'unknown'` for an asset that
 * nobody has named yet.
 */
export interface AssetAmount {
  unit: AssetUnit | 'unknown';
  units: string | null;
}

export type Amount = number | AssetAmount;

export const isAsset = (amount: Amount): amount is AssetAmount =>
  typeof amount === 'object' && amount !== null;

/**
 * An asset's amount as it is written: its whole part in threes and every
 * decimal the asset has, or whole units when its decimals are not known. Null
 * when it is not known how much it is, or when it does not read.
 */
export function unitsText({ unit, units }: AssetAmount): string | null {
  if (unit === 'unknown' || units === null) return null;
  try {
    return formatUnits(units, unit.decimals);
  } catch {
    return null;
  }
}

/** What `review` takes of an asset, as its payment has it. Nothing in bitcoin. */
export const costOf = ({
  unit,
  units,
  feeUnits,
}: SendReview): AssetPart | undefined =>
  unit && { unit, units: units ?? null, feeUnits };

/** Whether anybody knows how much it is. Sats that are not known are NaN. */
export const isKnown = (amount: Amount): boolean =>
  isAsset(amount) ? unitsText(amount) !== null : !Number.isNaN(amount);

/** Whether there is any of it. What is not known does not count as some. */
export const isPositive = (amount: Amount): boolean =>
  isAsset(amount) ? /[1-9]/.test(unitsText(amount) ?? '') : amount > 0;

/**
 * An asset's units as a whole number of any size, or null when they are not
 * known. Of sats only none is as many of anything else.
 */
function unitsIn(amount: Amount): bigint | null {
  if (!isAsset(amount)) return amount === 0 ? 0n : null;
  return isKnown(amount) ? BigInt(amount.units ?? 0) : null;
}

const idOf = ({ unit }: AssetAmount) =>
  unit === 'unknown' ? unit : unit.assetId;

/**
 * Whether two reads of an amount say the same: as much, of the same thing. Two
 * that say nothing of sats do too, although NaN is not NaN.
 */
export const sameAmount = (a: Amount, b: Amount): boolean =>
  isAsset(a) && isAsset(b)
    ? idOf(a) === idOf(b) && a.units === b.units
    : a === b || (Number.isNaN(a) && Number.isNaN(b));

/** Whether `a` is less than `b`, which nobody can say where one is not known. */
export function isLess(a: Amount, b: Amount): boolean {
  if (!isAsset(a) || !isAsset(b)) return a < b;
  const [less, more] = [unitsIn(a), unitsIn(b)];
  return idOf(a) === idOf(b) && less !== null && more !== null && less < more;
}

/**
 * What `total` of an asset holds past `parts` of it, and never less than
 * nothing. Not known when any of them is not.
 */
export function beyond(total: Amount, parts: Amount[]): AssetAmount {
  const left = parts.reduce<bigint | null>((rest, part) => {
    const units = unitsIn(part);
    return rest === null || units === null ? null : rest - units;
  }, unitsIn(total));
  return {
    unit: isAsset(total) ? total.unit : 'unknown',
    units: left === null ? null : String(left > 0n ? left : 0n),
  };
}

/** Two amounts of one thing together, which nobody knows where one is not. */
function plus(a: Amount, b: Amount): Amount {
  if (!isAsset(a) || !isAsset(b)) return Number(a) + Number(b);
  const [one, other] = [unitsIn(a), unitsIn(b)];
  return {
    unit: a.unit,
    units: one === null || other === null ? null : String(one + other),
  };
}

/**
 * What `amounts` come to: one sum for each thing they are of, in the order in
 * which those first come.
 */
export function sumsOf(amounts: Amount[]): Amount[] {
  const sums = new Map<string, Amount>();
  for (const amount of amounts) {
    const of = isAsset(amount) ? idOf(amount) : 'sats';
    const sum = sums.get(of);
    sums.set(of, sum === undefined ? amount : plus(sum, amount));
  }
  return [...sums.values()];
}

/** What `weigh` shares out: finer than a line drawn across any screen. */
const WHOLE = 1_000_000n;

/**
 * What `parts` of an asset weigh against each other, in numbers small enough
 * to draw with: each its share of WHOLE, and at least 1 while there is any of
 * it. Nothing weighs anything while one of them is not known.
 */
export function weigh(parts: Amount[]): number[] {
  const units = parts.map(unitsIn);
  const sum = units.reduce<bigint | null>(
    (all, part) => (all === null || part === null ? null : all + part),
    0n,
  );
  return units.map(part =>
    !sum || !part ? 0 : Math.max(1, Number((part * WHOLE) / sum)),
  );
}

/** What bitcoin's amounts are written with, and what people call them. */
const BITCOIN_SIGN = '₿';
const BITCOIN_WORDS = new Set([
  'btc',
  'btcs',
  'xbt',
  'bitcoin',
  'bitcoins',
  'sat',
  'sats',
  'satoshi',
  'satoshis',
  'msat',
  'msats',
  'mbtc',
  'ubtc',
  'bit',
  'bits',
  'ksat',
  'ksats',
]);

/** Text without accents, and with the letters of other widths and faces plain. */
const plain = (text: string) =>
  text.normalize('NFKD').replace(/[\u{300}-\u{36F}]/gu, '');

/** Whether any word of `text` is one of bitcoin's, or all of its letters are. */
function readsAsBitcoin(text: string): boolean {
  const words = text.toLowerCase().split(/[^a-z]+/);
  return (
    text.includes(BITCOIN_SIGN) ||
    [...words, words.join('')].some(word => BITCOIN_WORDS.has(word))
  );
}

/**
 * Latin letters, digits, the marks of a keyboard and currency signs. A letter
 * of another alphabet can pass for a Latin one, or turn the line around, and
 * wallet-core's own check for bitcoin's words goes by letters, not by looks.
 */
const PLAIN = /^[\u{20}-\u{7E}\u{20A0}-\u{20CF}]+$/u;

/**
 * What would read as more of the figures before it: what does not begin with
 * two letters, as `K`, `E6`, `E+6`, `K$` and `x 1000`, a figure after a space,
 * as `USD 100`, and a word for a large number or a share.
 */
const GOES_ON =
  /^(?![a-z]{2})|\s\S*\d|\b(?:hundred|thousand|million|billion|trillion|percent)|\b(?:m[mn]|mln|bl?n)\b/i;

/** Whether `text`, in plain letters, would be read as something else. */
const misleads = (text: string) => GOES_ON.test(text) || readsAsBitcoin(text);

/**
 * A ticker that may stand beside an amount, or null: in the plain letters that
 * were checked, since marks over and through the letters come from outside too.
 */
function usable(ticker: string | null): string | null {
  const text = plain(ticker ?? '').trim();
  return PLAIN.test(text) && !misleads(text) ? text : null;
}

/** The first characters of `text` and an ellipsis, `most` in all, or nothing. */
function cut(text: string, most: number): string {
  const characters = [...text];
  if (characters.length <= most) return text;
  if (most < 2) return '';
  const kept = characters.slice(0, most - 1).join('');
  return `${kept.trimEnd()}…`;
}

/**
 * What an asset is called where it is read out: its ticker whole, or its short
 * ID when it has none that can stand beside an amount, after a word that says
 * the figures have ended. Nothing when nobody has named it.
 */
export function unitName(unit: AssetUnit | 'unknown'): string {
  if (unit === 'unknown') return '';
  return usable(unit.ticker) ?? `asset ${unit.shortId}`;
}

/**
 * The most of a ticker that is drawn. wallet-core lets 16 characters through,
 * and a row's width belongs to its figures.
 */
export const TICKER_MOST = 8;

/**
 * What an asset is called beside its amount, in at most `room` characters. The
 * ticker is text that a stranger chose, so it is cut, and never drawn as a word
 * that is bitcoin's or as more of the figures, not even as one that the cut
 * leaves. A short ID stands whole, or as its start, after a sign that says where
 * the figures end, since it can begin with six digits.
 */
export function unitLabel(
  unit: AssetUnit | 'unknown',
  room = Infinity,
): string {
  if (unit === 'unknown') return '';
  const ticker = cut(usable(unit.ticker) ?? '', Math.min(TICKER_MOST, room));
  if (ticker && !misleads(ticker)) return ticker;
  const id = `#${unit.shortId}`;
  if (id.length <= room) return id;
  // The sign alone would name nothing.
  return room < 3 ? '' : cut(id.replace(/….*$/u, '…'), room);
}
