import type { WalletSnapshot } from '@beignet/wallet-core';
import { isKnown } from '../src/amount';
import type { AssetAmount } from '../src/amount';
import { canStillBePaid, closedBy, holdingOf, isStopped } from '../src/holding';
import {
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  hex,
  snapshotOf,
} from '../test-support/fixtures';

/**
 * What a wallet holds and whether it can pay, read in one place: a wallet of an
 * asset never shows the bitcoin that lies under its units, what is not known is
 * never 0, and Send and Receive are closed while they cannot work.
 */
const usdt = assetUnitOf();
const units = (value: string | null, unit: WalletSnapshot['unit'] = usdt) => ({
  unit,
  units: value,
});

describe('what a wallet holds', () => {
  test('bitcoin, as the snapshot has it', () => {
    const { balance } = snapshotOf();
    const holding = {
      total: balance.totalSats,
      available: balance.availableSats,
      pending: balance.pendingSats,
    };
    expect(holdingOf(snapshotOf())).toEqual(holding);
    // The module that keeps assets not answering takes nothing from a wallet
    // whose channel holds bitcoin.
    expect(
      holdingOf({ ...snapshotOf(), unit: null, assetBalance: null }),
    ).toEqual(holding);
  });

  test('the units of an asset, with none of them on their way', () => {
    expect(
      holdingOf(
        snapshotOf({ assets: { unit: usdt, assetBalance: assetBalanceOf() } }),
      ),
    ).toEqual({
      total: units('174580'),
      available: units('170000'),
      pending: units('0'),
    });
  });

  test('what is not known is neither 0 nor the bitcoin under it', () => {
    const unread = holdingOf(
      snapshotOf({ assets: { unit: usdt, assetBalance: null } }),
    );
    const partly = holdingOf(
      snapshotOf({
        assets: {
          unit: usdt,
          assetBalance: assetBalanceOf({ availableUnits: null }),
        },
      }),
    );
    const nameless = holdingOf(
      snapshotOf({ assets: { unit: 'unknown', assetBalance: null } }),
    );
    for (const amount of [
      ...Object.values(unread),
      partly.available,
      ...Object.values(nameless),
    ]) {
      expect(isKnown(amount)).toBe(false);
      expect(amount).toMatchObject({ units: null });
    }
    expect(partly.total).toEqual(units('174580'));
    expect(nameless.total).toEqual(units(null, 'unknown'));
  });
});

describe('whether it can pay and be paid', () => {
  const words = (assets: Parameters<typeof snapshotOf>[0]) =>
    closedBy(snapshotOf(assets));

  test('a wallet in bitcoin can', () => {
    expect(words({})).toBeNull();
    expect(words({ assets: { unit: null, conversion: null } })).toBeNull();
    expect(words({ wallet: { assets: true } })).toBeNull();
  });

  test('one that holds an asset cannot yet, and names it', () => {
    const says = (unit: WalletSnapshot['unit']) => words({ assets: { unit } });
    expect(says(usdt)).toBe(
      'This version of Chicory cannot send or receive USDT yet.',
    );
    expect(says(assetUnitOf({ ticker: null }))).toBe(
      `This version of Chicory cannot send or receive asset ${usdt.shortId} yet.`,
    );
    expect(says('unknown')).toBe(
      'This version of Chicory cannot send or receive this asset yet.',
    );
  });

  test('one that switches cannot, whichever unit it still holds', () => {
    const conversion = conversionOf('confirming');
    expect(words({ assets: { conversion } })).toBe(conversion.message);
    expect(words({ assets: { unit: usdt, conversion } })).toBe(
      conversion.message,
    );
    // A row of a switch that nobody follows any more does not close a wallet.
    const activity = [
      { ...snapshotOf().activity[0], status: 'uncertain' as const, conversion },
    ];
    expect(words({ activity })).toBeNull();
  });
});

test('an old request can be paid only in what the wallet holds, while it can be paid at all', () => {
  const euro = assetUnitOf({ assetId: hex(702), ticker: 'EURT' });
  const row = (unit?: AssetAmount['unit']) =>
    unit ? { asset: { unit, units: '1250' } } : {};
  const holds = (
    assets: NonNullable<Parameters<typeof snapshotOf>[0]>['assets'],
  ) => snapshotOf({ assets });
  expect(canStillBePaid(row(), snapshotOf())).toBe(true);
  expect(canStillBePaid(row(), holds({ unit: null }))).toBe(true);
  for (const unit of [usdt, euro, 'unknown'] as const) {
    expect(canStillBePaid(row(unit), snapshotOf())).toBe(false);
    // Nothing can be received by a wallet in an asset yet.
    expect(canStillBePaid(row(unit), holds({ unit: usdt }))).toBe(false);
  }
  expect(canStillBePaid(row(), holds({ unit: usdt }))).toBe(false);
  expect(
    canStillBePaid(row(), holds({ conversion: conversionOf('confirming') })),
  ).toBe(false);
});

test('a switch that does not go on by itself is told from one that does', () => {
  expect(
    (['starting', 'agreeing', 'confirming', 'cancelling'] as const).filter(
      phase => isStopped(conversionOf(phase)),
    ),
  ).toEqual([]);
  expect(isStopped(conversionOf('stuck'))).toBe(true);
  expect(isStopped(conversionOf('uncertain'))).toBe(true);
  expect(isStopped(conversionOf('confirming', { held: true }))).toBe(true);
  expect(isStopped(null)).toBe(false);
  expect(isStopped(undefined)).toBe(false);
});
