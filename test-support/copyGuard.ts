/**
 * The copy guard: REDESIGN.md rule 1 as a check over a rendered tree.
 *
 * Outside Settings, the screen may show data and nothing else: amounts and
 * their units, dates, recovery words, request strings, wallet names and
 * notes. Words that explain belong in accessibility props, where the guard
 * does not look. Settings and the settings-class surfaces (rule 2) are the
 * places prose may stay, so each root carries a marker and the guard skips
 * everything under it.
 */
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { componentPath, ownText } from './query';

/**
 * The testID a settings-class root renders: the settings scene, the new
 * wallet sheet and a phase's setup panel. Only one is ever drawn at a time.
 */
export const SETTINGS_MARKER = 'scene-settings';

export interface CopyViolation {
  /** The string on screen. */
  text: string;
  /** The composite components above it, outermost first. */
  path: string;
}

/**
 * Strings that are data by their shape: an amount with an optional sign and
 * unit, the sats face with the bitcoin sign before its digits (`₿2,000`,
 * `−₿2,000`, masked `₿••••••`), a bare unit, a fee rate with its unit
 * (`3 sat/vB`, whole sats per virtual byte, up to the engine's ceiling of
 * three figures), the 100% send preset, the balance mask, a countdown, and
 * runs of separators or math signs.
 */
const SHAPES = [
  /^[+\-−]?\s?[\d,]+(\.\d{1,8})?(\s?(sats?|BTC|₿))?$/,
  /^[+\-−]?\s?₿[\d,]+$/,
  /^₿•+$/,
  /^(sats?|BTC|₿)$/,
  /^\d{1,3} sat\/vB$/,
  /^100%$/,
  /^•+$/,
  /^\d{1,2}:\d{2}$/,
  /^[\s·•,.:+\-−=≈≤≥∞]*$/,
];

/**
 * The whole part of an amount and its point, drawn apart from the decimals
 * that follow it in a nested text so they can be dimmed, as a row or a line
 * draws a whole bitcoin or no amount in BTC ("0." then "00000000"). Only
 * that pairing is data: a whole number and a point on its own is not.
 */
const SPLIT_WHOLE = /^[+\-−]?\s?[\d,]+\.$/;
const SPLIT_DECIMALS = /^\d{1,8}$/;

/**
 * The same for a state that shows an asset, whose test names its `tickers` as
 * they are drawn: an amount followed by one of them, a bare one, and as many
 * decimals as an asset can have. A dash stands for an amount that is not
 * known. Only a named ticker is data, so any other word beside a number still
 * fails, a wallet's name in `data` too.
 */
const ASSET_AMOUNT = /^[+\-−]?\s?[\d,]+\.\d{1,12}$/;
const ASSET_DECIMALS = /^\d{1,12}$/;
const tickerShape = (ticker: string) =>
  new RegExp(
    `^(([+\\-−]?\\s?[\\d,]+(\\.\\d{1,12})?|-)\\s)?${ticker.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    )}$`,
  );

/** Every string under `node`, in order. */
const textOf = (node: ReactTestInstance): string =>
  node.children
    .map(child => (typeof child === 'string' ? child : textOf(child)))
    .join('');

/**
 * The runs of `children` that are the whole part of a split amount: a run
 * ending in a point, followed at once by a child whose text is its `decimals`.
 */
function splitWholes(
  children: ReadonlyArray<ReactTestInstance | string>,
  decimals: RegExp,
) {
  const found = new Set<string>();
  let run = '';
  for (const child of children) {
    if (typeof child === 'string') {
      run += child;
      continue;
    }
    const whole = run.trim();
    if (SPLIT_WHOLE.test(whole) && decimals.test(textOf(child))) {
      found.add(whole);
    }
    run = '';
  }
  return found;
}

/**
 * Visible props that hold text of their own: the same ones the suites count
 * as drawn (`visibleText` in ./query).
 */
const TEXT_PROPS = ['placeholder', 'title', 'defaultValue'];

const isMarker = (node: ReactTestInstance) =>
  typeof node.type === 'string' && node.props.testID === SETTINGS_MARKER;

/**
 * Every string on screen outside Settings that is not data, with where it
 * was drawn.
 *
 * `data` lists the strings the state was rendered with that are data by
 * content rather than shape: formatter output such as dates, and fixture
 * values such as wallet names, notes, request strings, txids and recovery
 * words. A string passes only when it is exactly one of them, so a label that
 * merely contains a wallet name still fails. `tickers` lists the assets it was
 * rendered with, as they are drawn, each of which may follow an amount.
 *
 * Throws when the tree holds more than one settings marker, since a second one
 * would switch the guard off for a surface that is not settings-class.
 */
export function copyViolations(
  tree: ReactTestRenderer,
  { data, tickers = [] }: { data: string[]; tickers?: string[] },
): CopyViolation[] {
  const markers = tree.root.findAll(isMarker);
  if (markers.length > 1) {
    const where = markers.map(componentPath).join('; ');
    throw new Error(
      `Found ${markers.length} "${SETTINGS_MARKER}" markers, at ${where}. Only one settings-class surface is drawn at a time.`,
    );
  }
  const allowed = new Set(data);
  const inAsset = tickers.length > 0;
  const shapes = inAsset
    ? [...SHAPES, ASSET_AMOUNT, ...tickers.map(tickerShape)]
    : SHAPES;
  const decimals = inAsset ? ASSET_DECIMALS : SPLIT_DECIMALS;
  const out: CopyViolation[] = [];
  const walk = (node: ReactTestInstance) => {
    if (isMarker(node)) return;
    const shown = ownText(node.children);
    if (typeof node.type === 'string') {
      for (const name of TEXT_PROPS) {
        const value = node.props[name];
        if (typeof value === 'string' && value.trim()) shown.push(value.trim());
      }
    }
    const split = splitWholes(node.children, decimals);
    for (const text of shown) {
      if (
        !allowed.has(text) &&
        !split.has(text) &&
        !shapes.some(shape => shape.test(text))
      ) {
        out.push({ text, path: componentPath(node) });
      }
    }
    for (const child of node.children) {
      if (typeof child !== 'string') walk(child);
    }
  };
  walk(tree.root);
  return out;
}
