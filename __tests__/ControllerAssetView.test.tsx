import React from 'react';
import { Linking } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { WalletSnapshot } from '@beignet/wallet-core';
import {
  ControllerWallet,
  LINK_WAIT_MS,
} from '../src/screens/ControllerWallet';
import {
  clearControllerSnapshot,
  loadControllerSnapshot,
  saveControllerSnapshot,
} from '../src/services/controllerSnapshot';
import * as Iroh from '../src/services/controllerTransport';
import type { ControllerProfile } from '../src/services/controllerSelection';
import { Canvas } from '../src/stage/Canvas';
import {
  activityOf,
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  hex,
  snapshotOf,
} from '../test-support/fixtures';
import { mount } from '../test-support/guard';
import { allText, find, press, visibleText } from '../test-support/query';

/**
 * What a phone keeps of a paired wallet that holds an asset, or that switches,
 * and how it opens on that while the Umbrel is out of reach: in the asset's
 * units and never in the bitcoin under them, closed for payments, and with a
 * link held a moment for the wallet to answer.
 */

const profile: ControllerProfile = {
  host: 'a'.repeat(64),
  relay: 'https://relay.example',
  walletId: 'paired',
  name: 'Umbrel',
  network: 'regtest',
  deviceSecret: 'A'.repeat(43) + '=',
  notes: { file: 'view-fixture', key: 'unused' },
};
const usdt = assetUnitOf();
const notReady = { code: 'NOT_READY', message: 'Not ready yet.' };

const read = (over: Parameters<typeof snapshotOf>[0] = {}) =>
  snapshotOf({
    ...over,
    wallet: { id: profile.walletId, network: profile.network, ...over.wallet },
  });
/** A paired wallet of 1,745.80 USDT, over the sats that carry them. */
const inUnits = (over: Parameters<typeof snapshotOf>[0] = {}) =>
  read({
    ...over,
    wallet: { assets: true },
    assets: { unit: usdt, assetBalance: assetBalanceOf(), ...over.assets },
  });

let entries: Map<string, string>;
/** The one kept view, as it is stored. */
const stored = () => {
  expect(entries.size).toBe(1);
  return JSON.parse([...entries.values()][0]).snapshot;
};
const keep = async (snapshot: WalletSnapshot) => {
  await saveControllerSnapshot(profile, snapshot);
};

beforeEach(() => {
  entries = new Map();
  jest
    .spyOn(Keychain, 'getGenericPassword')
    .mockImplementation(async options => {
      const password = entries.get(options!.service!);
      return password ? ({ password } as never) : false;
    });
  jest
    .spyOn(Keychain, 'setGenericPassword')
    .mockImplementation(async (_name, password, options) => {
      entries.set(options!.service!, password);
      return {} as never;
    });
  jest
    .spyOn(Keychain, 'resetGenericPassword')
    .mockImplementation(async options => entries.delete(options!.service!));
});
afterEach(async () => {
  await clearControllerSnapshot(profile);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('the kept view', () => {
  test('of a wallet in an asset keeps its units, and none of the bitcoin under them', async () => {
    const paid = activityOf('received', 'completed', {
      amountSats: 4_321,
      asset: { unit: usdt, units: '1250' },
    });
    const taken = activityOf('received', 'failed', {
      seed: 1,
      amountSats: 0,
      asset: { unit: usdt, units: '900', lost: true },
    });
    const switched = activityOf('transfer', 'completed', {
      id: `switch:${hex(940, 32)}`,
      conversion: conversionOf('done'),
    });
    await keep(
      inUnits({
        activity: [paid, taken, switched],
        assets: {
          unit: usdt,
          assetBalance: assetBalanceOf(),
          assetError: notReady,
          assetsOnChain: [{ unit: usdt, units: '7' }],
          conversion: conversionOf('confirming'),
        },
      }),
    );
    // What an older version asks a view for before it takes it.
    expect(stored().balance).toEqual({});
    const { totalSats, availableSats, pendingSats } = read().balance;
    for (const sats of [totalSats, availableSats, pendingSats]) {
      expect([...entries.values()][0]).not.toContain(String(sats));
    }

    const kept = (await loadControllerSnapshot(profile))!;
    expect(kept.wallet.assets).toBe(true);
    expect(kept).toMatchObject({
      unit: usdt,
      assetBalance: assetBalanceOf(),
      assetError: notReady,
      assetsOnChain: [{ unit: usdt, units: '7' }],
      conversion: conversionOf('confirming'),
    });
    expect(
      kept.activity.map(({ id, status, asset, conversion }) => ({
        id,
        status,
        asset,
        conversion,
      })),
    ).toEqual(
      [paid, taken, switched].map(({ id, status, asset, conversion }) => ({
        id,
        status,
        asset,
        conversion,
      })),
    );
  });

  test('of an asset that nobody names, or whose units are not known, says so', async () => {
    for (const assets of [
      { unit: 'unknown' as const, assetBalance: null, assetError: notReady },
      { unit: usdt, assetBalance: null, assetError: notReady },
    ]) {
      await keep(inUnits({ assets }));
      expect(stored().balance).toEqual({});
      expect(await loadControllerSnapshot(profile)).toMatchObject(assets);
    }
  });

  test('of a wallet in bitcoin is what it was, and one an older version wrote reads as before', async () => {
    const row = activityOf('sent', 'completed', {
      reference: 'excluded request',
    });
    const snapshot = read({ activity: [row] });
    await keep(snapshot);
    const { balance, updatedAt, wallet } = snapshot;
    expect(stored()).toEqual({
      wallet: {
        id: wallet.id,
        network: wallet.network,
        name: wallet.name,
        status: wallet.status,
      },
      balance,
      activity: [
        {
          id: row.id,
          kind: row.kind,
          title: row.title,
          description: row.description,
          amountSats: row.amountSats,
          feeSats: row.feeSats,
          status: row.status,
          timestamp: row.timestamp,
          reference: '',
        },
      ],
      primary: { uri: '', connected: false, setup: '' },
      notes: [],
      demo: false,
      updatedAt,
    });
    expect(await loadControllerSnapshot(profile)).toEqual(stored());
  });

  test('of a wallet in bitcoin is still nothing without its figures', async () => {
    await keep(read());
    const [service, text] = [...entries][0];
    const entry = JSON.parse(text);
    for (const missing of ['totalSats', 'availableSats']) {
      const balance = { ...entry.snapshot.balance, [missing]: undefined };
      entries.set(
        service,
        JSON.stringify({ ...entry, snapshot: { ...entry.snapshot, balance } }),
      );
      expect(await loadControllerSnapshot(profile)).toBeNull();
    }
  });

  test('is written however many assets lie on chain, which are then not known', async () => {
    await keep(read());
    const many = Array.from({ length: 400 }, (_, i) => ({
      unit: assetUnitOf({ assetId: hex(5_000 + i, 32) }),
      units: '1',
    }));
    await keep(
      inUnits({
        activity: [activityOf('received', 'completed')],
        assets: {
          unit: usdt,
          assetBalance: assetBalanceOf(),
          assetsOnChain: many,
        },
      }),
    );
    const kept = (await loadControllerSnapshot(profile))!;
    expect(kept.unit).toEqual(usdt);
    expect(kept.assetsOnChain).toBeNull();
    expect(kept.activity.length).toBe(1);
  });
});

describe('a phone that opens on it', () => {
  /** What the Umbrel answers a request with, or never. */
  let answer!: (payload: { op: string }) => unknown;
  let heard!: Set<(event: { url: string }) => void>;
  let tree: ReactTestRenderer | undefined;
  const approved = (spend: boolean) => ({
    walletId: profile.walletId,
    network: profile.network,
    name: profile.name,
    state: 'approved',
    permissions: { spend },
  });
  const serving =
    (snapshot: WalletSnapshot, spend: boolean) =>
    ({ op, action }: { op: string; action?: string }) =>
      op === 'status'
        ? approved(spend)
        : action === 'listAssets'
        ? []
        : { ...snapshot, updatedAt: Date.now() };
  const never = () => new Promise(() => {});

  beforeEach(() => {
    heard = new Set();
    answer = never;
    jest.spyOn(Iroh, 'createControllerTransport').mockReturnValue({
      request: (async (payload: { op: string }) => answer(payload)) as never,
      close: async () => {},
    });
    jest
      .spyOn(Linking, 'addEventListener')
      .mockImplementation((_event, listener) => {
        heard.add(listener as never);
        return { remove: () => heard.delete(listener as never) } as never;
      });
  });
  afterEach(async () => {
    await act(async () => tree?.unmount());
    tree = undefined;
  });

  const open = async () => {
    tree = await mount(
      <GestureHandlerRootView>
        <SafeAreaProvider>
          <ControllerWallet
            profile={profile}
            choose={jest.fn()}
            forget={jest.fn()}
            scan={jest.fn()}
            pairings={[]}
            pairingOpen={false}
          />
        </SafeAreaProvider>
      </GestureHandlerRootView>,
    );
    return tree;
  };
  const scene = () => tree!.root.findByType(Canvas).props.scene;
  const tapLink = () =>
    act(async () => {
      for (const listener of [...heard]) {
        listener({ url: 'lightning:lnbcrt1late' });
      }
    });

  test('shows the units, and no bitcoin, while the Umbrel is out of reach', async () => {
    const paid = activityOf('received', 'completed', {
      amountSats: 4_321,
      asset: { unit: usdt, units: '1250' },
    });
    await keep(inUnits({ activity: [paid] }));
    const page = await open();
    const said = allText(page);
    expect(said).toContain('Total balance 1,745.80 USDT');
    expect(said).toContain('Payment received, 12.50 USDT, Completed');
    expect(said).not.toMatch(/\bsats\b|\bBTC\b|261,500|4,?321/);
  });

  /** One that can pay nothing for as long as it switches. */
  const inASwitch = () =>
    inUnits({ assets: { conversion: conversionOf('confirming') } });

  test('holds a link until the wallet answers, a moment at most, then says why', async () => {
    jest.useFakeTimers();
    await keep(inASwitch());
    await open();
    // Not taken yet: what the view says may have passed.
    await tapLink();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LINK_WAIT_MS - 1);
    });
    expect(scene()).toMatchObject({ name: 'home' });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(scene()).toMatchObject({
      name: 'settings',
      row: 'unit',
      refused: true,
    });
  });

  test.each([
    ['back in bitcoin', read],
    ['in an asset', inUnits],
  ])(
    'opens the link in Send where the wallet turns out to be %s',
    async (_name, now) => {
      // Its last view did not know which asset it holds.
      await keep(inUnits({ assets: { unit: 'unknown', assetBalance: null } }));
      let reply!: (value: unknown) => void;
      answer = ({ op }) =>
        op === 'status'
          ? approved(true)
          : new Promise(resolve => {
              reply = resolve;
            });
      await open();
      await tapLink();
      expect(scene()).toMatchObject({ name: 'home' });
      await act(async () => reply({ ...now(), updatedAt: Date.now() }));
      expect(scene()).toMatchObject({ name: 'send', prefill: 'lnbcrt1late' });
    },
  );

  test('says why at once on a phone that may only look', async () => {
    answer = serving(inASwitch(), false);
    await open();
    await tapLink();
    expect(scene()).toMatchObject({
      name: 'settings',
      row: 'unit',
      refused: true,
    });
  });

  test.each([
    ['bitcoin', read],
    ['an asset', inUnits],
  ])(
    'takes no link for a wallet of %s that may not spend, or is out of reach',
    async (_name, holds) => {
      answer = serving(holds(), false);
      await open();
      await tapLink();
      expect(scene()).toMatchObject({ name: 'home' });
      await act(async () => tree?.unmount());

      jest.useFakeTimers();
      answer = never;
      await keep(holds());
      await open();
      await tapLink();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3 * LINK_WAIT_MS);
      });
      expect(scene()).toMatchObject({ name: 'home' });
    },
  );

  const fails = (code: string, said: string) => () => {
    throw Object.assign(new Error(said), { code });
  };
  const away = fails('CONTROLLER_OFFLINE', 'Cannot reach this Umbrel.');
  const strange = fails('DEVICE_NOT_PAIRED', 'This phone is not paired.');
  const says = () => visibleText(tree!).join(' ');
  const nextRead = () =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });

  test('says that it is not paired until the wallet answers well again', async () => {
    jest.useFakeTimers();
    answer = strange;
    await open();
    expect(says()).toContain('not paired');
    // An Umbrel whose last phone is gone does not listen any more.
    answer = away;
    await nextRead();
    expect(says()).toContain('not paired');
    expect(says()).not.toContain('Cannot reach');
    answer = serving(read(), true);
    await nextRead();
    expect(says()).not.toContain('not paired');
    answer = away;
    await nextRead();
    expect(allText(tree!)).toContain('Umbrel offline');
    expect(says()).not.toContain('not paired');
  });

  test.each([
    ['is out of reach', away, 'Cannot reach'],
    ['does not know this phone', strange, 'not paired'],
  ])(
    'gives the reason in Settings where the wallet %s, not that it checks',
    async (_name, reply, reason) => {
      answer = reply;
      const page = await open();
      await press(page, 'Settings');
      expect(says()).toContain(reason);
      expect(says()).not.toContain('Checking');
    },
  );

  test.each<[string, () => WalletSnapshot, boolean, string]>([
    [
      'an asset, without the right to spend',
      inUnits,
      false,
      'View and receive',
    ],
    ['a switch, without the right to spend', inASwitch, false, 'View only'],
    ['bitcoin, without the right to spend', read, false, 'View and receive'],
    ['an asset, with it', inUnits, true, 'Umbrel'],
  ])('says what it may do with %s', async (_name, snapshot, spend, words) => {
    answer = serving(snapshot(), spend);
    const page = await open();
    const label = spend ? words : `Umbrel \u{B7} ${words}`;
    expect(allText(page)).toContain(label);
    await press(page, 'Settings');
    expect(visibleText(page)).toContain(spend ? 'Send and receive' : words);
    for (const other of ['View only', 'View and receive']) {
      if (other !== words) expect(allText(page)).not.toContain(other);
    }
    expect(find(page, 'Close')).toBeDefined();
  });
});
