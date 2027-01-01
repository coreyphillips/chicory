import type { WalletRecord } from '@beignet/wallet-core';
import {
  CHANNEL_FLOOR_SATS,
  RESERVE_FLOOR_SATS,
  RESERVE_SHARE,
  apartVisual,
  unreachableSats,
  vesselVisual,
} from '../src/scenes/home/visual';
import type { VesselVisual } from '../src/scenes/home/visual';
import { copy } from '../src/design/copy';
import { vesselWords } from '../src/glyphs/Vessel';
import { assetUnitOf, snapshotOf } from '../test-support/fixtures';

/**
 * The vessel table (REDESIGN.md 5, Vessel): what the pill under the hero
 * looks like for each reason money can be on its way.
 */
type Lfbw = NonNullable<WalletRecord['lfbw']>;
type Channelize = NonNullable<Lfbw['lastChannelize']>;

const AT = 1_700_000_000_000;
const IN_FLIGHT = { availableSats: 75_000, pendingSats: 25_000 };
const SETTLED = { availableSats: 100_000, pendingSats: 0 };

const lfbw = (over: Partial<Lfbw> = {}): Lfbw => ({ enabled: true, ...over });
const decided = (
  action: Channelize['action'],
  reason?: string,
): Partial<Lfbw> => ({ lastChannelize: { action, at: AT, reason } });
const splice = (state: 'conflicted' | 'reverted'): Partial<Lfbw> => ({
  lastSplice: { state, spliceTxid: null, conflictTxid: null, at: AT },
});

/** Money on its way with nothing to explain it: plain glass and a sweep. */
const GLASS: VesselVisual = {
  weight: 'swollen',
  solid: 0.75,
  unreachable: 0,
  reach: null,
  onHold: 0,
  apart: 0,
  fill: 'glass',
  sheen: 'sweep',
  glyph: null,
  tone: 'bloom',
  retry: false,
};

test('everything spendable is a hairline, whole and plain', () => {
  expect(vesselVisual(SETTLED, undefined)).toEqual({
    ...GLASS,
    weight: 'hairline',
    solid: 1,
    sheen: 'none',
  });
});

test('money in flight swells the pill, split by what can be spent now', () => {
  expect(vesselVisual(IN_FLIGHT, undefined)).toEqual(GLASS);
  expect(vesselVisual(IN_FLIGHT, lfbw())).toEqual(GLASS);
});

test('an empty wallet draws a whole hairline rather than dividing by zero', () => {
  expect(
    vesselVisual({ availableSats: 0, pendingSats: 0 }, undefined).solid,
  ).toBe(1);
});

describe('the rows of the table', () => {
  test.each<[string, Partial<Lfbw>, Partial<VesselVisual>]>([
    ['a splice-in: a sprout', decided('splice-in'), { glyph: 'sprout' }],
    ['a channel open: a sprout', decided('open'), { glyph: 'sprout' }],
    ['a dual-funded open: a sprout', decided('open-v2'), { glyph: 'sprout' }],
    [
      'waiting on the fee: honey glass and a gauge, no sheen',
      decided('wait', 'fee-too-high'),
      { fill: 'honey', sheen: 'none', glyph: 'gauge', tone: 'honey' },
    ],
    [
      'a failed move: radish glass and a retry',
      decided('failed'),
      {
        fill: 'radish',
        sheen: 'none',
        glyph: 'refresh',
        tone: 'radish',
        retry: true,
      },
    ],
    [
      'waiting on a splice: a slow sheen and a clock',
      decided('wait', 'splicing'),
      { sheen: 'slow', glyph: 'clock' },
    ],
    [
      'waiting on a pending channel: a slow sheen and a clock',
      decided('wait', 'channel-pending'),
      { sheen: 'slow', glyph: 'clock' },
    ],
    [
      'waiting on confirmations: a slow sheen and a clock',
      decided('wait', 'unconfirmed'),
      { sheen: 'slow', glyph: 'clock' },
    ],
    [
      'a splice conflicted: a reversed honey sheen and a rewind',
      splice('conflicted'),
      { fill: 'honey', sheen: 'reversed', glyph: 'rewind', tone: 'honey' },
    ],
    [
      'a splice reverted: a sage wash and a rewind',
      splice('reverted'),
      { fill: 'sage', sheen: 'none', glyph: 'rewind', tone: 'sage' },
    ],
    [
      "a payer's funding: an inflow",
      { unpairedFunding: { at: AT } },
      { glyph: 'inflow' },
    ],
  ])('%s', (_name, record, look) => {
    expect(vesselVisual(IN_FLIGHT, lfbw(record))).toEqual({
      ...GLASS,
      ...look,
    });
  });
});

describe('below the channel floor', () => {
  const belowFloor = decided('wait', 'below-floor');
  /** A 10,000 sat deposit on chain, too small to move on its own. */
  const DEPOSIT = { availableSats: 30_000, pendingSats: 10_000 };

  test('a deposit too small to move is dust seeds', () => {
    expect(vesselVisual(DEPOSIT, lfbw(belowFloor))).toEqual({
      ...GLASS,
      fill: 'seeds',
      sheen: 'none',
      tone: 'dust',
    });
    expect(CHANNEL_FLOOR_SATS).toBe(25_000);
    expect(
      vesselVisual(
        { availableSats: 0, pendingSats: CHANNEL_FLOOR_SATS - 1 },
        lfbw(belowFloor),
      ).fill,
    ).toBe('seeds');
  });

  test('money confirming into a new channel or a splice waits on its clock', () => {
    // The engine weighs only what is left on chain, so it records below the
    // floor while an open (69,235 sats) or a splice (30,000) confirms.
    const confirming = { ...GLASS, sheen: 'slow', glyph: 'clock' };
    expect(
      vesselVisual({ availableSats: 0, pendingSats: 69_235 }, lfbw(belowFloor)),
    ).toEqual({ ...confirming, solid: 0 });
    expect(
      vesselVisual(
        { availableSats: 60_504, pendingSats: 30_000 },
        lfbw(belowFloor),
      ),
    ).toEqual({ ...confirming, solid: 60_504 / 90_504 });
    // The floor's worth exactly has already been moved.
    expect(vesselVisual(IN_FLIGHT, lfbw(belowFloor))).toEqual(confirming);
  });

  test("a payer's transfer growing the channel is an inflow, never seeds", () => {
    expect(
      vesselVisual(
        DEPOSIT,
        lfbw({ ...belowFloor, unpairedFunding: { at: AT } }),
      ),
    ).toEqual({ ...GLASS, glyph: 'inflow' });
  });
});

test('a decision whose money has already moved styles nothing', () => {
  for (const record of [
    decided('failed'),
    decided('wait', 'fee-too-high'),
    decided('open'),
    { unpairedFunding: { at: AT } },
  ]) {
    expect(vesselVisual(SETTLED, lfbw(record))).toEqual(
      vesselVisual(SETTLED, undefined),
    );
  }
});

test('a splice conflict is told even with nothing left in flight', () => {
  expect(vesselVisual(SETTLED, lfbw(splice('conflicted')))).toMatchObject({
    weight: 'hairline',
    glyph: 'rewind',
    tone: 'honey',
  });
});

test('a failure outranks a conflict, and a conflict outranks an explanation', () => {
  expect(
    vesselVisual(
      IN_FLIGHT,
      lfbw({ ...decided('failed'), ...splice('conflicted') }),
    ).tone,
  ).toBe('radish');
  expect(
    vesselVisual(
      IN_FLIGHT,
      lfbw({ ...decided('open'), ...splice('conflicted') }),
    ).glyph,
  ).toBe('rewind');
});

describe('money out of reach', () => {
  /*
   * The device pass (P10) after the primary moved to a new node: the old
   * channel's peer was away, so 84,488 of 84,488 could not be sent while the
   * dot was sage and the vessel drew the hairline of everything spendable.
   */
  test('a channel whose peer is away takes its share of the pill', () => {
    const away = { totalSats: 84_488, availableSats: 0, pendingSats: 0 };
    expect(unreachableSats(away)).toBe(84_488);
    expect(vesselVisual(away, undefined)).toEqual({
      ...GLASS,
      solid: 0,
      unreachable: 1,
      reach: 'held',
      sheen: 'none',
    });
    // Only a disconnected primary says the money is in a channel away.
    expect(vesselVisual(away, undefined, false).reach).toBe('unplugged');
    // After a cold launch, before the old peer reconnected.
    const split = { totalSats: 123_963, availableSats: 28_929, pendingSats: 0 };
    expect(unreachableSats(split)).toBe(95_034);
    expect(vesselVisual(split, undefined)).toMatchObject({
      weight: 'swollen',
      solid: 28_929 / 123_963,
      unreachable: 95_034 / 123_963,
    });
  });

  test('a channel reserve alone is never out of reach', () => {
    expect(RESERVE_SHARE).toBe(0.02);
    expect(RESERVE_FLOOR_SATS).toBe(1_000);
    // The reserves the pass measured: 1.1% of one channel, and the 546 sat
    // dust floor of a smaller one, which was 1.85% of it.
    for (const reserve of [
      { totalSats: 88_488, availableSats: 87_504, pendingSats: 0 },
      { totalSats: 29_475, availableSats: 28_929, pendingSats: 0 },
      // A small wallet whose whole balance is its channel's reserve.
      { totalSats: 800, availableSats: 0, pendingSats: 0 },
    ]) {
      expect(unreachableSats(reserve)).toBe(0);
      expect(vesselVisual(reserve, undefined)).toEqual(
        vesselVisual({ ...reserve, totalSats: undefined }, undefined),
      );
    }
    // With nothing in flight, that is the hairline of everything spendable.
    expect(
      vesselVisual(
        { totalSats: 88_488, availableSats: 87_504, pendingSats: 0 },
        undefined,
      ).weight,
    ).toBe('hairline');
  });

  test('a large channel the wallet holds little of is held back, never said to be away', () => {
    // A 1,000,000 sat just-in-time channel holding 20,000: its 1% reserve is
    // half of what the wallet holds, with the peer right there.
    const jit = { totalSats: 20_000, availableSats: 10_000, pendingSats: 0 };
    expect(unreachableSats(jit)).toBe(10_000);
    expect(vesselVisual(jit, undefined, true)).toMatchObject({
      weight: 'swollen',
      reach: 'held',
      glyph: null,
    });
  });

  test('the threshold sits just past what a reserve explains, on both sides', () => {
    const total = 100_000;
    const limit = RESERVE_SHARE * total + RESERVE_FLOOR_SATS;
    const gap = (sats: number) => ({
      totalSats: total,
      availableSats: total - sats - 5_000,
      pendingSats: 5_000,
    });
    expect(unreachableSats(gap(limit))).toBe(0);
    expect(unreachableSats(gap(limit + 1))).toBe(limit + 1);
  });

  test('money out of reach sits beside money arriving, and the glass keeps its look', () => {
    const both = {
      totalSats: 100_000,
      availableSats: 40_000,
      pendingSats: 30_000,
    };
    expect(
      vesselVisual(both, lfbw(decided('wait', 'channel-pending'))),
    ).toEqual({
      ...GLASS,
      solid: 0.4,
      unreachable: 0.3,
      reach: 'held',
      sheen: 'slow',
      glyph: 'clock',
    });
  });
});

describe('coins that stay on chain beside the one channel', () => {
  const beside = {
    totalSats: 100_000,
    availableSats: 80_000,
    pendingSats: 20_000,
  };
  const STILL: VesselVisual = {
    ...GLASS,
    solid: 0.8,
    apart: 0.2,
    sheen: 'none',
  };

  test('take their own share of the pill, with nothing on its way', () => {
    expect(vesselVisual(beside, undefined, true, 20_000)).toEqual(STILL);
    expect(vesselWords(STILL)).toBeNull();
    // What the record says of money going into the channel is not about them.
    for (const record of [
      decided('wait', 'below-floor'),
      decided('wait', 'unconfirmed'),
      decided('failed'),
      decided('splice-in'),
      { unpairedFunding: { at: AT } },
    ]) {
      expect(vesselVisual(beside, lfbw(record), true, 20_000)).toEqual(STILL);
    }
  });

  test('leave the glass to what does arrive, as from a channel that closes', () => {
    const closing = {
      totalSats: 250_000,
      availableSats: 0,
      pendingSats: 250_000,
    };
    const both = vesselVisual(closing, undefined, true, 50_000);
    expect(both).toEqual({ ...GLASS, solid: 0, apart: 0.2 });
    expect(vesselWords(both)).toBe(copy.home.vesselWait.arriving);
  });

  test('are not in a channel that is away', () => {
    const away = { totalSats: 100_000, availableSats: 0, pendingSats: 20_000 };
    expect(vesselVisual(away, undefined, false, 20_000)).toEqual({
      ...STILL,
      solid: 0,
      unreachable: 0.8,
      reach: 'unplugged',
    });
  });

  const NONE = {
    unconfirmedSats: 0,
    confirmedSats: 0,
    openingSats: 0,
    splicingSats: 0,
    closingSats: 0,
    erroredSats: 0,
  };
  const holding = (
    balance: Partial<Record<keyof typeof NONE, number>>,
    { availableSats = 0, receivableSats = 0, assets = true } = {},
  ) => {
    const pending = { ...NONE, ...balance };
    const pendingSats = Object.values(pending).reduce((a, b) => a + b, 0);
    const totalSats = availableSats + pendingSats;
    return apartVisual(
      snapshotOf({
        wallet: assets ? { assets: true } : {},
        balance: {
          totalSats,
          availableSats,
          pendingSats,
          pending,
          receivableSats,
        },
      }),
    );
  };

  test('are those of a wallet that has, or had, something in a channel', () => {
    for (const [balance, more] of [
      [{ confirmedSats: 20_000 }, { availableSats: 80_000 }],
      [{ unconfirmedSats: 20_000 }, { availableSats: 80_000 }],
      // All of it was paid out, and the channel can still take some in.
      [{ confirmedSats: 20_000 }, { receivableSats: 90_000 }],
      // It opens, with part of them left over, or it closes.
      [{ unconfirmedSats: 20_000, openingSats: 80_000 }, {}],
      [{ confirmedSats: 20_000, closingSats: 80_000 }, {}],
    ] as const) {
      expect(holding(balance, more)).toMatchObject({
        sats: 20_000,
        still: 20_000,
      });
    }
  });

  test('are not those of a first deposit, which goes into the channel it makes', () => {
    for (const balance of [
      { unconfirmedSats: 200_000 },
      { confirmedSats: 200_000 },
      { confirmedSats: 150_000, unconfirmedSats: 50_000 },
    ]) {
      expect(holding(balance)).toMatchObject({ sats: 200_000, still: 0 });
    }
    // Nor of a wallet that moves all its coins into a channel.
    expect(
      holding(
        { confirmedSats: 20_000 },
        { availableSats: 80_000, assets: false },
      ),
    ).toBeNull();
  });
});

describe('in an asset', () => {
  const MOST = 18_446_744_073_709_551_615n;
  const unit = assetUnitOf({ decimals: 8 });
  const of = (units: bigint | null) => ({
    unit,
    units: units === null ? null : String(units),
  });
  const balanceOf = (
    available: bigint | null,
    pending: bigint | null,
    total: bigint | null,
  ) => ({
    availableSats: of(available),
    pendingSats: of(pending),
    totalSats: of(total),
  });
  const HAIRLINE = {
    ...GLASS,
    weight: 'hairline',
    solid: 1,
    sheen: 'none',
  };

  test('all of it ready to send is a hairline', () => {
    for (const all of [0n, 1n, 174_580n, MOST]) {
      expect(vesselVisual(balanceOf(all, 0n, all), undefined)).toEqual(
        HAIRLINE,
      );
    }
  });

  test('each part takes its share, of amounts of up to twenty digits', () => {
    const tenth = MOST / 10n;
    const split = balanceOf(tenth * 6n, tenth, MOST);
    expect(unreachableSats(split)).toEqual(of(MOST - tenth * 7n));
    const visual = vesselVisual(split, undefined);
    expect(visual).toMatchObject({
      weight: 'swollen',
      reach: 'held',
      sheen: 'sweep',
    });
    expect(visual.solid).toBeCloseTo(0.6, 5);
    expect(visual.unreachable).toBeCloseTo(0.3, 5);
    // A channel that is away keeps every unit within reach, so what is out of
    // reach is not for that.
    expect(vesselVisual(split, undefined, false).reach).toBe('held');
  });

  test('the least there can be on its way is still on its way', () => {
    const visual = vesselVisual(balanceOf(MOST - 1n, 1n, MOST), undefined);
    expect(visual.weight).toBe('swollen');
    expect(visual.solid).toBeLessThan(1);
    expect(vesselWords(visual)).toBe('On its way.');
  });

  test('no unit of an asset is a reserve, so the least gap is out of reach', () => {
    const total = 1_000_000n;
    const gap = (units: bigint) => balanceOf(total - units, 0n, total);
    // As many sats would be put down to the reserve that bitcoin keeps.
    expect(
      unreachableSats({
        totalSats: 1_000_000,
        availableSats: 980_000,
        pendingSats: 0,
      }),
    ).toBe(0);
    for (const units of [1n, 20_000n, total]) {
      expect(unreachableSats(gap(units))).toEqual(of(units));
      expect(vesselVisual(gap(units), undefined)).toMatchObject({
        weight: 'swollen',
        reach: 'held',
        sheen: 'none',
      });
    }
    // Nothing of it is on its way, however little is out of reach.
    expect(vesselWords(vesselVisual(gap(1n), undefined))).toBeNull();
    // Parts read a moment after their total can hold more than it.
    expect(unreachableSats(balanceOf(5n, 5n, 1n))).toEqual(of(0n));
    expect(vesselVisual(balanceOf(5n, 5n, 1n), undefined).solid).toBe(0.5);
    // Without a total there is nothing to miss.
    const { availableSats, pendingSats } = balanceOf(5n, 5n, 1n);
    expect(unreachableSats({ availableSats, pendingSats })).toEqual(of(0n));
  });

  test('an amount that is not known splits nothing, and is not taken for none', () => {
    for (const balance of [
      balanceOf(null, 0n, 100n),
      balanceOf(null, null, null),
      balanceOf(50n, null, 100n),
      balanceOf(50n, 0n, null),
    ]) {
      expect(unreachableSats(balance)).toEqual(of(null));
      expect(vesselVisual(balance, undefined)).toEqual(HAIRLINE);
    }
  });
});
