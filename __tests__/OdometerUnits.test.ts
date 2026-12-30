import { formatUnits } from '@beignet/wallet-core';
import {
  halvesOf,
  leadingZero,
  reached,
  restingAt,
  rollPosition,
  rowInk,
  rowInView,
  startRoll,
  unitCells,
  unitScaleFor,
} from '../src/glyphs/Odometer';
import type {
  Counted,
  Halves,
  OdometerCell,
  Roll,
} from '../src/glyphs/Odometer';
import { LEAST_DRAWN, fitUnits } from '../src/glyphs/fitUnits';
import { miniWidth } from '../src/scenes/home/motion';
import { HERO_MINI, UNIT_GROWS } from '../src/stage/layout';
import { space, type as typography } from '../src/theme';
import { assetUnitOf } from '../test-support/fixtures';

/**
 * The odometer's arithmetic for an asset (REDESIGN.md 5, Odometer): its cells
 * are the characters wallet-core writes, and a roll counts through amounts of
 * up to 20 digits, which no JavaScript number holds, without a wrong digit at
 * either end or a column out of step on the way.
 */
const MOST = '18446744073709551615';
const LOW = 10n ** 10n;

const textOf = (cells: OdometerCell[]) =>
  cells
    .map(cell => (cell.kind === 'digit' ? String(cell.digit) : cell.char))
    .join('');

describe('the cells of an asset', () => {
  test('are the characters of the amount as wallet-core writes it', () => {
    for (const units of ['0', '5', '1250', '174580', '100000000', MOST]) {
      for (const decimals of [null, 0, 1, 2, 8, 12]) {
        const written = formatUnits(units, decimals);
        expect(textOf(unitCells(written))).toBe(written);
      }
    }
  });

  test('are keyed by place value, so a digit keeps its column as the amount grows', () => {
    const keys = (written: string) =>
      Object.fromEntries(
        unitCells(written).map(cell => [
          cell.key,
          cell.kind === 'digit' ? cell.digit : cell.char,
        ]),
      );
    expect(keys('4.20')).toEqual({ d2: 4, point: '.', d1: 2, d0: 0 });
    expect(keys('1,204.75')).toEqual({
      d5: 1,
      m5: ',',
      d4: 2,
      d3: 0,
      d2: 4,
      point: '.',
      d1: 7,
      d0: 5,
    });
    // Each is a place of its own, and each separator follows the digit before it.
    const cells = unitCells(formatUnits(MOST, 8));
    expect(new Set(cells.map(cell => cell.key)).size).toBe(cells.length);
    cells.forEach((cell, index) => {
      if (cell.kind === 'mark') expect(cell.place).toBe(cells[index - 1].place);
    });
  });

  test('dim the zeros after the last significant decimal, and nothing before the point', () => {
    const dimmed = (written: string) =>
      textOf(
        unitCells(written).filter(cell => cell.kind === 'digit' && cell.dim),
      );
    expect(dimmed('12.50')).toBe('0');
    expect(dimmed('12.05')).toBe('');
    expect(dimmed('1,000.00')).toBe('00');
    expect(dimmed('0.00')).toBe('00');
    // Whole units have no decimal to dim.
    expect(dimmed('1,000')).toBe('');
    expect(dimmed('0')).toBe('');
  });
});

/** An amount a roll has reached, whole, as a BigInt. */
const units = (at: Counted) => {
  const { high, low } = at as Halves;
  return BigInt(high) * LOW + BigInt(Math.floor(low));
};
const halves = (amount: bigint) => halvesOf(String(amount));
const digit = (amount: bigint, k: number) =>
  Number((amount / 10n ** BigInt(k)) % 10n);

/** What the columns of `roll` draw at `v`, highest first, a blank as a space. */
function drawn(v: number, roll: Roll, places: number, floor = 0): string {
  let figure = '';
  for (let k = places - 1; k >= 0; k--) {
    const pos = rollPosition(v, k, roll);
    const row = Math.round(pos);
    figure += rowInk(row, pos, reached(v, roll), k, floor) > 0 ? row % 10 : ' ';
  }
  return figure;
}

/** Changes that cross the halves, fill them, or are tiny in a long amount. */
const CHANGES: [string, string][] = [
  ['420', '174580'],
  ['174580', '420'],
  ['0', MOST],
  [MOST, '0'],
  [MOST, '18446744073709551614'],
  ['18446744073709551000', MOST],
  ['9999999999', '10000000001'],
  ['10000000001', '9999999999'],
  ['9999999998', '20000000003'],
  ['99999999999999999999'.slice(0, 19), '10000000000000000000'],
  ['5', '5'],
];

describe('a roll of an asset', () => {
  test('keeps every digit of an amount no number holds', () => {
    expect(halvesOf('184,467,440,737.09551615')).toEqual({
      high: 1_844_674_407,
      low: 3_709_551_615,
    });
    expect(halvesOf('12.50')).toEqual({ high: 0, low: 1_250 });
    for (const amount of ['0', '9999999999', '10000000000', MOST]) {
      expect(units(halvesOf(amount))).toBe(BigInt(amount));
    }
  });

  test.each(CHANGES)('%s to %s is exact at both ends', (from, to) => {
    const roll = startRoll(1, halvesOf(to), restingAt(halvesOf(from)));
    const places = MOST.length + 1;
    expect(drawn(0, roll, places).trim()).toBe(from);
    expect(drawn(1, roll, places).trim()).toBe(to);
    expect(units(reached(0, roll))).toBe(BigInt(from));
    expect(units(reached(1, roll))).toBe(BigInt(to));
  });

  test.each(CHANGES)(
    '%s to %s only reads the amount it has reached',
    (from, to) => {
      const [a, b] = [BigInt(from), BigInt(to)];
      const roll = startRoll(1, halvesOf(to), restingAt(halvesOf(from)));
      // What a double loses of the way between is nothing to a frame of it.
      const span = b > a ? b - a : a - b;
      const slack = span / 2n ** 48n + 1n;
      let last = a;
      for (let i = 0; i <= 256; i++) {
        const at = units(reached(i / 256, roll));
        const exact = a + ((b - a) * BigInt(i)) / 256n;
        const off = at > exact ? at - exact : exact - at;
        expect(off <= slack).toBe(true);
        // Never back the way it came.
        expect(b >= a ? at >= last : at <= last).toBe(true);
        last = at;
        for (let k = 0; k <= MOST.length; k++) {
          const pos = rollPosition(i / 256, k, roll);
          const turned = (pos - digit(at, k) + 10) % 10;
          // Its own digit, or on its way from it to the next.
          expect(turned < 1 || turned > 10 - 1e-6).toBe(true);
        }
      }
    },
  );

  test('a digit turns only while every place below it goes from 9 to 0, in step with them', () => {
    // Across the ten digits that one half holds.
    const roll: Roll = {
      from: halves(99_999_999_999n),
      to: halves(100_000_000_000n),
      lead: [],
    };
    const early = Array.from({ length: 12 }, (_, k) =>
      rollPosition(0.25, k, roll),
    );
    // The ones follow the amount, and all the rest carry together.
    expect(early[0]).toBeCloseTo(9.25);
    for (const pos of early.slice(1, 11)) expect(pos).toBeCloseTo(early[1]);
    expect(early[11]).toBeCloseTo(early[1] - 9);
    // One nine short of it, the upper half holds still.
    const still: Roll = {
      ...roll,
      from: halves(99_999_999_989n),
      to: halves(99_999_999_990n),
    };
    expect(rollPosition(0.5, 10, still)).toBe(9);
    expect(rollPosition(0.5, 11, still)).toBe(0);
  });

  test('a small change in a long amount leaves the digits above it alone', () => {
    const roll = startRoll(
      1,
      halvesOf(MOST),
      restingAt(halves(BigInt(MOST) - 5n)),
    );
    for (let i = 0; i <= 64; i++) {
      for (let k = 1; k < MOST.length; k++) {
        expect(rollPosition(i / 64, k, roll)).toBe(
          Number(MOST[MOST.length - 1 - k]),
        );
      }
    }
  });

  test('no place above the amount shows a 0, in either half', () => {
    const roll = startRoll(1, halvesOf(MOST), restingAt(halves(0n)));
    for (let i = 0; i <= 512; i++) {
      const figure = drawn(i / 512, roll, MOST.length + 1).trimStart();
      expect(figure).toMatch(/^(0|[1-9]\d*)$/);
    }
    // Eight decimals are always drawn, and the whole place before them.
    expect(drawn(0, roll, 12, 8)).toBe('   000000000');
    expect(leadingZero(halves(0n), 8, 8)).toBe(false);
    expect(leadingZero(halves(0n), 9, 8)).toBe(true);
    expect(leadingZero(halves(LOW), 9, 8)).toBe(false);
    expect(leadingZero(halves(LOW), 10, 8)).toBe(false);
    expect(leadingZero(halves(LOW), 11, 8)).toBe(true);
    expect(leadingZero({ high: 0, low: 1e10 - 0.5 }, 10, 8)).toBe(true);
  });

  test('one that takes over sets out from where each column stood', () => {
    const first = startRoll(1, halvesOf(MOST), restingAt(halves(420n)));
    for (const at of [0.13, 0.5, 0.875]) {
      const second = startRoll(at, halves(77_777n), first);
      for (let k = 0; k < MOST.length; k++) {
        const apart = Math.abs(
          rollPosition(0, k, second) - rollPosition(at, k, first),
        );
        expect(Math.min(apart, 10 - apart)).toBeLessThan(1e-6);
      }
      expect(drawn(1, second, MOST.length + 1).trim()).toBe('77777');
    }
  });

  test('columns too fast to be seen sliding show whole rows', () => {
    const roll = startRoll(1, halvesOf(MOST), restingAt(halves(0n)), 1_100);
    expect(roll.snap).toBeGreaterThan(10);
    for (const v of [0.1, 0.37, 0.9]) {
      for (let k = 0; k < (roll.snap ?? 0); k++) {
        expect(Number.isInteger(rollPosition(v, k, roll))).toBe(true);
      }
    }
  });

  test('sats keep the one number they are counted with', () => {
    const roll = startRoll(4_200, 62_235, null);
    expect(roll).toMatchObject({ from: 4_200, to: 62_235 });
    expect(reached(5_000.5, roll)).toBe(5_000.5);
    expect(rowInView(rollPosition(62_235, 0, roll), 1)).toBe(5);
  });
});

describe('the fit of an asset', () => {
  const usdt = assetUnitOf();
  const long = assetUnitOf({ ticker: 'WMWMWMWMWMWM', decimals: 8 });
  /**
   * What San Francisco takes for a figure and for a mark, by the size it is
   * drawn at, in semibold, its widest here. Roboto is narrower at every size.
   */
  const ADVANCES = [
    [26, 0.644, 0.248],
    [14, 0.645, 0.318],
    [10, 0.668, 0.341],
    [8, 0.682, 0.354],
    [6, 0.696, 0.369],
  ];
  /** How wide a row of `text` is drawn as `fit` sets it. */
  const wide = (
    text: string,
    fit: { size: number; unit: number; label: string },
    scale: number,
  ) => {
    const size = fit.size * scale;
    const [, figure, mark] =
      ADVANCES.find(([least]) => size >= least) ??
      ADVANCES[ADVANCES.length - 1];
    const marks = text.replace(/[^.,]/g, '').length;
    // W and M are the widest letters there are, at .95 and .86.
    const name = [...fit.label].reduce(
      (sum, letter) => sum + (letter === 'W' ? 0.95 : 0.87),
      0,
    );
    return (
      ((text.length - marks) * figure + marks * mark) * size +
      name * fit.unit * scale +
      // The space before the name.
      (fit.label ? 0.27 * fit.unit * scale : 0)
    );
  };

  test('an ordinary amount is drawn at the size of its place', () => {
    for (const [figure, unit, scale] of [
      [64, 15, 1.2],
      [48, 15, 1.2],
      [40, 15, 1.2],
      [20, 15, 1.4],
      [16, 12, 1.4],
      [12, 12, 1.4],
    ]) {
      expect(
        fitUnits('+12.50', usdt, { figure, unit, room: 342, scale }),
      ).toMatchObject({ size: figure, unit, label: 'USDT' });
    }
  });

  test.each([0, 1, 2, 8, 12])(
    'the longest amount, with %s decimals, fits every place at the largest text',
    decimals => {
      const text = `+${formatUnits(MOST, decimals)}`;
      for (const figure of [64, 48, 40, 20, 16, 12]) {
        for (const scale of [1, 1.2, 1.4]) {
          // Pages of 430, 360 and 320, a row's middle on them, and half of the
          // pill, beside another amount.
          for (const room of [382, 312, 272, 243, 173, 133, 141, 106, 86]) {
            const fit = fitUnits(text, long, { figure, unit: 15, room, scale });
            expect(wide(text, fit, scale)).toBeLessThanOrEqual(room);
            expect(fit.size).toBeLessThanOrEqual(figure);
            expect(fit.unit).toBeLessThanOrEqual(fit.size);
          }
        }
      }
    },
  );

  test('the figures are as large as their tracking allows', () => {
    const at = (tracking?: number) =>
      fitUnits('1,234,567.89', usdt, {
        figure: 64,
        unit: 15,
        room: 345,
        scale: 1,
        tracking,
      }).size;
    expect(at(-3 / 64)).toBe(48);
    expect(at()).toBe(40);
  });

  test('a currency sign in a name takes as much as its widest letter', () => {
    const at = (ticker: string) =>
      fitUnits('1', assetUnitOf({ ticker }), {
        figure: 16,
        unit: 10,
        room: 300,
        scale: 1,
      }).wide;
    expect(at('USD₮')).toBe(at('USDM'));
  });

  test('the figures step down before the name is cut, and the name goes before they are hard to read', () => {
    const text = formatUnits(MOST, 8);
    const at = (room: number, scale = 1) =>
      fitUnits(text, long, { figure: 64, unit: 15, room, scale });
    const whole = 'WMWMWMW…';
    // Room for all of it, at one size after another.
    expect(at(1_200)).toMatchObject({ size: 64, unit: 15, label: whole });
    expect(at(500).label).toBe(whole);
    expect(at(500).size).toBeLessThan(64);
    // At the smallest size that is read easily, less and less of the name.
    const names = [250, 230, 210, 190, 170, 155].map(room => at(room));
    names.reduce((before, after) => {
      expect(after.size).toBeLessThanOrEqual(before.size);
      expect(after.label.length).toBeLessThanOrEqual(before.label.length);
      return after;
    });
    for (const { size } of names) {
      expect(size).toBeGreaterThanOrEqual(LEAST_DRAWN);
    }
    expect(names[names.length - 1].label).toBe('');
    // Only then smaller figures, and still all of them.
    expect(at(130).size).toBeLessThan(LEAST_DRAWN);
    // The largest text draws a small size as large as that.
    const { size } = at(230, 1.4);
    expect(size).toBeLessThan(LEAST_DRAWN);
    expect(size * 1.4).toBeGreaterThanOrEqual(LEAST_DRAWN);
  });

  test('a short ID gives up its end before the figures get smaller than bitcoin ever has them', () => {
    const asset = assetUnitOf({ ticker: null, decimals: null });
    const whole = `#${asset.shortId}`;
    const start = `${whole.slice(0, 7)}…`;
    const at = (figure: number, room: number, scale: number, unit = 15) =>
      fitUnits('174,580', asset, { figure, unit, room, scale });
    // On most phones it is whole, and the hero no smaller than 40.
    expect(at(64, 363, 1)).toMatchObject({ size: 48, label: whole });
    expect(at(64, 312, 1)).toMatchObject({ size: 40, label: whole });
    // At the largest text it would leave them 32, and 16 on a small phone.
    expect(at(64, 363, 1.2)).toMatchObject({ size: 48, label: start });
    expect(at(64, 272, 1.2)).toMatchObject({ size: 32, label: start });
    // In a row too.
    expect(at(16, 210, 1, 12)).toMatchObject({ size: 16, label: whole });
    expect(at(16, 176, 1.4, 12)).toMatchObject({ size: 12, label: start });
    // A ticker is never longer than that, and stays as it was.
    const ticker = assetUnitOf({ ticker: 'LONGNAME' });
    expect(
      fitUnits('174,580', ticker, {
        figure: 64,
        unit: 15,
        room: 272,
        scale: 1.2,
      }).label,
    ).toBe('LONGNAME');
  });

  test('the smallest text still sets an ordinary amount as large as its place', () => {
    const room = 342;
    for (const scale of [0.5, 0.8, 0.85]) {
      expect(
        fitUnits('12.50', usdt, { figure: 12, unit: 12, room, scale }),
      ).toMatchObject({ size: 12, unit: 12, label: 'USDT' });
      // And one with no room for that gives up its name, and then its size.
      const text = formatUnits(MOST, 8);
      const tight = { figure: 12, unit: 12, room: 100, scale };
      const fit = fitUnits(text, long, tight);
      expect(fit.label).toBe('');
      expect(wide(text, fit, scale)).toBeLessThanOrEqual(100);
    }
  });

  test('the name keeps its size as the hero shrinks, and never outgrows its figures', () => {
    // At home it is as it is set, whatever that is.
    for (const [size, unit] of [
      [64, 15],
      [26, 15],
      [12, 12],
      [8, 8],
    ]) {
      expect(unitScaleFor(1, size, unit)).toBe(1);
    }
    // In the strip a name set at 15 is drawn at 15, as bitcoin's is.
    const strip = 20 / 64;
    expect(unitScaleFor(strip, 64, 15) * strip * 15).toBeCloseTo(15);
    // Beside smaller figures, at three quarters of them.
    expect(unitScaleFor(strip, 26, 15) * strip * 15).toBeCloseTo(
      0.75 * 26 * strip,
    );
    // One that is set smaller is never drawn larger than it is set.
    expect(unitScaleFor(strip, 64, 10) * strip * 10).toBeCloseTo(10);
  });

  test.each([320, 360, 393, 430])(
    'on a page %s across the strip has room for any name, as it has for "sats"',
    page => {
      const room = page - 2 * space.xl;
      // What stands beside the strip counts on this and no more.
      const most = miniWidth(page);
      const { fontSize: figure, letterSpacing } = typography.hero;
      const tracking = letterSpacing / figure;
      // What San Francisco takes for each letter of a name, at the most.
      const em = (letter: string) =>
        letter === 'W'
          ? 0.97
          : /[Mm…]/.test(letter)
          ? 0.88
          : /[A-Zw]/.test(letter)
          ? 0.79
          : 0.64;
      const nameless = { ticker: null, shortId: '888888…bbbbbb' };
      for (const scale of [0.85, 1, 1.2]) {
        for (const over of [
          { ticker: 'USDT' },
          { ticker: 'POINTS' },
          { ticker: 'LONGNAMES' },
          { ticker: 'WMWMWMWMW' },
          nameless,
        ]) {
          for (const held of ['5', '420', '1250', '174580', '2500000', MOST]) {
            const text = formatUnits(held, 2);
            const fit = fitUnits(text, assetUnitOf(over), {
              figure,
              unit: 15,
              room,
              scale,
              tracking,
            });
            const marks = text.replace(/[^.,]/g, '').length;
            const figures = (text.length - marks) * (0.611 + tracking);
            const name = [...fit.label].reduce((sum, at) => sum + em(at), 0);
            const at = unitScaleFor(HERO_MINI, fit.size, fit.unit, fit);
            // The container never draws it larger than it is drawn at home.
            expect(at).toBeGreaterThanOrEqual(1);
            expect(at * HERO_MINI).toBeLessThanOrEqual(1);
            const strip =
              HERO_MINI *
              ((figures + marks * 0.3) * fit.size * scale +
                (fit.label ? 6 : 0) +
                name * fit.unit * scale * at);
            expect(strip).toBeLessThanOrEqual(most);
          }
        }
      }
    },
  );

  test('a name as short as "sats" is as large in the strip as that is', () => {
    const room = 345;
    for (const held of ['1250', '99999']) {
      const fit = fitUnits(formatUnits(held, 2), usdt, {
        figure: 64,
        unit: 15,
        room,
        scale: 1,
      });
      expect(unitScaleFor(HERO_MINI, fit.size, fit.unit, fit)).toBe(
        unitScaleFor(HERO_MINI, fit.size),
      );
      // Nor is there anything to hold back where nothing is shrunk.
      expect(unitScaleFor(1, fit.size, fit.unit, fit)).toBe(1);
    }
  });

  test('what "sats" may grow by is what it does at the largest text, and a little over', () => {
    // Four letters, as wide as any of them is, at the size the unit is set.
    const sats = 4 * 0.62 * 15;
    const grows = (text: number) =>
      sats * text * HERO_MINI * (unitScaleFor(HERO_MINI, 64) - 1);
    expect(grows(1)).toBeLessThan(grows(1.2));
    expect(grows(1.2)).toBeLessThanOrEqual(UNIT_GROWS);
    expect(UNIT_GROWS - grows(1.2)).toBeLessThan(1);
  });

  test('a longer one grows by what "sats" may, and by what is left over', () => {
    const place = { figure: 64, unit: 15, room: 363, scale: 1 };
    const points = assetUnitOf({ ticker: 'POINTS' });
    const fit = fitUnits('1,745.80', points, place);
    const at = unitScaleFor(HERO_MINI, fit.size, fit.unit, fit);
    expect(at).toBeLessThan(unitScaleFor(HERO_MINI, fit.size, fit.unit));
    expect((at - 1) * HERO_MINI * fit.wide).toBeCloseTo(
      UNIT_GROWS + HERO_MINI * fit.spare,
    );
  });

  test('an asset nobody has named, and one that is hidden, have no name to fit', () => {
    for (const unit of ['unknown', null] as const) {
      expect(
        fitUnits('••••••', unit, {
          figure: 64,
          unit: 15,
          room: 342,
          scale: 1.2,
        }),
      ).toMatchObject({ size: 64, unit: 15, label: '' });
    }
  });

  test('what else stands in the row takes its room, which does not grow with the text', () => {
    const at = (beside: number) =>
      fitUnits('174,580.25', usdt, {
        figure: 48,
        unit: 15,
        room: 342,
        scale: 1,
        beside,
      }).size;
    expect(at(0)).toBe(48);
    expect(at(80)).toBeLessThan(48);
  });
});
