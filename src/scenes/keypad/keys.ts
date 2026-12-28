import { parseUnits } from '@beignet/wallet-core';
import type { AssetUnit } from '@beignet/wallet-core';

/**
 * What the amount keypad does to an amount, as pure functions over its
 * digits, so every rule is a table test and the keypad only draws.
 *
 * In bitcoin, amounts are whole sats. The keypad can only produce digits, and
 * anything that reaches an amount from elsewhere, such as a preset or a
 * request, is reduced to its digits before it is read, which is exactly what
 * `parseSats` accepts.
 *
 * In an asset, an amount is the text that is keyed, such as `1234.5`, and what
 * wallet-core's `parseUnits` reads from it. A key that would leave a text it
 * refuses is refused, and what is shown is the same text with its commas, so
 * the amount on screen and the units handed over are always the same.
 */

/** The supply fits in 16 digits of sats, so a 17th is never an amount. */
export const MOST_DIGITS = 16;

/** The asset an amount is keyed in, or null for sats. */
export type Keyed = Pick<AssetUnit, 'decimals'> | null;

/**
 * A key on the pad: a digit, the point of an asset that has decimals, or
 * `back` to delete the last of what was keyed.
 */
export type KeyName =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | 'point'
  | 'back';

/**
 * How an amount sits against what it may be: fine, more than can be sent now
 * but not more than the wallet holds (the rest is still arriving), more than
 * it can ever be, such as the wallet's total or an offline cap, or under the
 * least it can be, such as an offline receive's floor. `on-hold` and
 * `being-checked` are what the wallet holds and a channel after a cancelled
 * transfer keeps back.
 */
export type AmountTone =
  | 'plain'
  | 'over-spendable'
  | 'on-hold'
  | 'being-checked'
  | 'over-total'
  | 'under';

export const digitsOnly = (value: string) => value.replace(/[^0-9]/g, '');

/** The units `text` reads as in `asset`, or null when it does not read. */
function read(text: string, asset: NonNullable<Keyed>): string | null {
  try {
    return parseUnits(text, asset.decimals);
  } catch {
    return null;
  }
}

/**
 * `value` as this keypad would have keyed it: its digits in sats, and in an
 * asset its text without commas, or nothing when it is no amount of it.
 */
export function keyedText(value: string, asset: Keyed = null): string {
  if (!asset) return digitsOnly(value);
  return read(value, asset) === null ? '' : value.trim().replace(/,/g, '');
}

/**
 * The units of the asset amount `text`, exactly, to hand over. Null while it
 * is nothing, or no amount of `asset`.
 */
export function unitsOf(
  text: string,
  asset: NonNullable<Keyed>,
): string | null {
  const units = read(text, asset);
  return units === '0' ? null : units;
}

/** Leading zeros say nothing, so 05 is shown, and read out, as 5. */
const trimmed = (digits: string) => digits.replace(/^0+(?=\d)/, '');

/** An amount's whole digits, and its point with the decimals after it. */
function partsOf(value: string, asset: Keyed): [string, string] {
  const [, whole, decimals] = /^(\d*)(.*)$/.exec(keyedText(value, asset))!;
  return [trimmed(decimals ? `0${whole}` : whole), decimals];
}

/**
 * Digits grouped in thousands for the reader, as `number()` groups an amount.
 * It works on the digits themselves, so a 16 digit amount past what a
 * JavaScript number holds exactly is still shown exactly.
 */
export function grouped(value: string, asset: Keyed = null): string {
  const [whole, decimals] = partsOf(value, asset);
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + decimals;
}

/** Whether `digits` hold no amount yet: nothing, or only zeros. */
export const isBlank = (digits: string) => /^0*$/.test(digits);

/**
 * The digits after pressing `key`, or null when the key is refused: a digit
 * past MOST_DIGITS, or in an asset one place too many, more than it can have,
 * or a point it has no use for. A zero before any other digit adds nothing, so
 * it leaves the amount as it was.
 */
export function pressKey(
  digits: string,
  key: KeyName,
  asset: Keyed = null,
): string | null {
  if (asset) return pressUnits(digits, key, asset);
  if (key === 'back') return digits.slice(0, -1);
  if (key === 'point' || digits.length >= MOST_DIGITS) return null;
  if (key === '0' && isBlank(digits)) return digits;
  return digits + key;
}

function pressUnits(
  text: string,
  key: KeyName,
  asset: NonNullable<Keyed>,
): string | null {
  const blank = isBlank(text);
  if (key === 'back') {
    // The zero before a point goes with it: nobody keyed it.
    const left = text.slice(0, -1);
    return isBlank(left) ? '' : left;
  }
  if (key === 'point' && pointKey(text, asset) !== 'live') return null;
  if (key === '0' && blank) return text;
  const next = keyedOn(text, key);
  return read(next, asset) === null ? null : next;
}

/** `text` with a digit or a point keyed after it, whether it reads or not. */
const keyedOn = (text: string, key: KeyName): string =>
  key === 'point'
    ? `${isBlank(text) ? '0' : text}.`
    : (isBlank(text) ? '' : text) + key;

/**
 * Why `pressKey` refused `key` after the asset amount `text`, in wallet-core's
 * words: one decimal too many, or more than an asset can have.
 */
export function whyRefused(
  text: string,
  key: KeyName,
  asset: NonNullable<Keyed>,
): string {
  try {
    parseUnits(keyedOn(text, key), asset.decimals);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : '';
  }
}

/**
 * The point's key: `none` on a pad for whole amounts, and `idle` once the
 * amount has its one point, when it is drawn dimmed as any key is that would
 * do nothing (`keyIdle`).
 */
export function pointKey(text: string, asset: Keyed): 'live' | 'idle' | 'none' {
  if (!asset?.decimals) return 'none';
  return text.includes('.') ? 'idle' : 'live';
}

/**
 * Whether `key` does nothing to an amount that is `blank`: a zero before any
 * other digit, or backspace with nothing to take away. Such a key is drawn
 * dimmed and told to a screen reader as disabled, rather than taking a press
 * and doing nothing.
 */
export function keyIdle(blank: boolean, key: KeyName): boolean {
  return blank && (key === '0' || key === 'back');
}

/**
 * The amount as cells, one per digit from the left, each carrying the
 * separator that follows it, and one for a point. A digit keeps its cell as
 * others are keyed after it, so only the digit that arrives or leaves moves.
 */
export function amountCells(
  value: string,
  asset: Keyed = null,
): { key: string; text: string }[] {
  const [whole, decimals] = partsOf(value, asset);
  if (isBlank(whole) && !decimals) return [];
  const count = whole.length;
  return [
    ...[...whole].map((digit, index) => {
      const left = count - 1 - index;
      return {
        key: `d${index}`,
        text: left > 0 && left % 3 === 0 ? `${digit},` : digit,
      };
    }),
    ...[...decimals].map((text, index) => ({
      key: index ? `f${index - 1}` : 'point',
      text,
    })),
  ];
}
