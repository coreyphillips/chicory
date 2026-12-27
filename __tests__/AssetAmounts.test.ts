import { DEMO_ASSETS } from '@beignet/wallet-core';
import type { AssetUnit } from '@beignet/wallet-core';
import {
  beyond,
  isAsset,
  isKnown,
  isLess,
  isPositive,
  sameAmount,
  unitLabel,
  unitName,
  unitsText,
  weigh,
} from '../src/amount';
import type { Amount, AssetAmount } from '../src/amount';
import { copy } from '../src/design/copy';
import { figureOf } from '../src/scenes/activity/visual';
import {
  MASK,
  affixesOf,
  amountIn,
  amountText,
  nextFace,
  unitAffixes,
} from '../src/theme';
import type { Unit } from '../src/theme';
import { assetUnitOf } from '../test-support/fixtures';

/**
 * An amount in an asset's units: how it is written, named, hidden and read
 * out. Its units are an exact string that can be longer than a JavaScript
 * number holds, and its ticker is text that a stranger chose.
 */

const MOST = '18446744073709551615';
const usdt = assetUnitOf();
const whole = assetUnitOf({ decimals: null });

const of = (
  units: string | null,
  unit: AssetUnit | 'unknown' = usdt,
): AssetAmount => ({ unit, units });

/** The three faces the balance rolls through in bitcoin. */
const FACES: [Unit, boolean][] = [
  ['sats', true],
  ['btc', false],
  ['sats', false],
];

/** Every way an amount can fail to say how much it is. */
const NOT_KNOWN: [string, AssetAmount][] = [
  ['units that were not read', of(null)],
  ['an asset nobody has named', of(null, 'unknown')],
  ['units of an asset nobody has named', of('1250', 'unknown')],
  ['no digits', of('')],
  ['a point', of('12.50')],
  ['a sign', of('-1250')],
  ['a zero in front', of('01250')],
  ['more than an asset can have', of('18446744073709551616')],
  [
    'more decimals than an asset can have',
    of('1250', { ...usdt, decimals: 13 }),
  ],
  ['half a decimal', of('1250', { ...usdt, decimals: 1.5 })],
];

describe('the figures', () => {
  test.each<[string, number | null, string]>([
    ['1250', 2, '12.50'],
    ['0', 2, '0.00'],
    ['5', 2, '0.05'],
    ['174580', 2, '1,745.80'],
    ['1708', 0, '1,708'],
    // No decimals are known, so the units are whole ones.
    ['1708', null, '1,708'],
    ['1', 12, '0.000000000001'],
    // One more than a JavaScript number holds exactly.
    ['9007199254740993', 0, '9,007,199,254,740,993'],
    [MOST, 0, '18,446,744,073,709,551,615'],
    [MOST, 8, '184,467,440,737.09551615'],
    [MOST, 12, '18,446,744.073709551615'],
  ])('%s units with %p decimals are %s', (units, decimals, text) => {
    expect(unitsText(of(units, { ...usdt, decimals }))).toBe(text);
  });

  test.each(NOT_KNOWN)('%s: nothing is known, which is not 0', (_, amount) => {
    expect(unitsText(amount)).toBeNull();
    expect(isPositive(amount)).toBe(false);
  });

  test('an amount is told apart by its type, and is there when it is not 0', () => {
    const amounts: [Amount, boolean, boolean][] = [
      [0, false, false],
      [4_200, false, true],
      [of('0'), true, false],
      [of('1250'), true, true],
      [of(MOST), true, true],
    ];
    for (const [amount, asset, there] of amounts) {
      expect(isAsset(amount)).toBe(asset);
      expect(isPositive(amount)).toBe(there);
    }
  });
});

describe('the one face of an asset', () => {
  test.each(FACES)('in %s with the sign %p it is the same', (unit, symbol) => {
    expect(amountIn(of('1250'), unit, symbol)).toEqual({
      prefix: '',
      value: '12.50',
      suffix: 'USDT',
    });
    expect(amountText(of('1250'), unit, symbol)).toBe('12.50 USDT');
    expect(figureOf(of('1250'), unit, symbol)).toEqual({
      prefix: '',
      value: '12.5',
      dim: '0',
      suffix: 'USDT',
    });
  });

  test('a tap on its balance rolls nowhere, and keeps the face of bitcoin', () => {
    for (const [unit, symbol] of FACES) {
      expect(nextFace(unit, symbol, of('1250'))).toEqual({ unit, symbol });
      expect(nextFace(unit, symbol, of(null, 'unknown'))).toEqual({
        unit,
        symbol,
      });
      expect(nextFace(unit, symbol, 1_250)).toEqual(nextFace(unit, symbol));
      expect(nextFace(unit, symbol)).not.toEqual({ unit, symbol });
    }
  });

  test.each<[string, number | null, string, string]>([
    ['1250', 2, '12.5', '0'],
    ['1200', 2, '12.', '00'],
    ['0', 2, '0.', '00'],
    ['1255', 2, '12.55', ''],
    ['100000000', 8, '1.', '00000000'],
    [MOST, 8, '184,467,440,737.09551615', ''],
    // Whole units have no point, and no zero of theirs is dimmed.
    ['1700', 0, '1,700', ''],
    ['1700', null, '1,700', ''],
  ])(
    '%s units with %p decimals are drawn as %s and %s in dust',
    (units, decimals, value, dim) => {
      const figure = figureOf(of(units, { ...usdt, decimals }), 'btc');
      expect(figure).toMatchObject({ value, dim });
      expect(`${figure.value}${figure.dim}`).toBe(
        unitsText(of(units, { ...usdt, decimals })),
      );
    },
  );

  test.each(NOT_KNOWN)(
    '%s: a dash, beside its name if it has one',
    (_, amount) => {
      const suffix = amount.unit === 'unknown' ? '' : 'USDT';
      expect(amountIn(amount, 'sats')).toEqual({
        prefix: '',
        value: '-',
        suffix,
      });
      expect(figureOf(amount, 'btc')).toMatchObject({ value: '-', dim: '' });
      expect(amountText(amount, 'sats')).toBe(suffix ? '- USDT' : '-');
    },
  );
});

describe('the name of an asset', () => {
  const named = (ticker: string | null) => assetUnitOf({ ticker });
  /** What stands in for a ticker: the sign or the word says it is no figure. */
  const drawn = `#${usdt.shortId}`;
  const said = `asset ${usdt.shortId}`;

  test.each([
    'USDT',
    'usdt',
    'POINTS',
    'US D',
    'USD.b',
    'USD\u{20AE}',
    'LONGNAME',
    // It holds one of bitcoin's words, and is another word.
    'SATURN',
    'SATSUMA',
    'BTCB',
    'USD1',
    'BNB',
  ])('%s is drawn as it is', ticker => {
    expect(unitLabel(named(ticker))).toBe(ticker);
    expect(unitName(named(ticker))).toBe(ticker);
  });

  test.each([
    ['an accent', 'CAF\u{C9}', 'CAFE'],
    // As a failed payment's amount is.
    ['a line through each letter', 'U\u{336}S\u{336}D\u{336}T\u{336}', 'USDT'],
    ['marks piled on a letter', 'AB' + '\u{30D}'.repeat(14), 'AB'],
    ['letters of another face', '\u{1D401}\u{1D401}', 'BB'],
  ])('with %s it is drawn in its plain letters', (_, ticker, letters) => {
    expect(unitLabel(named(ticker))).toBe(letters);
    expect(unitName(named(ticker))).toBe(letters);
  });

  test.each([
    'x 1000',
    'X 000',
    'x1000',
    'E6',
    'E+6',
    'e-6',
    'K',
    'K$',
    'A,000',
    'USD 100',
    'USD x1000',
    'million',
    'Thousands',
    'MILLIONAIRE',
    'Billion',
    'trillion',
    'hundred',
    'percent',
    'bn',
    'BLN',
    'mln',
    'mn',
    'MM',
    'BTCS',
    'mBTC',
    'uBTC',
    'bit',
    'bits',
    'ksat',
    'ksats',
  ])('%s would read as more of the figures, or as less bitcoin', ticker => {
    expect(unitLabel(named(ticker))).toBe(drawn);
    expect(unitName(named(ticker))).toBe(said);
  });

  test('with a letter that only looks like one of ours it is not drawn', () => {
    // A Cyrillic es, and a Greek iota.
    for (const ticker of ['USD\u{421}', 'PO\u{399}NTS']) {
      expect(unitLabel(named(ticker))).toBe(drawn);
      expect(unitName(named(ticker))).toBe(said);
    }
  });

  test('a long one is cut, and read out whole', () => {
    expect(unitLabel(named('LONGNAMES'))).toBe('LONGNAM…');
    expect(unitLabel(named('ABCDEFGHIJKLMNOP'))).toBe('ABCDEFG…');
    // Not after a space.
    expect(unitLabel(named('ABCDEF GHI'))).toBe('ABCDEF…');
    expect(unitName(named('ABCDEFGHIJKLMNOP'))).toBe('ABCDEFGHIJKLMNOP');
  });

  test('where there is less room it is cut to that', () => {
    expect(unitLabel(named('POINTS'), 6)).toBe('POINTS');
    expect(unitLabel(named('POINTS'), 5)).toBe('POIN…');
    // One letter could pass for a large number, as K and M do.
    expect(unitLabel(named('POINTS'), 3)).toBe('PO…');
    expect(unitLabel(named('POINTS'), 2)).toBe('');
    // One letter's room says nothing about an asset.
    expect(unitLabel(named('POINTS'), 1)).toBe('');
    expect(unitLabel(named('POINTS'), 0)).toBe('');
    // More room is no reason to draw more.
    expect(unitLabel(named('ABCDEFGHIJKLMNOP'), 12)).toBe('ABCDEFG…');
  });

  test('an asset without a ticker shows its short ID', () => {
    for (const none of [null, '', ' ']) {
      expect(unitLabel(named(none))).toBe(drawn);
      expect(unitName(named(none))).toBe(said);
    }
    expect(unitLabel(named(null), 14)).toBe(drawn);
    // Cut, it is the start of the ID and no longer two of its ends.
    expect(unitLabel(named(null), 13)).toBe(`#${usdt.assetId.slice(0, 6)}…`);
    expect(unitLabel(named(null), 5)).toBe(`#${usdt.assetId.slice(0, 3)}…`);
    expect(unitLabel(named(null), 3)).toBe(`#${usdt.assetId.slice(0, 1)}…`);
    // The sign alone would name nothing.
    expect(unitLabel(named(null), 2)).toBe('');
    expect(unitLabel(named(null), 1)).toBe('');
  });

  test.each([
    ['sats'],
    ['SATS'],
    ['BTC'],
    ['XBT'],
    ['sat'],
    ['msat'],
    ['msats'],
    ['Satoshi'],
    ['satoshis'],
    ['Bitcoin'],
    ['bitcoins'],
    ['S.A.T.S'],
    ['my sats'],
    ['sats 2'],
    ['BTC Dollar'],
    ['BTC-P'],
    ['X\u{20BF}'],
    // Letters that only look like those of the word.
    ['s\u{430}ts'],
    ['\u{0405}ATS'],
    ['\u{FF53}\u{FF41}\u{FF54}\u{FF53}'],
    ['sa\u{301}ts'],
    // Written from right to left it would trade places with the figures.
    ['U\u{5D0}\u{5D1}'],
  ])('%s would read as bitcoin, or be read as another', ticker => {
    expect(unitLabel(named(ticker))).toBe(drawn);
    expect(unitName(named(ticker))).toBe(said);
  });

  test('a word that is one of bitcoin only once it is cut is not drawn either', () => {
    expect(unitLabel(named('SATSUMA'))).toBe('SATSUMA');
    expect(unitLabel(named('SATSUMA'), 5)).toBe(`${drawn.slice(0, 4)}…`);
    expect(unitLabel(named('SATSUMA'), 4)).toBe(`${drawn.slice(0, 3)}…`);
  });

  test('nor is one that goes on with the figures once it is cut', () => {
    // `BN…`, `MM…` and `K…` would.
    for (const [ticker, room] of [
      ['BNBX', 3],
      ['MMTK', 3],
    ] as const) {
      expect(unitLabel(named(ticker))).toBe(ticker);
      expect(unitLabel(named(ticker), room)).toBe(`${drawn.slice(0, 2)}…`);
    }
    expect(unitLabel(named('KUSD'), 3)).toBe('KU…');
    expect(unitLabel(named('KUSD'), 2)).toBe('');
  });

  test('the demo assets show what they are called', () => {
    expect(DEMO_ASSETS.map(unit => unitLabel(unit))).toEqual([
      'DEMO',
      'POINTS',
    ]);
  });

  test('one that nobody has named yet has no label', () => {
    expect(unitLabel('unknown')).toBe('');
    expect(unitName('unknown')).toBe('');
  });
});

describe('hidden', () => {
  const amounts: AssetAmount[] = [
    of('5'),
    of('1250'),
    of(MOST),
    of('1708', whole),
    of('1250', assetUnitOf({ ticker: null })),
    of(null),
    of(null, 'unknown'),
  ];

  test.each(FACES)(
    'in %s with the sign %p every amount of an asset is the same six dots',
    (unit, symbol) => {
      for (const amount of amounts) {
        expect(affixesOf(amount, unit, symbol, true)).toEqual({
          prefix: '',
          suffix: '',
        });
        expect(figureOf(amount, unit, symbol, true)).toEqual({
          prefix: '',
          value: MASK,
          dim: '',
          suffix: '',
        });
      }
    },
  );

  test('bitcoin keeps its unit beside the dots, as it did', () => {
    for (const [unit, symbol] of FACES) {
      const beside = unitAffixes(unit, symbol);
      expect(affixesOf(4_200, unit, symbol, true)).toEqual(beside);
      expect(affixesOf(4_200, unit, symbol)).toEqual(beside);
      expect(figureOf(4_200, unit, symbol, true)).toEqual({
        ...beside,
        value: MASK,
        dim: '',
      });
    }
  });
});

describe('read out', () => {
  const held = of('1250');
  const long = of('1250', assetUnitOf({ ticker: 'ABCDEFGHIJKLMNOP' }));

  test('the amount and the ticker, which is whole', () => {
    expect(copy.amount.spoken(held)).toBe('12.50 USDT');
    expect(copy.amount.spoken(long)).toBe('12.50 ABCDEFGHIJKLMNOP');
    expect(copy.amount.spoken(of(MOST, whole))).toBe(
      '18,446,744,073,709,551,615 USDT',
    );
    expect(copy.amount.spoken(of('1250', assetUnitOf({ ticker: null })))).toBe(
      `12.50 asset ${usdt.shortId}`,
    );
    expect(copy.amount.spoken(4_200)).toBe('4,200 sats');
  });

  test('one that is not known says so, and never says 0', () => {
    expect(copy.amount.spoken(of(null))).toBe('an unknown amount of USDT');
    expect(copy.amount.spoken(of(null, 'unknown'))).toBe(
      'an unknown amount of an asset',
    );
  });

  test('in every line that says an amount', () => {
    const { home, activity, detail, receive } = copy;
    for (const [unit] of FACES) {
      expect(home.totalBalance(held, unit)).toBe('Total balance 12.50 USDT');
    }
    expect(activity.row('Coffee', held, 'Completed')).toBe(
      'Coffee, 12.50 USDT, Completed',
    );
    expect(detail.amount(held)).toBe('Amount, 12.50 USDT');
    expect(detail.fee(held)).toBe('Fee, 12.50 USDT');
    expect(detail.estimatedFee(held)).toBe('Estimated fee, 12.50 USDT');
    expect(receive.requested(held)).toBe('Requested, 12.50 USDT');
    expect(receive.fee(held)).toBe('Receive fee, 12.50 USDT');
    expect(receive.net(held)).toBe('You receive, 12.50 USDT');
  });

  test('the balance and what of it is on its way', () => {
    const { split } = copy.home;
    expect(split(held, of('0'))).toBe('12.50 USDT ready to send');
    expect(split(held, of('300'), of('7'))).toBe(
      '12.50 USDT ready to send, 3.00 USDT arriving, 0.07 USDT out of reach',
    );
    // Not known is not nothing, but there is no amount of it to say.
    expect(split(of(null), of(null))).toBe(
      'an unknown amount of USDT ready to send',
    );
    expect(split(4_200, 0)).toBe('4,200 sats ready to send');
    expect(split(4_200, 300, 7)).toBe(
      '4,200 sats ready to send, 300 sats arriving, 7 sats out of reach',
    );
  });

  test('the balance names its asset whole, and says when it is not known', () => {
    expect(copy.home.totalBalance(long, 'sats')).toBe(
      'Total balance 12.50 ABCDEFGHIJKLMNOP',
    );
    expect(copy.home.totalBalance(of(null), 'sats')).toBe(
      'Total balance an unknown amount of USDT',
    );
  });

  test('the entry says what is keyed', () => {
    expect(copy.amount.fieldIn(assetUnitOf({ ticker: 'sats' }))).toBe(
      `Amount in asset ${usdt.shortId}`,
    );
    expect(copy.amount.fieldIn(usdt)).toBe('Amount in USDT');
    expect(copy.amount.fieldIn(null)).toBe(copy.amount.field);
    expect(copy.amount.field).toBe('Amount in sats');
  });
});

/** One less than the most, which is the same number as it to JavaScript. */
const ALMOST = '18446744073709551614';

describe('counted against each other', () => {
  const points = assetUnitOf({ assetId: 'ab'.repeat(32) });
  const nobody = of(null, 'unknown');

  test('an amount is known unless nobody says how much it is', () => {
    expect(Number(MOST)).toBe(Number(ALMOST));
    for (const amount of [0, 4_200, of('0'), of(MOST), of('1', whole)]) {
      expect(isKnown(amount)).toBe(true);
    }
    // A string that is no whole number of units says nothing either.
    for (const amount of [NaN, of(null), nobody, of('1.5'), of('-1')]) {
      expect(isKnown(amount)).toBe(false);
    }
  });

  test('two reads are the same when they say as much of the same thing', () => {
    expect(sameAmount(of(MOST), { ...of(MOST), unit: assetUnitOf() })).toBe(
      true,
    );
    expect(sameAmount(of(MOST), of(ALMOST))).toBe(false);
    expect(sameAmount(of('1'), of('1', points))).toBe(false);
    expect(sameAmount(of(null), of('0'))).toBe(false);
    expect(sameAmount(of(null), of(null))).toBe(true);
    expect(sameAmount(nobody, of(null))).toBe(false);
    expect(sameAmount(0, of('0'))).toBe(false);
    // Bitcoin's as `===` has it, and sats that are not known, which it has not.
    expect(sameAmount(4_200, 4_200)).toBe(true);
    expect(sameAmount(0, -0)).toBe(true);
    expect(sameAmount(4_200, 4_201)).toBe(false);
    expect(sameAmount(NaN, NaN)).toBe(true);
    expect(sameAmount(NaN, 0)).toBe(false);
  });

  test('less is less by one unit, and of the same asset', () => {
    expect(isLess(of(ALMOST), of(MOST))).toBe(true);
    expect(isLess(of(MOST), of(ALMOST))).toBe(false);
    expect(isLess(of(MOST), of(MOST))).toBe(false);
    // Not as text, where 9 is more than 10.
    expect(isLess(of('9'), of('10'))).toBe(true);
    expect(isLess(of('1'), of('2', points))).toBe(false);
    expect(isLess(of(null), of('2'))).toBe(false);
    expect(isLess(of('2'), of(null))).toBe(false);
    expect([isLess(1, 2), isLess(2, 1), isLess(NaN, 1)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  test('what is left of an amount is exact, and never less than nothing', () => {
    expect(beyond(of(MOST), [of(ALMOST), of('0')])).toEqual(of('1'));
    expect(beyond(of('174580'), [of('150000'), of('24580')])).toEqual(of('0'));
    expect(beyond(of('5'), [of('9'), of('0')])).toEqual(of('0'));
    // A part that is not known leaves nobody knowing the rest.
    expect(beyond(of('5'), [of(null), of('0')])).toEqual(of(null));
    expect(beyond(of(null), [of('1')])).toEqual(of(null));
    // Bitcoin's own 0 is as much of nothing.
    expect(beyond(of('5'), [of('2'), 0])).toEqual(of('3'));
    expect(beyond(of('5'), [of('2'), 1])).toEqual(of(null));
  });

  test('a split weighs its parts, and the least of them still counts', () => {
    expect(weigh([of('1'), of('1')])).toEqual([500_000, 500_000]);
    expect(weigh([of('3'), of('0'), of('1')])).toEqual([750_000, 0, 250_000]);
    expect(weigh([of(ALMOST), of('1')])).toEqual([999_999, 1]);
    expect(weigh([of('0'), of('0')])).toEqual([0, 0]);
    expect(weigh([of('5'), of(null)])).toEqual([0, 0]);
    expect(weigh([of('5'), nobody])).toEqual([0, 0]);
  });

  test('sats that are not known are said to be', () => {
    expect(copy.amount.spoken(NaN)).toBe('an unknown amount of sats');
    expect(copy.amount.spoken(0)).toBe('0 sats');
  });
});
