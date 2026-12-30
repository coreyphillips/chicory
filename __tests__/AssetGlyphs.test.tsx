import React from 'react';
import {
  AccessibilityInfo,
  Dimensions,
  PixelRatio,
  StyleSheet,
  Text,
} from 'react-native';
import type { TextStyle } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { LayoutAnimationConfig } from 'react-native-reanimated';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { Activity, Conversion } from '@beignet/wallet-core';
import { formatUnits } from '@beignet/wallet-core';
import type { AssetAmount } from '../src/amount';
import { copy } from '../src/design/copy';
import { palette } from '../src/design/palette';
import { inlineAmount } from '../src/glyphs/InlineAmount';
import { Odometer, cellHeight } from '../src/glyphs/Odometer';
import type { OdometerProps, OdometerVariant } from '../src/glyphs/Odometer';
import {
  CHANNELIZE_MS,
  HEIGHTS,
  RIPPLE_MS,
  Vessel,
} from '../src/glyphs/Vessel';
import { ActivityRow } from '../src/scenes/activity/ActivityRow';
import { amountsOf } from '../src/scenes/activity/visual';
import { MASK, space, type as typography } from '../src/theme';
import type { Unit } from '../src/theme';
import { a11yProblems } from '../test-support/a11y';
import { copyViolations } from '../test-support/copyGuard';
import { NOW, activityOf, assetUnitOf } from '../test-support/fixtures';
import { mount } from '../test-support/guard';
import { a11yText, allText, drawnIn } from '../test-support/query';

/**
 * The glyphs drawn for a wallet in an asset (REDESIGN.md 5): the same roll,
 * mask and stale states as bitcoin's, in the asset's one face, and never a
 * digit cut off, a ticker left beside the mask or an amount made up.
 */
const usdt = assetUnitOf();
const MOST = '18446744073709551615';
/** Eight decimals, a name longer than any place draws, and every digit there can be. */
const longest = assetUnitOf({ ticker: 'LONGTICKERNAME', decimals: 8 });
const of = (units: string | null, unit: AssetAmount['unit'] = usdt) => ({
  unit,
  units,
});
const nobody = { unit: 'unknown' as const, units: null };

const FACES: [Unit, boolean][] = [
  ['sats', true],
  ['sats', false],
  ['btc', false],
];
const VARIANTS: OdometerVariant[] = [
  'hero',
  'amount',
  'amountDetail',
  'line',
  'row',
];

const flat = (node: ReactTestInstance) =>
  (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, any>;
const hosts = (
  tree: ReactTestRenderer,
  where: (node: ReactTestInstance) => boolean,
) => tree.root.findAll(node => typeof node.type === 'string' && where(node));
/** Each text on screen, in order, with its size and colour. */
const texts = (tree: ReactTestRenderer) =>
  hosts(tree, node => node.children.some(child => typeof child === 'string'));
/** The columns of cells that move, which only a roll or a scramble draws. */
const columns = (tree: ReactTestRenderer) =>
  hosts(tree, node =>
    (flat(node).transform ?? []).some((step: object) => 'translateY' in step),
  );

const mounted: ReactTestRenderer[] = [];
const draw = async (element: React.ReactElement) => {
  const tree = await mount(element);
  mounted.push(tree);
  return tree;
};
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
  jest.useRealTimers();
});

describe('the odometer', () => {
  const odometer = (
    sats: OdometerProps['sats'],
    over: Partial<OdometerProps> = {},
  ) => <Odometer sats={sats} unit="sats" variant="hero" {...over} />;

  test.each(FACES)(
    'draws an asset in its one face, with %s chosen and the sign %s',
    async (unit, symbol) => {
      for (const variant of VARIANTS) {
        const tree = await draw(
          odometer(of('1250'), { unit, symbol, variant }),
        );
        expect(drawnIn(tree.root)).toBe('12.50USDT');
        expect(a11yText(tree)).toEqual(['12.50 USDT']);
        // The zero after the last significant decimal is in dust.
        const dust = texts(tree).filter(at => flat(at).color === palette.dust);
        expect(dust.map(at => at.children.join(''))).toEqual(['0']);
        expect(copyViolations(tree, { data: [], tickers: ['USDT'] })).toEqual(
          [],
        );
        expect(a11yProblems(tree)).toEqual([]);
      }
    },
  );

  test('draws whole units, a grouped amount and an asset without a ticker', async () => {
    const drawn = async (amount: AssetAmount) =>
      drawnIn((await draw(odometer(amount, { variant: 'line' }))).root);
    expect(await drawn(of('174580', assetUnitOf({ decimals: null })))).toBe(
      '174,580USDT',
    );
    expect(await drawn(of('120475'))).toBe('1,204.75USDT');
    // Its short ID, after a sign that says where the figures end.
    const id = `#${usdt.shortId}`;
    const nameless = await draw(
      odometer(of('5', assetUnitOf({ ticker: null })), { variant: 'line' }),
    );
    expect(drawnIn(nameless.root)).toBe(`0.05${id}`);
    expect(a11yText(nameless)).toEqual([`0.05 asset ${usdt.shortId}`]);
    expect(copyViolations(nameless, { data: [], tickers: [id] })).toEqual([]);
  });

  test('an amount that is not known is a dash, and is never 0', async () => {
    const tree = await draw(odometer(of(null)));
    expect(drawnIn(tree.root)).toBe('-USDT');
    expect(a11yText(tree)).toEqual(['an unknown amount of USDT']);
    const nameless = await draw(odometer(nobody));
    expect(drawnIn(nameless.root)).toBe('-');
    expect(a11yText(nameless)).toEqual(['an unknown amount of an asset']);
    // Nor has it a sign, which would say which way it went.
    for (const sign of ['+', '-'] as const) {
      const signed = await draw(odometer(of(null), { sign, variant: 'row' }));
      expect(drawnIn(signed.root)).toBe('-USDT');
    }
  });

  test.each<[Unit, boolean, string, string]>([
    ['sats', true, '₿2,000', '₿-'],
    ['sats', false, '2,000sats', '-sats'],
    ['btc', false, '0.00002000BTC', '-BTC'],
  ])(
    'in %s, the sign %s, sats that are not known are a dash too, and come and go as another face does',
    async (unit, symbol, known, unknown) => {
      const face = { unit, symbol };
      const tree = await draw(odometer(NaN, { ...face, sign: '-' }));
      expect(drawnIn(tree.root)).toBe(unknown);
      expect(a11yText(tree)).toEqual(['an unknown amount of sats']);
      for (const [amount, drawn] of [
        [2_000, known],
        [NaN, unknown],
        [of('1250'), '12.50USDT'],
        [NaN, unknown],
      ] as const) {
        // At once: a roll would draw every digit of a column for a while.
        act(() => tree.update(odometer(amount, face)));
        const moving = columns(tree).length;
        expect(drawnIn(tree.root)).toBe(drawn);
        await act(async () => {});
        expect(drawnIn(tree.root)).toBe(drawn);
        // The bitcoin sign has a lift of its own, at rest too.
        expect(moving).toBe(columns(tree).length);
      }
    },
  );

  test('hidden, every amount of every asset is the same six dots', async () => {
    for (const variant of VARIANTS) {
      const drawn = new Set<string>();
      for (const amount of [
        of('0'),
        of('1250'),
        of(MOST, longest),
        of(null),
        nobody,
      ]) {
        const tree = await draw(
          odometer(amount, { variant, sign: '+', masked: true }),
        );
        expect(drawnIn(tree.root)).toBe(MASK);
        expect(a11yText(tree)).toEqual([copy.amount.hidden]);
        drawn.add(JSON.stringify(tree.toJSON()));
      }
      expect(drawn.size).toBe(1);
      // And each is bitcoin's, to its size and how it grows with the text.
      const dots = async (sats: OdometerProps['sats']) =>
        texts(await draw(odometer(sats, { variant, masked: true })))
          .filter(at => MASK.includes(at.children.join('')))
          .map(at => ({ ...at.props, style: flat(at) }));
      expect(await dots(of('1250'))).toEqual(await dots(1_250));
    }
  });

  test('hiding scrambles its digits first, and its name goes with them', async () => {
    const tree = await draw(odometer(of('1250')));
    act(() => tree.update(odometer(of('1250'), { masked: true })));
    // As bitcoin does: the digits jump, then the dots come.
    expect(columns(tree).length).toBeGreaterThan(0);
    expect(a11yText(tree)).toEqual([copy.amount.hidden]);
    await act(async () => {});
    expect(drawnIn(tree.root)).toBe(MASK);
    expect(allText(tree)).not.toContain('USDT');
    await act(async () => tree.update(odometer(of('1250'))));
    expect(drawnIn(tree.root)).toBe('12.50USDT');
  });

  test('stale, its figures are steam, and their zeros still dust', async () => {
    const tree = await draw(odometer(of('1250'), { stale: true }));
    const colours = texts(tree).map(at => [
      at.children.join(''),
      flat(at).color,
    ]);
    expect(colours).toEqual([
      ['1', palette.steam],
      ['2', palette.steam],
      ['.', palette.steam],
      ['5', palette.steam],
      ['0', palette.dust],
      ['USDT', palette.steam],
    ]);
  });

  test('rolls to a new amount, and lands on its exact digits', async () => {
    const tree = await draw(odometer(of('1250', longest)));
    for (const units of [MOST, '18446744073709551614', '0', '9999999999']) {
      act(() => tree.update(odometer(of(units, longest))));
      expect(columns(tree).length).toBeGreaterThan(0);
      await act(async () => {});
      expect(columns(tree)).toHaveLength(0);
      expect(drawnIn(tree.root)).toContain(formatUnits(units, 8));
    }
  });

  test('another asset, other decimals and bitcoin swap the cells, as a new face does', async () => {
    const tree = await draw(odometer(of('1250')));
    for (const [amount, drawn] of [
      [of('1250', assetUnitOf({ decimals: 3 })), '1.250USDT'],
      [
        of('1250', assetUnitOf({ assetId: 'ab'.repeat(32), ticker: 'EURT' })),
        '12.50EURT',
      ],
      [1_250, '1,250sats'],
      [of('9900'), '99.00USDT'],
      [of(null), '-USDT'],
      [of('9900'), '99.00USDT'],
    ] as const) {
      act(() => tree.update(odometer(amount)));
      expect(columns(tree)).toHaveLength(0);
      expect(drawnIn(tree.root)).toBe(drawn);
      await act(async () => {});
      expect(drawnIn(tree.root)).toBe(drawn);
    }
  });

  test('the same amount read again moves nothing', async () => {
    const tree = await draw(odometer(of('1250')));
    act(() => tree.update(odometer(of('1250', assetUnitOf()))));
    expect(columns(tree)).toHaveLength(0);
    await act(async () => {});
  });

  test('counts up as it mounts only when there is some of it', async () => {
    const counting = (amount: AssetAmount) => {
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(odometer(amount, { countUp: 200 }));
      });
      mounted.push(tree);
      return columns(tree).length > 0;
    };
    expect(counting(of('1250'))).toBe(true);
    expect(counting(of('0'))).toBe(false);
    expect(counting(of(null))).toBe(false);
    await act(async () => {});
  });

  test.each(VARIANTS)(
    '%s: a figure stands in a line as tall as its cell, however large the text',
    async variant => {
      // Android caps the size of a text it grows, and not the line it stands
      // in: small figures would sink in their cells, and lose their feet.
      const inTheirCells = (tree: ReactTestRenderer) => {
        const [cell] = hosts(tree, at => flat(at).overflow === 'hidden');
        const figures = texts(tree).filter(at =>
          /^[\d.,+−-]$/.test(at.children.join('')),
        );
        const own = typography[variant] as TextStyle;
        const spacing = (own.letterSpacing ?? 0) / own.fontSize!;
        for (const at of figures) {
          expect(at.props.allowFontScaling).toBe(false);
          // Set as close together as the style has them.
          expect(flat(at).letterSpacing / flat(at).fontSize).toBeCloseTo(
            spacing,
            5,
          );
          expect(cellHeight(flat(at).lineHeight, 1, PixelRatio.get())).toBe(
            flat(cell).height,
          );
        }
        return figures.length;
      };
      for (const amount of [of('1250'), of(MOST, longest)]) {
        const tree = await draw(odometer(amount, { variant, sign: '+' }));
        expect(inTheirCells(tree)).toBeGreaterThan(5);
        // As it rolls too, in every row of every column.
        act(() =>
          tree.update(
            odometer(of('9', amount.unit), { variant, sign: '+', room: 312 }),
          ),
        );
        expect(columns(tree).length).toBeGreaterThan(0);
        expect(inTheirCells(tree)).toBeGreaterThan(20);
        await act(async () => {});
      }
      // The dash of an amount that is not known has no cell, and is as large.
      const [figure] = texts(await draw(odometer(of('5', nobody.unit))));
      const [dash] = texts(await draw(odometer(nobody)));
      expect(dash.children).toEqual(['-']);
      expect(dash.props.allowFontScaling).toBe(false);
      expect(flat(dash).fontSize).toBe(flat(figure).fontSize);
    },
  );

  describe('fits its room', () => {
    const { fontScale } = Dimensions.get('window');
    /** How wide `tree` is drawn, and the size its figures have stepped to. */
    const measured = (tree: ReactTestRenderer, cap: number) => {
      const scale = Math.min(fontScale, cap);
      let size = 0;
      let width = 0;
      for (const at of texts(tree)) {
        const run = at.children.join('');
        const grows = at.props.allowFontScaling === false ? 1 : scale;
        const drawn = flat(at).fontSize * grows;
        if (/^[\d+−-]$/.test(run)) {
          size = drawn / scale;
          width += 0.6 * drawn;
        } else if (/^[.,]$/.test(run)) width += 0.3 * drawn;
        // Its name, and the gap before it, which does not grow with the text.
        else width += [...run].length * 0.8 * drawn + 6;
      }
      return { width, size };
    };

    test.each<[OdometerVariant, number]>([
      ['hero', 1.2],
      ['amount', 1.2],
      ['amountDetail', 1.2],
      ['line', 1.4],
      ['row', 1.4],
    ])(
      '%s, with every digit there can be, at the largest text',
      async (variant, cap) => {
        // The text size Jest sets is twice the usual one.
        expect(fontScale).toBe(2);
        for (const room of [364, 312, 272]) {
          const tree = await draw(
            odometer(of(MOST, longest), { variant, room, sign: '+' }),
          );
          const drawn = drawnIn(tree.root);
          expect(drawn.startsWith(`+${formatUnits(MOST, 8)}`)).toBe(true);
          expect(measured(tree, cap).width).toBeLessThanOrEqual(room);
        }
        // An ordinary amount is as large as bitcoin's.
        const plain = await draw(odometer(of('1250'), { variant, room: 342 }));
        expect(measured(plain, cap).size).toBeCloseTo(
          typography[variant].fontSize,
        );
      },
    );

    test('without a room of its own it has the page', async () => {
      const { width } = Dimensions.get('window');
      const page = width - 2 * space.xl;
      const own = await draw(odometer(of(MOST, longest), { variant: 'line' }));
      const told = await draw(
        odometer(of(MOST, longest), { variant: 'line', room: page }),
      );
      expect(JSON.stringify(own.toJSON())).toBe(JSON.stringify(told.toJSON()));
    });

    test('its place keeps its height, and a new size fades in whole', async () => {
      const step = (tree: ReactTestRenderer) =>
        tree.root
          .findAllByType(LayoutAnimationConfig)
          .map(config => React.Children.toArray(config.props.children)[0])
          .map(child => String((child as React.ReactElement).key))
          .find(key => key.includes('size'));
      const outer = (tree: ReactTestRenderer) =>
        flat(tree.root.findByProps({ accessible: true }));
      const tree = await draw(
        odometer(of('1250', longest), { variant: 'line', room: 300 }),
      );
      const [before, height] = [step(tree), outer(tree).minHeight];
      expect(height).toBeGreaterThan(0);
      await act(async () =>
        tree.update(
          odometer(of(MOST, longest), { variant: 'line', room: 300 }),
        ),
      );
      expect(step(tree)).not.toBe(before);
      expect(outer(tree).minHeight).toBe(height);
    });
  });
});

describe('an amount in a line of text', () => {
  const inLine = async (amount: AssetAmount, unit: Unit, symbol: boolean) =>
    drawnIn(
      (await draw(<Text>{inlineAmount(amount, unit, symbol, 20)}</Text>)).root,
    );

  test.each(FACES)(
    'is the one face, with %s chosen and the sign %s',
    async (unit, symbol) => {
      expect(await inLine(of('1250'), unit, symbol)).toBe('12.50 USDT');
      expect(await inLine(of(null), unit, symbol)).toBe('- USDT');
      expect(await inLine(nobody, unit, symbol)).toBe('-');
    },
  );
});

describe('the vessel', () => {
  const vessel = (over: Partial<React.ComponentProps<typeof Vessel>> = {}) => (
    <Vessel
      availableSats={of('150000')}
      pendingSats={of('24580')}
      totalSats={of('174580')}
      unit="sats"
      symbol
      {...over}
    />
  );
  const touch = { nativeEvent: { pageX: 0, pageY: 0 } };
  /** Opens the pill, drawn `width` wide, with a tap. */
  const open = async (tree: ReactTestRenderer, width: number) => {
    const root = tree.root.findByProps({ accessible: true });
    await act(async () =>
      root.props.onLayout({ nativeEvent: { layout: { width } } }),
    );
    await act(async () => {
      root.props.onResponderGrant(touch);
      root.props.onResponderRelease(touch);
    });
  };

  test('reads the split in the asset, exactly', async () => {
    const tree = await draw(vessel());
    expect(a11yText(tree)[0]).toBe(
      '1,500.00 USDT ready to send, 245.80 USDT arriving',
    );
    const short = await draw(
      vessel({
        availableSats: of('18446744073709551614', longest),
        pendingSats: of('0', longest),
        totalSats: of(MOST, longest),
      }),
    );
    expect(a11yText(short)[0]).toBe(
      '184,467,440,737.09551614 LONGTICKERNAME ready to send, 0.00000001 LONGTICKERNAME out of reach',
    );
    // Why is not known: what bitcoin says of its reserve is not true of it.
    const why = (drawn: ReactTestRenderer) =>
      drawn.root.findByProps({ accessible: true }).props.accessibilityValue;
    expect(why(short)).toEqual({ text: copy.home.heldUnits });
    expect(why(tree)).toEqual({ text: 'On its way.' });
    expect(a11yProblems(tree)).toEqual([]);
  });

  test('a primary that is away is not why units are out of reach', async () => {
    const away = await draw(
      vessel({
        availableSats: of('150000'),
        pendingSats: of('0'),
        totalSats: of('174580'),
        connected: false,
      }),
    );
    expect(allText(away)).toContain(copy.home.heldUnits);
    expect(allText(away)).not.toContain(copy.home.outOfReach);
  });

  test('what is not known is said, and splits nothing', async () => {
    const tree = await draw(
      vessel({ availableSats: of(null), pendingSats: of('0') }),
    );
    expect(a11yText(tree)).toEqual(['an unknown amount of USDT ready to send']);
  });

  test('sats that are not known split nothing either', async () => {
    const tree = await draw(
      vessel({ availableSats: NaN, pendingSats: 0, totalSats: NaN }),
    );
    await act(async () =>
      tree.update(
        vessel({ availableSats: NaN, pendingSats: 0, totalSats: NaN }),
      ),
    );
    expect(a11yText(tree)).toEqual(['an unknown amount of sats ready to send']);
  });

  test('opened, both amounts stand in the pill, however long', async () => {
    const tree = await draw(vessel());
    await open(tree, 312);
    expect(drawnIn(tree.root)).toBe('1,500.00 USDT245.80 USDT');
    expect(copyViolations(tree, { data: [], tickers: ['USDT'] })).toEqual([]);
    // Two of the longest, at the largest text: every digit is there, and
    // they do not run into each other.
    const amount = of('9223372036854775807', longest);
    const both = await draw(
      vessel({
        availableSats: amount,
        pendingSats: amount,
        totalSats: of(MOST, longest),
      }),
    );
    // On the smallest page, where the pill is 208 wide.
    await open(both, 208);
    const figures = texts(both);
    expect(figures).toHaveLength(2);
    let width = 0;
    for (const at of figures) {
      const run = at.children.join('');
      expect(run.startsWith('92,233,720,368.54775807')).toBe(true);
      width += [...run].length * 0.6 * flat(at).fontSize * 1.4;
    }
    // With 12 at each end and 12 between them.
    expect(width).toBeLessThanOrEqual(208 - 3 * 12);
  });

  test('hidden, it says nothing of the asset, the split or the wait', async () => {
    const drawn = new Set<string>();
    for (const over of [
      {},
      { availableSats: of(MOST, longest), pendingSats: of('0', longest) },
      { availableSats: of(null), totalSats: of('1') },
      // Some of it out of reach, which a pill that is not hidden says.
      { totalSats: of('500000') },
    ]) {
      const tree = await draw(vessel({ ...over, masked: true }));
      expect(a11yText(tree)).toEqual([copy.home.balanceHidden]);
      drawn.add(JSON.stringify(tree.toJSON()));
    }
    expect(drawn.size).toBe(1);
  });

  test("the bitcoin record's waits are not told of an asset", async () => {
    const lfbw = {
      lastChannelize: { action: 'failed', at: NOW },
    } as unknown as React.ComponentProps<typeof Vessel>['lfbw'];
    const plain = await draw(vessel());
    const failed = await draw(vessel({ lfbw }));
    expect(allText(failed)).toBe(allText(plain));
    // Of sats it is.
    const sats = await draw(
      vessel({ lfbw, availableSats: 5, pendingSats: 5, totalSats: 10 }),
    );
    expect(allText(sats)).toContain(copy.home.vesselWait.failed);
  });

  test('units moving into the channel ripple along the seam once, and the split holds under them', async () => {
    jest.useFakeTimers();
    const timings = jest.spyOn(Reanimated, 'withTiming');
    const ripples = () =>
      timings.mock.calls.filter(([, config]) => config?.duration === RIPPLE_MS)
        .length;
    const springs = jest.spyOn(Reanimated, 'withSpring');
    /** Times the pill was sent back to its hairline. */
    const shut = () =>
      springs.mock.calls.filter(([to]) => to === HEIGHTS.hairline).length;
    const tree = await draw(vessel());
    const read = (available: string, pending: string) =>
      act(async () =>
        tree.update(
          vessel({ availableSats: of(available), pendingSats: of(pending) }),
        ),
      );
    // The same split, as each new read brings it, moves nothing.
    await read('150000', '24580');
    expect(ripples()).toBe(0);
    await read('174580', '0');
    expect(ripples()).toBe(1);
    expect(shut()).toBe(0);
    await act(async () => jest.advanceTimersByTime(CHANNELIZE_MS));
    expect(shut()).toBe(1);
    await read('174580', '0');
    expect(ripples()).toBe(1);
    // Units that are spent and others that arrive are not moved.
    await read('120000', '54580');
    expect(ripples()).toBe(1);
  });
});

describe('an activity row', () => {
  const rowOf = async (
    item: Activity,
    over: Partial<React.ComponentProps<typeof ActivityRow>> = {},
  ) => {
    const tree = await draw(
      <ActivityRow item={item} onPress={() => {}} symbol {...over} />,
    );
    const press = tree.root.find(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityRole === 'button',
    );
    // Its amount line: the ring, the time and the rail are glyphs and data.
    const [line] = texts(tree);
    return {
      tree,
      drawn: drawnIn(line),
      label: press.props.accessibilityLabel,
    };
  };
  const received = activityOf('received', 'completed', { description: '' });
  const sent = activityOf('sent', 'completed', { description: '' });
  const switched = (over: Partial<Conversion> = {}) =>
    activityOf('transfer', 'completed', {
      title: 'Switched to an asset',
      description: '',
      amountSats: 250_000,
      conversion: {
        id: 'switch',
        phase: 'done',
        message: 'The switch is done.',
        gives: { unit: null, sats: 250_000 },
        gets: { unit: usdt, units: '150000' },
        ...over,
      },
    });

  test('is in units with its sign, and heard with its ticker', async () => {
    const got = await rowOf(received, { amount: of('25000') });
    expect(got.drawn).toBe('+250.00 USDT');
    expect(got.label).toBe('Payment received, 250.00 USDT, Completed');
    const gave = await rowOf(sent, { amount: of('420') });
    expect(gave.drawn).toBe('−4.20 USDT');
    expect(copyViolations(gave.tree, { data: [], tickers: ['USDT'] })).toEqual(
      copyViolations((await rowOf(sent)).tree, { data: [] }),
    );
    expect(a11yProblems(gave.tree)).toEqual([]);
  });

  test('hidden, it is the dots alone, and says no asset', async () => {
    for (const amount of [of('25000'), of(MOST, longest), of(null)]) {
      const { tree, drawn, label } = await rowOf(received, {
        amount,
        gave: 250_000,
        hidden: true,
      });
      expect(drawn).toBe(MASK);
      expect(label).toBe('Payment received, amount hidden, Completed');
      expect(allText(tree)).not.toMatch(/USDT|LONGTICK|sats/);
    }
  });

  test('a switch shows what it got over what it gave, and says both', async () => {
    const back = switched({
      gives: { unit: usdt, units: '150000' },
      gets: { unit: null, sats: 249_000 },
    });
    const drawnOf = async (item: Activity, over = {}) => {
      const row = await rowOf(item, { ...amountsOf(item), ...over });
      // The lines of the row's middle.
      const [got, gave] = hosts(
        row.tree,
        node => node.props.numberOfLines === 1,
      );
      return { got: drawnIn(got), gave: drawnIn(gave), label: row.label };
    };
    expect(await drawnOf(switched())).toEqual({
      got: '1,500.00 USDT',
      gave: '−₿250,000',
      label: 'Switched to an asset, 250,000 sats for 1,500.00 USDT, Completed',
    });
    expect(await drawnOf(back)).toEqual({
      got: '₿249,000',
      gave: '−1,500.00 USDT',
      label: 'Switched to an asset, 1,500.00 USDT for 249,000 sats, Completed',
    });
    // A note follows what it gave, as a row has the height of two lines.
    for (const [item, line] of [
      [switched(), '−₿250,000 · Savings'],
      [back, '−1,500.00 USDT · Savings'],
    ] as const) {
      const noted = { ...item, description: 'Savings' };
      const { tree } = await rowOf(noted, amountsOf(noted));
      const lines = hosts(tree, node => node.props.numberOfLines === 1);
      expect(lines.map(drawnIn)).toEqual([expect.any(String), line]);
      // Nothing on it but data, its other texts being those of any row.
      expect(
        copyViolations(tree, { data: ['Savings'], tickers: ['USDT'] }),
      ).toEqual(copyViolations((await rowOf(sent)).tree, { data: [] }));
    }
    // Not made, it gave nothing. Hidden, there is one line of dots.
    const failed = { ...switched(), status: 'failed' as const };
    for (const row of [
      await rowOf(failed, amountsOf(failed)),
      await rowOf(back, { ...amountsOf(back), hidden: true }),
    ]) {
      expect(drawnIn(row.tree.root)).not.toContain('250,000');
      expect(drawnIn(row.tree.root)).not.toContain('−');
    }
  });

  test('the amounts of a row are what wallet-core gives, passed on as they are', () => {
    expect(amountsOf(received)).toEqual({ amount: received.amountSats });
    const asset = { unit: usdt, units: '25000', feeUnits: '1' };
    expect(amountsOf({ ...received, asset }).amount).toBe(asset);
    const both = switched();
    expect(amountsOf(both).amount).toBe(both.conversion!.gets);
    expect(amountsOf(both).gave).toBe(250_000);
    // The one side that the records name stands alone, and one of which the
    // amount is not known says so. Neither is ever 0.
    const gives = { unit: null, sats: 250_000 } as const;
    expect(amountsOf(switched({ gives, gets: null }))).toEqual({
      amount: 250_000,
    });
    const { amount, gave } = amountsOf(
      switched({ gives: null, gets: { unit: null, sats: null } }),
    );
    expect(gave).toBeUndefined();
    expect(copy.amount.spoken(amount)).toBe('an unknown amount of sats');
    expect(amountsOf(switched({ gives: null, gets: null }))).toEqual({
      amount: nobody,
    });
  });

  test('an amount that is not known went neither way', async () => {
    const { drawn, label } = await rowOf(received, { amount: nobody });
    expect(drawn).toBe('-');
    expect(label).toBe(
      'Payment received, an unknown amount of an asset, Completed',
    );
    // Sats neither, with their sign and without.
    for (const [symbol, dash] of [
      [true, '₿-'],
      [false, '- sats'],
    ] as const) {
      const sats = await rowOf(received, { amount: NaN, symbol });
      expect(sats.drawn).toBe(dash);
      expect(sats.label).toContain('an unknown amount of sats');
    }
    // Nor is one drawn for the other side of a switch.
    const half = switched({ gives: { unit: null, sats: null } });
    const row = await rowOf(half, amountsOf(half));
    expect(drawnIn(row.tree.root)).not.toContain('−');
    expect(row.label).toContain('an unknown amount of sats for 1,500.00 USDT');
  });

  test('the longest amount steps down to the room its row has, whole', async () => {
    const { tree } = await rowOf(received, { amount: of(MOST, longest) });
    const line = () => texts(tree)[0];
    const measure = tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        typeof node.props.onLayout === 'function',
    )[0];
    for (const width of [220, 180, 133]) {
      await act(async () =>
        measure.props.onLayout({ nativeEvent: { layout: { width } } }),
      );
      const drawn = drawnIn(line());
      expect(drawn.startsWith('+184,467,440,737.09551615')).toBe(true);
      const { fontSize } = flat(line());
      expect(fontSize).toBeLessThan(typography.row.fontSize);
      // And its name with it, while there is room for one.
      const name = texts(tree).find(at => at.children[0] === ' ');
      expect(name ? flat(name).fontSize : 0).toBeLessThanOrEqual(fontSize);
      expect((21 * 0.6 + 4 * 0.3) * fontSize * 1.4).toBeLessThanOrEqual(width);
    }
    // An ordinary one is as large as every other row.
    const plain = await rowOf(received, { amount: of('25000') });
    expect(flat(texts(plain.tree)[0]).fontSize).toBe(typography.row.fontSize);
  });
});
