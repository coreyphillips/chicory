import { formatUnits } from '@beignet/wallet-core';
import type { AssetUnit } from '@beignet/wallet-core';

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

/** Whether there is any of it. What is not known does not count as some. */
export const isPositive = (amount: Amount): boolean =>
  isAsset(amount) ? /[1-9]/.test(unitsText(amount) ?? '') : amount > 0;

/** What bitcoin's amounts are written with, and what people call them. */
const BITCOIN_SIGN = '₿';
const BITCOIN_WORDS = new Set([
  'btc',
  'xbt',
  'bitcoin',
  'bitcoins',
  'sat',
  'sats',
  'satoshi',
  'satoshis',
  'msat',
  'msats',
]);

/** Text without accents, and with the letters of other widths and faces plain. */
const plain = (text: string) =>
  text.normalize('NFKD').replace(/[\u{300}-\u{36F}]/gu, '');

/** Whether any word of `text` is one of bitcoin's, or all of its letters are. */
function readsAsBitcoin(text: string): boolean {
  const words = plain(text)
    .toLowerCase()
    .split(/[^a-z]+/);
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

/** A ticker that may stand beside an amount, or null. */
const usable = (ticker: string | null): string | null =>
  ticker?.trim() && PLAIN.test(plain(ticker)) && !readsAsBitcoin(ticker)
    ? ticker
    : null;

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
 * ID when it has none that can stand beside an amount. Nothing when nobody has
 * named it.
 */
export function unitName(unit: AssetUnit | 'unknown'): string {
  if (unit === 'unknown') return '';
  return usable(unit.ticker) ?? unit.shortId;
}

/**
 * The most of a ticker that is drawn. wallet-core lets 16 characters through,
 * and a row's width belongs to its figures.
 */
const TICKER_MOST = 8;

/**
 * What an asset is called beside its amount, in at most `room` characters. The
 * ticker is text that a stranger chose, so it is cut, and never drawn as a word
 * that is bitcoin's, not even one that the cut leaves. A short ID stands whole,
 * or as its start.
 */
export function unitLabel(
  unit: AssetUnit | 'unknown',
  room = Infinity,
): string {
  if (unit === 'unknown') return '';
  const ticker = cut(usable(unit.ticker) ?? '', Math.min(TICKER_MOST, room));
  if (ticker && !readsAsBitcoin(ticker)) return ticker;
  const { shortId } = unit;
  if (shortId.length <= room) return shortId;
  return cut(shortId.replace(/….*$/u, '…'), room);
}
