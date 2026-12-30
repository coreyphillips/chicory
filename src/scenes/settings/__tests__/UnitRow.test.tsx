import React from 'react';
import type { PropsWithChildren } from 'react';
import { AccessibilityInfo } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Clipboard from '@react-native-clipboard/clipboard';
import { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { assetMessage } from '@beignet/wallet-core';
import type { FundingHold, WalletSnapshot } from '@beignet/wallet-core';
import { copy } from '../../../design/copy';
import { haptics } from '../../../design/haptics';
import * as Backup from '../../../services/fullBackup';
import type { WalletAdapter } from '../../../services/wallet';
import type { CanvasSession, CanvasView } from '../../../stage/Canvas';
import { PrimaryFor } from '../../../stage/panes/Primary';
import type { Primaries } from '../../../stage/panes/Primary';
import { StageProvider, useStageStore } from '../../../stage/StageContext';
import {
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  hex,
  inAssetOf,
  primaryOf,
  shutFor,
  snapshotOf,
} from '../../../../test-support/fixtures';
import { mount } from '../../../../test-support/guard';
import {
  allText,
  find,
  meaning,
  press,
  visibleText,
} from '../../../../test-support/query';
import { ControllerPreferences } from '../ControllerPreferences';
import { SettingsLayer } from '../SettingsLayer';

/**
 * The row of Settings that says what a wallet holds, on both of its pages: it is
 * there only when there is something to say of an asset, says which one it is, how
 * a switch stands and why nothing can be sent or received, and hides its amounts
 * with the balance. What an asset wallet has no use for is not offered.
 */

const words = copy.settings.holds;
const usdt = assetUnitOf();
const bare = assetUnitOf({ name: null, ticker: null });
const GROUPED = usdt.assetId.match(/.{4}/g)!.join(' ');
const assetError = {
  code: 'ASSETS_TIMEOUT',
  message: assetMessage('ASSETS_TIMEOUT'),
};
const ALONG =
  "Each payment you send also uses up a little of this wallet's bitcoin.";
/** A wallet in that asset whose bitcoin still carries `count` payments. */
const carries = (count: number | null) => ({
  assets: { assetBalance: assetBalanceOf({ sendablePayments: count }) },
});
const holdsFor = (count: number | null) => inAssetOf(carries(count));

const client = () =>
  ({
    connection: { url: 'embedded:', token: '' },
    demo: false,
    getConfig: jest
      .fn()
      .mockResolvedValue({ engineVersion: '0.15.0', drainAvailable: true }),
    snapshot: jest.fn().mockResolvedValue(snapshotOf()),
    getRecoveryPhrase: jest.fn().mockResolvedValue('abandon ability able'),
    diagnostics: jest.fn().mockResolvedValue({ setup: 'ready' }),
    updatePrimary: jest.fn(),
    retrySetup: jest.fn(),
    addPrimary: jest.fn(),
    removePrimary: jest.fn(),
    reorderPrimaries: jest.fn(),
    setPrimaryThreshold: jest.fn(),
    prepareDrain: jest.fn(),
    getDrain: jest.fn(),
  } as unknown as WalletAdapter);

const session = {
  error: '',
  switchError: '',
  refreshing: false,
  connecting: false,
  refresh: jest.fn(),
  manualRefresh: jest.fn(),
  disconnect: jest.fn(),
  switchNetwork: jest.fn(),
  eraseDevice: jest.fn(),
} as unknown as CanvasSession;

const look = { hidden: false, unit: 'sats', symbol: false } as CanvasView;

function OnStage({ children }: PropsWithChildren) {
  return (
    <GestureHandlerRootView>
      <StageProvider value={useStageStore()}>{children}</StageProvider>
    </GestureHandlerRootView>
  );
}

type Asked = Pick<
  React.ComponentProps<typeof SettingsLayer>,
  'row' | 'refused'
>;

const settings = (
  snapshot: WalletSnapshot,
  {
    hidden = false,
    wallet = client(),
    ...asked
  }: { hidden?: boolean; wallet?: WalletAdapter } & Asked = {},
  primaries: Primaries = new Map(),
) =>
  mount(
    <OnStage>
      <PrimaryFor primaries={primaries} scene="settings">
        <SettingsLayer
          snapshot={snapshot}
          client={wallet}
          session={session}
          view={{ ...look, hidden }}
          stale={false}
          backup={null}
          arrived={0}
          {...asked}
        />
      </PrimaryFor>
    </OnStage>,
  );

const open = async (snapshot: WalletSnapshot, hidden = false) => {
  const tree = await settings(snapshot, { hidden });
  await press(tree, words.heading);
  return tree;
};

const leave = async (tree: ReactTestRenderer) =>
  act(async () => tree.unmount());

/** What a screen reader hears for the value of each line named `label`. */
const lineSaid = (tree: ReactTestRenderer, label: string): string[] =>
  tree.root
    .findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityLabel === label,
    )
    .map((node: ReactTestInstance) => node.props.accessibilityValue?.text);

const switching = (
  phase: Parameters<typeof conversionOf>[0],
  over: Parameters<typeof conversionOf>[1] = {},
) => snapshotOf({ assets: { conversion: conversionOf(phase, over) } });

describe('the row', () => {
  test.each<[string, Parameters<typeof snapshotOf>[0]]>([
    ['a bitcoin wallet', {}],
    [
      'one that may hold an asset one day',
      {
        wallet: { assets: true },
        assets: { unit: null, conversion: null, assetsOnChain: [] },
      },
    ],
    [
      'one whose asset side does not answer yet',
      {
        wallet: { assets: true },
        assets: { unit: null, assetBalance: null, assetError },
      },
    ],
  ])('is not there for %s', async (_name, over) => {
    const tree = await settings(snapshotOf(over));
    expect(find(tree, words.heading)).toBeUndefined();
    expect(find(tree, copy.settings.empty.link)).toBeDefined();
    expect(allText(tree)).toContain(copy.settings.phone.autoPay);
    await leave(tree);
  });

  test.each<[string, WalletSnapshot, string, string]>([
    ['its ticker', inAssetOf(), 'USDT', 'USDT'],
    [
      'the short ID of one with no name',
      inAssetOf({ assets: { unit: bare } }),
      `#${usdt.shortId}`,
      `asset ${usdt.shortId}`,
    ],
    [
      'that nobody names it yet',
      inAssetOf({ assets: { unit: 'unknown', assetBalance: null } }),
      'An unknown asset',
      'An unknown asset',
    ],
    [
      'that it is back in bitcoin, with units on chain',
      snapshotOf({ assets: { assetsOnChain: [{ unit: usdt, units: '5' }] } }),
      'Bitcoin',
      'Bitcoin',
    ],
    [
      'a switch',
      switching('confirming'),
      'Switching',
      conversionOf('confirming').message,
    ],
    [
      'a switch that stopped',
      switching('stuck'),
      'Switch needs attention',
      conversionOf('stuck').message,
    ],
  ])('says %s', async (_name, snapshot, drawn, said) => {
    const tree = await settings(snapshot);
    const row = find(tree, words.heading)!;
    expect(row.props.accessibilityValue).toEqual({ text: said });
    expect(visibleText(tree)).toContain(drawn);
    await leave(tree);
  });
});

describe('what it opens', () => {
  const drawn = async (snapshot: WalletSnapshot) => {
    const tree = await open(snapshot);
    const seen = visibleText(tree);
    await leave(tree);
    return seen;
  };
  const away = assetMessage('PEER_UNREACHABLE');
  const short = assetMessage('CHANNEL_BITCOIN_SHORT');
  const full = 'This wallet cannot receive any more right now.';

  test.each<[string, WalletSnapshot, string]>([
    ['one that stops both ways', shutFor('PEER_UNREACHABLE'), away],
    ['a switch', switching('confirming'), conversionOf('confirming').message],
    ['one of sending alone', shutFor('CHANNEL_BITCOIN_SHORT'), short],
    [
      'one of each way',
      shutFor('CHANNEL_BITCOIN_SHORT', {
        assets: {
          assetReceive: { maxUnits: '0', reason: 'INSUFFICIENT_INBOUND' },
        },
      }),
      `${short} ${full}`,
    ],
  ])('says each reason once: %s', async (_name, snapshot, why) => {
    const seen = await drawn(snapshot);
    expect(seen).toContain(why);
    expect(seen.join('\n').split(why)).toHaveLength(2);
  });

  test.each<[string, WalletSnapshot, string | null]>([
    ['many', holdsFor(40), `${ALONG} There is enough for about 40 more.`],
    [
      'very many',
      holdsFor(1234),
      `${ALONG} There is enough for about 1,234 more.`,
    ],
    ['one', holdsFor(1), `${ALONG} There is enough for one more.`],
    ['nobody knows how many', holdsFor(null), null],
    ['none', holdsFor(0), short],
    [
      'none, and it says so itself',
      shutFor('CHANNEL_BITCOIN_SHORT', carries(0)),
      short,
    ],
    [
      'none, and its primary is away',
      shutFor('PEER_UNREACHABLE', carries(0)),
      `${away} ${short}`,
    ],
    [
      'some, but it switches',
      inAssetOf({
        assets: {
          conversion: conversionOf('confirming'),
          ...carries(40).assets,
        },
      }),
      null,
    ],
  ])(
    'says how many payments its bitcoin still carries: %s',
    async (_name, snapshot, said) => {
      const seen = (await drawn(snapshot)).filter(
        text => text.includes(ALONG) || text.includes(short),
      );
      expect(seen).toEqual(said === null ? [] : [said]);
    },
  );

  test('keeps that number to itself while the balance is hidden', async () => {
    const tree = await open(holdsFor(40), true);
    expect(visibleText(tree)).toContain(ALONG);
    expect(allText(tree)).not.toMatch(/\b40\b/);
    await leave(tree);
  });

  test('says which asset it is', async () => {
    const tree = await open(inAssetOf());
    expect(visibleText(tree)).toEqual(
      expect.arrayContaining([
        'Test Dollar',
        words.ticker,
        GROUPED,
        words.nameProvesNothing,
      ]),
    );
    expect(meaning(tree)).not.toMatch(/cannot (send|receive)/);
    const copied = jest.spyOn(Clipboard, 'setString');
    await press(tree, words.copyId);
    expect(copied).toHaveBeenCalledWith(usdt.assetId);
    await leave(tree);
  });

  test('claims no name for an asset without one', async () => {
    const tree = await open(inAssetOf({ assets: { unit: bare } }));
    const seen = visibleText(tree);
    expect(seen).toContain(GROUPED);
    for (const word of [words.name, words.ticker, words.nameProvesNothing]) {
      expect(seen).not.toContain(word);
    }
    await leave(tree);
  });

  test('says why the units are not known, and names no ID nobody gave', async () => {
    const tree = await open(
      inAssetOf({
        assets: { unit: 'unknown', assetBalance: null, assetError },
      }),
    );
    const seen = visibleText(tree);
    expect(seen.filter(text => text === assetError.message)).toHaveLength(1);
    expect(seen).not.toContain(words.id);
    await leave(tree);
  });

  test('says how a switch stands, with both sides', async () => {
    const tree = await open(switching('confirming'));
    const seen = visibleText(tree);
    expect(seen).toContain(conversionOf('confirming').message);
    expect(seen).toContain('1 of 3');
    expect(lineSaid(tree, words.gives)).toEqual(['50,000 sats']);
    expect(lineSaid(tree, words.gets)).toEqual(['32.10 USDT']);
    await leave(tree);
  });

  test('counts no blocks, and names no side, that nobody has given', async () => {
    const tree = await open(
      switching('uncertain', { gives: null, gets: null }),
    );
    for (const word of [words.blocks, words.gives, words.gets]) {
      expect(visibleText(tree)).not.toContain(word);
    }
    await leave(tree);
  });

  test('names units that lie on chain, and which asset they are', async () => {
    const other = assetUnitOf({ assetId: hex(701), ticker: 'EURT' });
    const assetsOnChain = [
      { unit: usdt, units: '1500' },
      { unit: other, units: null },
    ];
    const tree = await open(snapshotOf({ assets: { assetsOnChain } }));
    expect(lineSaid(tree, words.onChain)).toEqual([
      '15.00 USDT',
      'an unknown amount of EURT',
    ]);
    expect(visibleText(tree).filter(text => text === words.id)).toHaveLength(2);
    await leave(tree);
    // The ID of the asset the wallet holds is there once.
    const holding = await open(inAssetOf({ assets: { assetsOnChain } }));
    expect(visibleText(holding).filter(text => text === words.id)).toHaveLength(
      2,
    );
    await leave(holding);
  });

  test('hides its amounts with the balance, also when they are said', async () => {
    const assetsOnChain = [{ unit: usdt, units: '1500' }];
    for (const snapshot of [
      switching('confirming'),
      snapshotOf({ assets: { assetsOnChain } }),
    ]) {
      const tree = await open(snapshot, true);
      expect(allText(tree)).not.toMatch(/50,000|32\.10|15\.00/);
      expect(allText(tree)).toContain(copy.amount.hidden);
      await leave(tree);
    }
  });
});

describe('what an asset wallet is not offered', () => {
  const { empty, primaries, primary, phone } = copy.settings;

  test('is anything that reads its sats, or pays with them', async () => {
    const tree = await settings(
      inAssetOf({ primaries: [primaryOf(1), primaryOf(2)] }),
    );
    expect(allText(tree)).not.toContain(phone.autoPay);
    await press(tree, primary.heading);
    expect(allText(tree)).not.toMatch(/\bsats\b|\u20BF/);
    await leave(tree);
    const mid = await settings(switching('confirming'));
    expect(allText(mid)).not.toContain(phone.autoPay);
    await leave(mid);
  });

  test.each<[string, WalletSnapshot, string]>([
    ['holds one', inAssetOf(), empty.switchFirst],
    ['switches', switching('confirming'), conversionOf('confirming').message],
  ])(
    'is to be emptied while it %s, and is led to what it holds',
    async (_name, snapshot, why) => {
      const wallet = client();
      const tree = await settings(snapshot, { wallet });
      await press(tree, empty.link);
      expect(visibleText(tree)).toContain(why);
      expect(find(tree, empty.review)).toBeUndefined();
      expect(allText(tree)).not.toMatch(/\bsats\b|\u20BF/);
      const moved = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
      moved.mockClear();
      await press(tree, empty.toHolds);
      await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
      expect(
        moved.mock.calls.map(
          ([node]) =>
            (node as unknown as ReactTestInstance).props.accessibilityLabel,
        ),
      ).toEqual([words.heading]);
      expect(find(tree, words.heading)!.props.accessibilityState).toMatchObject(
        { expanded: true },
      );
      expect(visibleText(tree)).not.toContain(empty.toHolds);
      expect(wallet.prepareDrain).not.toHaveBeenCalled();
      await leave(tree);
    },
  );

  // Its channel lies with one primary, and with nobody a copy of it.
  test('is an order of primaries, recovery services or a backup file, in bitcoin too', async () => {
    jest.spyOn(Backup, 'mobileFileBackupAvailable').mockReturnValue(true);
    const wallet = Object.assign(client(), {
      getConfig: jest.fn().mockResolvedValue({ primariesAvailable: true }),
      getDetailedRecoveryStatus: jest.fn(() => new Promise(() => {})),
      exportMobileBackup: jest.fn(),
    }) as unknown as WalletAdapter;
    const ranked = { primaries: [primaryOf(1), primaryOf(2)] };
    const rows = [primaries.heading, 'Channel recovery', 'Backup & sync'];
    const seen = async (snapshot: WalletSnapshot) => {
      const tree = await settings(snapshot, { wallet });
      const drawn = rows.filter(name => find(tree, name));
      const one = !!find(tree, primary.heading);
      await leave(tree);
      return { drawn, one };
    };
    expect(await seen(snapshotOf(ranked))).toEqual({ drawn: rows, one: false });
    for (const snapshot of [
      snapshotOf({ ...ranked, wallet: { assets: true } }),
      inAssetOf(ranked),
    ]) {
      expect(await seen(snapshot)).toEqual({ drawn: [], one: true });
    }
  });

  test('is not the close of a channel on hold, which gets its money out', async () => {
    const fundingHold: FundingHold = {
      state: 'held',
      sats: 90_000,
      cancelled: { kind: 'deposit', sats: 60_000 },
      exit: 'close',
      channels: [
        {
          channelId: hex(7, 32),
          state: 'held',
          exit: 'close',
          txid: hex(8, 32),
          conflictTxid: hex(9, 32),
        },
      ],
    };
    const wallet = Object.assign(client(), {
      getDetailedRecoveryStatus: jest.fn(() => new Promise(() => {})),
      quoteForceClose: jest.fn(() => new Promise(() => {})),
    }) as unknown as WalletAdapter;
    const tree = await settings(
      { ...snapshotOf({ wallet: { assets: true } }), fundingHold },
      { wallet },
    );
    await press(tree, 'Channel recovery');
    expect(visibleText(tree)).toContain(copy.settings.hold.title(false));
    expect(wallet).toHaveProperty('quoteForceClose.mock.calls', [[hex(7, 32)]]);
    await leave(tree);
  });
});

describe('being led to it', () => {
  const landing = (primaries: Primaries) =>
    primaries.get('settings')!.current as unknown as ReactTestInstance;

  test('opens it as a refusal, and lands a screen reader on the reason', async () => {
    const primaries: Primaries = new Map();
    const warned = jest.spyOn(haptics, 'warning');
    warned.mockClear();
    const refused: Asked = { row: 'unit', refused: true };
    const tree = await settings(
      shutFor('PEER_UNREACHABLE'),
      refused,
      primaries,
    );
    expect(find(tree, words.heading)!.props.accessibilityState).toMatchObject({
      expanded: true,
    });
    expect(landing(primaries).props.children).toBe(
      assetMessage('PEER_UNREACHABLE'),
    );
    expect(warned).toHaveBeenCalledTimes(1);
    await leave(tree);
  });

  test('is no refusal when it was asked for', async () => {
    const warned = jest.spyOn(haptics, 'warning');
    warned.mockClear();
    const tree = await settings(switching('confirming'), { row: 'unit' });
    expect(visibleText(tree)).toContain(words.gives);
    expect(warned).not.toHaveBeenCalled();
    await leave(tree);
  });

  test('opened by hand, Settings keeps the landing it always had', async () => {
    const primaries: Primaries = new Map();
    const tree = await settings(inAssetOf(), {}, primaries);
    const before = landing(primaries);
    await press(tree, words.heading);
    expect(landing(primaries)).toBe(before);
    await leave(tree);
  });
});

describe('the page of a paired wallet', () => {
  const page = (
    snapshot?: WalletSnapshot,
    canSpend?: boolean,
    hidden = false,
  ) =>
    mount(
      <OnStage>
        <ControllerPreferences
          name="Kitchen"
          network="mainnet"
          wallet={snapshot && { snapshot, hidden, unit: 'sats', symbol: false }}
          canSpend={canSpend}
          available={false}
          supportsDetails={false}
          alerts={
            {} as React.ComponentProps<typeof ControllerPreferences>['alerts']
          }
        />
      </OnStage>,
    );

  test('has the row where there is something to say, and hides its amounts', async () => {
    const tree = await page(inAssetOf(), true);
    await press(tree, words.heading);
    expect(visibleText(tree)).toContain(GROUPED);
    await press(tree, words.heading);
    expect(visibleText(tree)).not.toContain(GROUPED);
    await leave(tree);
    const masked = await page(switching('confirming'), true, true);
    await press(masked, words.heading);
    expect(allText(masked)).not.toMatch(/50,000|32\.10/);
    await leave(masked);
    for (const snapshot of [undefined, snapshotOf()]) {
      const plain = await page(snapshot, true);
      expect(find(plain, words.heading)).toBeUndefined();
      await leave(plain);
    }
  });

  test.each<[string, WalletSnapshot, boolean, string]>([
    ['only look at a switch', switching('confirming'), false, 'View only'],
    ['look and receive', snapshotOf(), false, 'View and receive'],
    ['look and receive an asset', inAssetOf(), false, 'View and receive'],
    [
      'receive again once its primary is back',
      shutFor('PEER_UNREACHABLE'),
      false,
      'View and receive',
    ],
    ['spend', inAssetOf(), true, 'Send and receive'],
  ])(
    'says what a phone that may %s has',
    async (_name, snapshot, spend, said) => {
      const tree = await page(snapshot, spend);
      expect(visibleText(tree)).toContain(said);
      await leave(tree);
    },
  );
});
