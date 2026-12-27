import type { AssetUnit } from '@beignet/wallet-core';
import { TICKER_MOST, unitLabel } from '../amount';

/**
 * How an asset's amount fits where it is drawn, as a pure function over what
 * its row holds, so the fit is a table test and what draws it only draws.
 *
 * An asset's amount can have 20 digits, and stands beside a name a stranger
 * chose. So wherever one is drawn its figures step down a size at a time until
 * both fit, as the hero's do in bitcoin (`heroSize`), and never shrink by the
 * frame. No digit is ever cut off: at the smallest size that is read easily it
 * is the name that gives way, and only then do the figures get smaller still.
 * A short ID is longer than any ticker, and gives up its end long before that.
 */

/** The sizes, largest first. A place starts from its own. */
const SIZES = [64, 56, 48, 40, 32, 26, 20, 16, 14, 12, 10, 8, 7, 6, 5, 4, 3];

/**
 * The least that is read easily, in points as drawn, with the phone's text
 * size in it. Under 10 the sizes are for the largest text, which draws them as
 * large as 10 is drawn at the usual one, and for the longest amounts in half of
 * the pill, which is 86pt on the smallest page.
 */
export const LEAST_DRAWN = 9.6;

/**
 * What a tabular figure takes, and a comma or a point: a share of the size,
 * and SET points more, since San Francisco sets small text and semibold text
 * wider (.60 of the size at 64pt, .67 in semibold at 10). Roboto's figures are
 * narrower at every size. The size is chosen before anything is drawn, so
 * these err a little wide.
 */
const FIGURE_EM = 0.6;
const MARK_EM = 0.3;
const SET = 0.7;

/** The gap before the name. */
const GAP = 6;

/**
 * How far the figures step down for the whole of a short ID: as far as a hero
 * in bitcoin ever does, 64 to 40.
 */
const FOR_AN_ID = 40 / 64;

/** What `name` takes of its size, its letters as wide as San Francisco's. */
const nameEm = (name: string) =>
  [...name].reduce(
    (sum, letter) =>
      sum +
      (/[MWm@%]|[^ -~…]/.test(letter)
        ? 1
        : /[a-vx-z0-9]/.test(letter)
        ? 0.66
        : 0.8),
    0,
  );

export interface UnitPlace {
  /** The size the place sets its figures at, the largest there is to try. */
  figure: number;
  /** The size it sets the name at, which is never drawn larger than the figures. */
  unit: number;
  /** How wide it is, in points. */
  room: number;
  /** How far the phone's text size grows it, as the place caps that. */
  scale: number;
  /** How much further apart its figures are set, as a share of the size. */
  tracking?: number;
  /** What else stands in the row, in points, which do not grow with the text. */
  beside?: number;
}

export interface UnitFit {
  /** The size of the figures. */
  size: number;
  /** The size of the name. */
  unit: number;
  /** The asset's name, or as much of it as there is room for. */
  label: string;
  /** How wide that is, in points. */
  wide: number;
  /** How much of the room is left over. */
  spare: number;
}

/**
 * The size `text` is drawn at beside the name of `asset`, and what is drawn of
 * that name. `text` is what stands before the name: an amount as it is
 * written, after a sign if there is one, or the mask's dots. Without an asset,
 * as when the amount is hidden, there is no name.
 */
export function fitUnits(
  text: string,
  asset: AssetUnit | 'unknown' | null,
  { figure, unit, room, scale, tracking = 0, beside = 0 }: UnitPlace,
): UnitFit {
  const marks = text.replace(/[^.,]/g, '').length;
  const em = (text.length - marks) * (FIGURE_EM + tracking) + marks * MARK_EM;
  const wide = (size: number, name: string) =>
    scale * nameEm(name) * Math.min(unit, size);
  const spare = (size: number, name: string) =>
    room -
    beside -
    (scale * em * size + text.length * SET) -
    (name ? GAP + wide(size, name) : 0);
  const fits = (size: number, name: string) => spare(size, name) >= 0;
  const sizes = SIZES.filter(size => size <= figure);
  // The place's own is one of them, however small the phone sets its text.
  const easy = sizes.filter(
    size => size === sizes[0] || size * scale >= LEAST_DRAWN,
  );
  let label = asset ? unitLabel(asset) : '';
  if (!easy.some(at => at >= figure * FOR_AN_ID && fits(at, label))) {
    label = asset ? unitLabel(asset, TICKER_MOST) : '';
  }
  let size = easy.find(at => fits(at, label)) ?? easy[easy.length - 1];
  for (let most = [...label].length - 1; label && !fits(size, label); most--) {
    label = unitLabel(asset!, most);
  }
  if (!fits(size, label)) {
    size = sizes.find(at => fits(at, label)) ?? sizes[sizes.length - 1];
  }
  return {
    size,
    unit: Math.min(unit, size),
    label,
    wide: wide(size, label),
    spare: Math.max(0, spare(size, label)),
  };
}
