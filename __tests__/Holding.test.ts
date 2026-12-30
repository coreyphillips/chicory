import { assetMessage } from '@beignet/wallet-core';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { isKnown } from '../src/amount';
import type { AssetAmount } from '../src/amount';
import {
  canStillBePaid,
  closedBy,
  holdingOf,
  isShut,
  isStopped,
} from '../src/holding';
import {
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  hex,
  inAssetOf,
  shutFor,
  snapshotOf,
} from '../test-support/fixtures';

/**
 * What a wallet holds and whether it can pay, read in one place: a wallet of an
 * asset never shows the bitcoin that lies under its units, what is not known is
 * never 0, and Send and Receive are each closed while they cannot work.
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
  /** Why the wallet cannot send, and why it cannot receive. */
  const why = (snapshot: WalletSnapshot) => [
    closedBy(snapshot, 'send'),
    closedBy(snapshot, 'receive'),
  ];

  test('a wallet in bitcoin can', () => {
    for (const over of [
      {},
      { assets: { unit: null, conversion: null } },
      { wallet: { assets: true as const } },
    ]) {
      expect(why(snapshotOf(over))).toEqual([null, null]);
      expect(isShut(snapshotOf(over))).toBe(false);
    }
  });

  test('one that holds an asset receives, and cannot send yet, which names it', () => {
    const says = (unit: WalletSnapshot['unit'], masked?: boolean) =>
      closedBy(inAssetOf({ assets: { unit } }), 'send', masked);
    expect(says(usdt)).toBe('This version of Chicory cannot send USDT yet.');
    expect(says(assetUnitOf({ ticker: null }))).toBe(
      `This version of Chicory cannot send asset ${usdt.shortId} yet.`,
    );
    expect(says(usdt, true)).toBe(
      'This version of Chicory cannot send this asset yet.',
    );
    expect(closedBy(inAssetOf(), 'receive')).toBeNull();
    expect(isShut(inAssetOf())).toBe(false);
  });

  test('it cannot receive for what the wallet says stops it, whatever its balance says', () => {
    for (const reason of [
      'PEER_UNREACHABLE',
      'PEER_CHANNEL_BITCOIN_SHORT',
      'NO_CHANNEL',
      'CHANNEL_HELD',
    ]) {
      const shut = shutFor(reason);
      expect(closedBy(shut, 'receive')).toBe(assetMessage(reason));
      expect(closedBy(shut, 'send')).toMatch(/cannot send USDT yet/);
      // It may pass, so what is open for it stays.
      expect(isShut(shut)).toBe(false);
    }
    // Nobody named an amount here, so none is too much.
    expect(closedBy(shutFor('INSUFFICIENT_INBOUND'), 'receive')).toBe(
      'This wallet cannot receive any more right now.',
    );
    const poor = assetBalanceOf({ receivableUnits: '0', availableUnits: '0' });
    expect(
      closedBy(inAssetOf({ assets: { assetBalance: poor } }), 'receive'),
    ).toBeNull();
    // The last view of a wallet does not say, and its first read will.
    expect(
      closedBy(
        inAssetOf({
          assets: { assetSend: undefined, assetReceive: undefined },
        }),
        'receive',
      ),
    ).toBeNull();
  });

  test('one of an asset nobody names can do neither, and says why', () => {
    const timeout = assetMessage('ASSETS_TIMEOUT');
    const nameless = { unit: 'unknown' as const, assetBalance: null };
    expect(why(inAssetOf({ assets: nameless }))).toEqual([timeout, timeout]);
    expect(isShut(inAssetOf({ assets: nameless }))).toBe(true);
    const unread = assetMessage('INVALID_RESPONSE');
    expect(
      why(inAssetOf({ assets: { ...nameless, assetReceive: undefined } })),
    ).toEqual([unread, unread]);
  });

  test('one that switches can do neither, whichever unit it still holds', () => {
    const conversion = conversionOf('confirming');
    for (const snapshot of [
      snapshotOf({ assets: { conversion } }),
      inAssetOf({ assets: { conversion } }),
      shutFor('SWITCH_IN_PROGRESS', { assets: { conversion } }),
    ]) {
      expect(why(snapshot)).toEqual([conversion.message, conversion.message]);
      expect(isShut(snapshot)).toBe(true);
    }
    // A row of a switch that nobody follows any more does not close a wallet.
    const activity = [
      { ...snapshotOf().activity[0], status: 'uncertain' as const, conversion },
    ];
    expect(why(snapshotOf({ activity }))).toEqual([null, null]);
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
    expect(canStillBePaid(row(unit), holds({ unit: usdt }))).toBe(
      unit === usdt,
    );
    expect(canStillBePaid(row(unit), holds({ unit: 'unknown' }))).toBe(false);
    expect(
      canStillBePaid(
        row(unit),
        holds({ unit: usdt, conversion: conversionOf('confirming') }),
      ),
    ).toBe(false);
  }
  // A primary that is away may be back before the request runs out.
  expect(canStillBePaid(row(usdt), shutFor('PEER_UNREACHABLE'))).toBe(true);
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
