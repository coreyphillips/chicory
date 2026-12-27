import React from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { formatUnits } from '@beignet/wallet-core';
import type { Amount } from '../src/amount';
import { Odometer } from '../src/glyphs/Odometer';
import type { OdometerProps } from '../src/glyphs/Odometer';
import { assetUnitOf } from '../test-support/fixtures';
import { mount } from '../test-support/guard';

/**
 * A roll as it is seen partway (REDESIGN.md 5, Odometer). The package's mock
 * forgets a shared value at each render and lands an animation at once, so it
 * never shows a frame between two amounts. Here a value is kept, and a timing
 * stops at a share of its way and says that it is done only when it is asked.
 */
interface MockClock {
  share: number;
  land: Array<() => void>;
}
const clock = () => (globalThis as unknown as { __clock: MockClock }).__clock;

jest.mock('react-native-reanimated', () => {
  const mock = require('react-native-reanimated/mock');
  const { useRef } = require('react');
  const held: MockClock = { share: 1, land: [] };
  (globalThis as unknown as { __clock: MockClock }).__clock = held;
  interface MockGoing {
    to: unknown;
    done?: (finished: boolean) => void;
  }
  const going = (value: unknown): value is MockGoing =>
    typeof value === 'object' &&
    value !== null &&
    'to' in value &&
    'done' in value;
  const make = (init: unknown) => {
    let now = init;
    const set = (next: unknown) => {
      if (!going(next)) {
        now = next;
        return;
      }
      const { to, done } = next;
      if (typeof now === 'number' && typeof to === 'number') {
        now += (to - now) * held.share;
      } else now = to;
      held.land.push(() => {
        now = to;
        done?.(true);
      });
    };
    return { get: () => now, set, _isReanimatedSharedValue: true };
  };
  const go = (to: unknown, _config?: unknown, done?: MockGoing['done']) => ({
    to,
    done,
  });
  return {
    ...mock,
    useSharedValue: (init: unknown) => {
      const kept = useRef(null);
      kept.current ??= make(init);
      return kept.current;
    },
    withTiming: go,
    withSpring: go,
    withDelay: (_ms: number, next: unknown) => next,
    cancelAnimation: () => {
      held.land = [];
    },
  };
});

// The wrapper a count up runs in, which only paces it.
jest.mock('../src/motion/steady', () => ({
  ...jest.requireActual('../src/motion/steady'),
  steady: (animation: unknown) => animation,
}));

const usdt = assetUnitOf();
const wide = assetUnitOf({ decimals: 8 });
const MOST = '18446744073709551615';
const mounted: ReactTestRenderer[] = [];
beforeEach(() =>
  jest
    .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
    .mockResolvedValue(false),
);
afterEach(async () => {
  await act(async () => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
  jest.restoreAllMocks();
});

const flat = (node: ReactTestInstance) =>
  (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, any>;
/** What the cells of `tree` show now, read as an eye reads them. */
function shown(tree: ReactTestRenderer): string {
  const cells = tree.root.findAll(
    node => typeof node.type === 'string' && flat(node).overflow === 'hidden',
  );
  return cells
    .map(cell => {
      const style = flat(cell);
      // Shut while its place is blank.
      if (style.width === 0) return '';
      const layers = cell.findAll(
        node =>
          typeof node.type === 'string' &&
          (flat(node).transform ?? []).some(
            (step: object) => 'translateY' in step,
          ),
      );
      if (!layers.length) {
        return cell
          .findAll(node => typeof node.type === 'string')
          .flatMap(node =>
            node.children.filter(child => typeof child === 'string'),
          )
          .join('');
      }
      // The row nearest the cell, if its layer shows it.
      const pos = -flat(layers[0]).transform[0].translateY / style.height;
      const row = Math.round(pos);
      const { opacity } = flat(layers[row % 2]);
      return opacity > 0 ? String(row % 10) : '';
    })
    .join('');
}

async function draw(first: Partial<OdometerProps> & { sats: Amount }) {
  const element = (more: Partial<OdometerProps> = {}) => (
    <Odometer unit="sats" variant="hero" {...first} {...more} />
  );
  const tree = await mount(element());
  mounted.push(tree);
  /** Any render reads the values where they stand, as a frame does. */
  const frame = async (more: Partial<OdometerProps>) => {
    await act(async () => tree.update(element(more)));
    return shown(tree);
  };
  return {
    tree,
    /** Takes `more`, and draws its motion `share` of the way. */
    to: async (more: Partial<OdometerProps>, share: number) => {
      clock().share = share;
      await frame(more);
      return frame(more);
    },
    /** Lets whatever is under way land. */
    land: async (more: Partial<OdometerProps>) => {
      await act(async () => {
        for (const done of clock().land.splice(0)) done();
      });
      return frame(more);
    },
  };
}
const of = (units: string, unit = usdt) => ({ unit, units });

test('partway, an asset reads an amount between the two, as it is written', async () => {
  const roll = await draw({ sats: of('1250') });
  expect(shown(roll.tree)).toBe('12.50');
  const next = { sats: of('120475') };
  // Nothing has moved as it sets out, and a place that is coming stays shut.
  expect(await roll.to(next, 0)).toBe('12.50');
  expect(await roll.land(next)).toBe('1,204.75');
});

test.each([0.25, 0.5, 0.75])(
  '%s of the way, no digit is out of step',
  async share => {
    const [from, to] = [1_250, 120_475];
    const roll = await draw({ sats: of(String(from)) });
    const read = await roll.to({ sats: of(String(to)) }, share);
    const units = Number(read.replace(/\D/g, ''));
    // The amount reached, or the next one up: the ones turn all the time.
    expect(Math.abs(units - (from + (to - from) * share))).toBeLessThanOrEqual(
      1,
    );
    expect(read).toBe(formatUnits(String(units), 2));
  },
);

test('every digit there can be rolls in from nothing, and lands exactly', async () => {
  const roll = await draw({ sats: of('0', wide) });
  expect(shown(roll.tree)).toBe('0.00000000');
  const most = { sats: of(MOST, wide) };
  const read = await roll.to(most, 0.5);
  const units = read.replace(/\D/g, '').replace(/^0+/, '');
  expect(read).toBe(formatUnits(units, 8));
  const half = BigInt(MOST) / 2n;
  const off = BigInt(units) - half;
  expect((off < 0n ? -off : off) < half / 10n ** 12n).toBe(true);
  expect(await roll.land(most)).toBe(formatUnits(MOST, 8));
});

test('one that takes over goes on from the figure that was showing', async () => {
  const roll = await draw({ sats: of('0', wide) });
  const seen = await roll.to({ sats: of('500000000', wide) }, 0.5);
  expect(seen).toBe('2.50000000');
  expect(await roll.to({ sats: of('700', wide) }, 0)).toBe(seen);
  expect(await roll.land({ sats: of('700', wide) })).toBe('0.00000700');
});

test('a count up as it mounts shows nothing but 0 until it sets out', async () => {
  clock().share = 0;
  const roll = await draw({ sats: of('174580'), countUp: 200 });
  expect(await roll.to({}, 0)).toBe('0.00');
  expect(await roll.land({})).toBe('1,745.80');
});

test('from an asset to bitcoin and back, each rolls from its own amount', async () => {
  const roll = await draw({ sats: of('1250') });
  expect(await roll.to({ sats: 5_000 }, 0)).toBe('5,000');
  expect(await roll.to({ sats: 7_000 }, 0.5)).toBe('6,000');
  expect(await roll.land({ sats: 7_000 })).toBe('7,000');
  expect(await roll.to({ sats: of('900') }, 0)).toBe('9.00');
  expect(await roll.to({ sats: of('1100') }, 0.5)).toBe('10.00');
  expect(await roll.land({ sats: of('1100') })).toBe('11.00');
});
