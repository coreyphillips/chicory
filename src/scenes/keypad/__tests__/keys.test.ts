import { parseUnits } from '@beignet/wallet-core';
import { assetUnitOf } from '../../../../test-support/fixtures';
import { number } from '../../../theme';
import {
  MOST_DIGITS,
  amountCells,
  digitsOnly,
  grouped,
  isBlank,
  keyIdle,
  keyedText,
  pointKey,
  pressKey,
  unitsOf,
} from '../keys';
import type { KeyName } from '../keys';

describe('pressKey', () => {
  test.each([
    ['', '4', '4'],
    ['4', '2', '42'],
    ['42', 'back', '4'],
    ['4', 'back', ''],
    ['', 'back', ''],
  ] as const)('%p then %p is %p', (digits, key, after) => {
    expect(pressKey(digits, key)).toBe(after);
  });

  test('a zero before any other digit adds nothing', () => {
    expect(pressKey('', '0')).toBe('');
    expect(pressKey('4', '0')).toBe('40');
  });

  test('refuses a digit past the most an amount of sats needs', () => {
    const full = '1'.repeat(MOST_DIGITS);
    expect(pressKey(full.slice(1), '1')).toBe(full);
    expect(pressKey(full, '1')).toBeNull();
    // Deleting is never refused.
    expect(pressKey(full, 'back')).toBe(full.slice(1));
  });
});

describe('keyIdle', () => {
  test('zero and backspace do nothing to an empty amount, and say so', () => {
    for (const blank of ['', '0', '00']) {
      expect(isBlank(blank)).toBe(true);
      expect(keyIdle(isBlank(blank), '0')).toBe(true);
      expect(keyIdle(isBlank(blank), 'back')).toBe(true);
      expect(keyIdle(isBlank(blank), '4')).toBe(false);
    }
    expect(isBlank('40')).toBe(false);
    expect(keyIdle(isBlank('4'), '0')).toBe(false);
    expect(keyIdle(isBlank('4'), 'back')).toBe(false);
  });

  test('an idle key is one that leaves the amount showing as it was', () => {
    const keys = ['0', '1', '5', '9', 'back'] as const;
    for (const digits of ['', '0', '4', '40']) {
      for (const key of keys) {
        if (keyIdle(isBlank(digits), key)) {
          expect(amountCells(pressKey(digits, key) ?? '')).toEqual(
            amountCells(digits),
          );
        }
      }
    }
  });
});

describe('grouped', () => {
  test.each([4_200, 24_425, 1_000_000, 7, 2_100_000_000_000_000])(
    '%p groups as the amount formatter does',
    value => {
      expect(grouped(String(value))).toBe(number(value));
    },
  );

  test('works on the digits, so nothing is rounded on the way', () => {
    expect(grouped('9999999999999999')).toBe('9,999,999,999,999,999');
  });

  test('drops what is not a digit and the zeros in front', () => {
    expect(grouped('12,345 sats')).toBe('12,345');
    expect(grouped('05')).toBe('5');
    expect(grouped('')).toBe('');
    expect(digitsOnly('0.5')).toBe('05');
  });
});

describe('amountCells', () => {
  test('one cell per digit, each carrying the separator after it', () => {
    expect(amountCells('4200')).toEqual([
      { key: 'd0', text: '4,' },
      { key: 'd1', text: '2' },
      { key: 'd2', text: '0' },
      { key: 'd3', text: '0' },
    ]);
  });

  test('a digit keeps its cell as more are keyed after it', () => {
    const before = amountCells('420').map(cell => cell.key);
    const after = amountCells('4200').map(cell => cell.key);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  test('an amount of nothing, or of zeros, has no cells', () => {
    expect(amountCells('')).toEqual([]);
    expect(amountCells('000')).toEqual([]);
  });
});

/** The most units an asset can have, 2^64-1. */
const MOST = '18446744073709551615';
const usdt = assetUnitOf();
const points = assetUnitOf({ ticker: 'POINTS', decimals: null });
const places = (decimals: number) => assetUnitOf({ decimals });

describe('sats have no point', () => {
  test('its key is not on the pad, and does nothing if it is asked for', () => {
    expect(pointKey('', null)).toBe('none');
    expect(pointKey('42', null)).toBe('none');
    expect(pressKey('42', 'point')).toBeNull();
    expect(pressKey('', 'point')).toBeNull();
  });
});

describe('an amount of an asset, keyed', () => {
  /** What `keys` leave, one after another; a refused one changes nothing. */
  const keyed = (keys: string, asset = usdt, from = '') =>
    [...keys].reduce((text, key) => {
      const name = key === '.' ? 'point' : key === '<' ? 'back' : key;
      return pressKey(text, name as KeyName, asset) ?? text;
    }, from);

  test.each([
    ['1234.5', '1234.5', '1,234.5', '123450'],
    ['1234.', '1234.', '1,234.', '123400'],
    ['.5', '0.5', '0.5', '50'],
    ['0.05', '0.05', '0.05', '5'],
    ['0005', '5', '5', '500'],
    ['1000000', '1000000', '1,000,000', '100000000'],
    ['12.34', '12.34', '12.34', '1234'],
  ])('the keys %s leave %s, shown as %s', (keys, text, shown, units) => {
    expect(keyed(keys)).toBe(text);
    expect(grouped(text, usdt)).toBe(shown);
    expect(unitsOf(text, usdt)).toBe(units);
  });

  test('one point, and a zero before it when nothing was keyed', () => {
    expect(pressKey('', 'point', usdt)).toBe('0.');
    expect(pressKey('0', 'point', usdt)).toBe('0.');
    expect(pressKey('12', 'point', usdt)).toBe('12.');
    expect(pressKey('12.', 'point', usdt)).toBeNull();
    expect(pressKey('12.3', 'point', usdt)).toBeNull();
    expect(pointKey('', usdt)).toBe('live');
    expect(pointKey('12', usdt)).toBe('live');
    expect(pointKey('12.', usdt)).toBe('idle');
    expect(pointKey('1,234.5', usdt)).toBe('idle');
  });

  test('none for an asset of whole units, or whose decimals are not known', () => {
    for (const asset of [points, places(0)]) {
      expect(pointKey('', asset)).toBe('none');
      expect(pressKey('12', 'point', asset)).toBeNull();
      expect(pressKey('', 'point', asset)).toBeNull();
      expect(keyed('1700', asset)).toBe('1700');
      expect(unitsOf('1700', asset)).toBe('1700');
      expect(unitsOf('17.5', asset)).toBeNull();
    }
  });

  test('no more places than the asset has', () => {
    expect(pressKey('12.3', '4', usdt)).toBe('12.34');
    expect(pressKey('12.34', '5', usdt)).toBeNull();
    expect(pressKey('12.34', '0', usdt)).toBeNull();
    expect(pressKey(`0.${'0'.repeat(11)}`, '1', places(12))).toBe(
      `0.${'0'.repeat(11)}1`,
    );
    // Deleting is never refused.
    expect(pressKey('12.34', 'back', usdt)).toBe('12.3');
  });

  test('nothing over what an asset can have', () => {
    const whole = places(0);
    expect(pressKey(MOST.slice(0, -1), '5', whole)).toBe(MOST);
    expect(pressKey(MOST.slice(0, -1), '6', whole)).toBeNull();
    expect(pressKey(MOST, '0', whole)).toBeNull();
    expect(unitsOf(MOST, whole)).toBe(MOST);
    // The places still to come count, since they are part of the units.
    expect(keyed('184467440737.09551615', places(8))).toBe(
      '184467440737.09551615',
    );
    expect(pressKey('184467440737.0955161', '6', places(8))).toBeNull();
    expect(pressKey('184467440737.', '1', places(8))).toBeNull();
    expect(pressKey('18446744073', '8', places(8))).toBeNull();
    expect(unitsOf('184467440737.09551615', places(8))).toBe(MOST);
  });

  test('taking digits away ends in nothing, not in a zero', () => {
    expect(pressKey('12.', 'back', usdt)).toBe('12');
    expect(pressKey('0.', 'back', usdt)).toBe('');
    expect(pressKey('0.0', 'back', usdt)).toBe('0.');
    expect(pressKey('4', 'back', usdt)).toBe('');
    expect(pressKey('', 'back', usdt)).toBe('');
    expect(keyed('0.5<<<', usdt)).toBe('');
  });

  test('a zero is kept once it says something', () => {
    expect(pressKey('', '0', usdt)).toBe('');
    expect(pressKey('0.', '0', usdt)).toBe('0.0');
    expect(pressKey('0', '4', usdt)).toBe('4');
    expect(isBlank('0.')).toBe(false);
  });

  test('nothing is handed over while it is nothing, or not an amount', () => {
    for (const text of ['', '0', '0.', '0.00', '.', 'x', '-1', '1.234']) {
      expect(unitsOf(text, usdt)).toBeNull();
    }
    expect(unitsOf('1,234.5', usdt)).toBe('123450');
  });

  test('what does not read is no amount on screen either', () => {
    expect(keyedText('1,234.5', usdt)).toBe('1234.5');
    expect(keyedText('12.345', usdt)).toBe('');
    expect(keyedText('1700.5', points)).toBe('');
    // Commas in the wrong places are not an amount with fewer of them.
    expect(keyedText('1,2', usdt)).toBe('');
    expect(unitsOf('1,2', usdt)).toBeNull();
    expect(keyedText(' 12.5 ', usdt)).toBe('12.5');
    // One that begins with its point is shown with the zero before it.
    expect(grouped('.5', usdt)).toBe('0.5');
    expect(amountCells('.5', usdt).map(cell => cell.key)).toEqual([
      'd0',
      'point',
      'f0',
    ]);
    expect(grouped('12.345', usdt)).toBe('');
    expect(amountCells('12.345', usdt)).toEqual([]);
    // Sats keep the digits of whatever they are given.
    expect(keyedText('12,345 sats')).toBe('12345');
  });

  test('a cell for each digit and one for the point, each kept as more follow', () => {
    expect(amountCells('1234.05', usdt)).toEqual([
      { key: 'd0', text: '1,' },
      { key: 'd1', text: '2' },
      { key: 'd2', text: '3' },
      { key: 'd3', text: '4' },
      { key: 'point', text: '.' },
      { key: 'f0', text: '0' },
      { key: 'f1', text: '5' },
    ]);
    expect(amountCells('0.', usdt)).toEqual([
      { key: 'd0', text: '0' },
      { key: 'point', text: '.' },
    ]);
    expect(amountCells('', usdt)).toEqual([]);
    expect(amountCells('0', usdt)).toEqual([]);
  });

  test('whatever is keyed, what is shown is what is handed over', () => {
    const names = [...'0123456789', 'point', 'back'] as KeyName[];
    let seed = 7;
    const next = (count: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % count;
    };
    for (const asset of [usdt, points, places(8), places(12), places(1)]) {
      let text = '';
      for (let press = 0; press < 600; press += 1) {
        // Deletes are rare, so that amounts grow to the ends of both rules.
        const key = names[next(press % 40 < 34 ? 11 : 12)];
        text = pressKey(text, key, asset) ?? text;
        const shown = grouped(text, asset);
        const cells = amountCells(text, asset);
        if (cells.length)
          expect(cells.map(cell => cell.text).join('')).toBe(shown);
        const units = shown ? parseUnits(shown, asset.decimals) : '0';
        expect(unitsOf(text, asset) ?? '0').toBe(units);
      }
    }
  });
});
