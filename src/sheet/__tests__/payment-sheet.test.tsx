import React from 'react';
import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import * as Keychain from 'react-native-keychain';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import type { SendResult, WalletSnapshot } from '@beignet/wallet-core';
import App from '../../../App';
import { copy } from '../../design/copy';
import * as DeviceWallet from '../../embedded/client';
import { LockScreen } from '../../scenes/phases/Locked';
import { AmountReadout } from '../../scenes/keypad/AmountReadout';
import { Commit } from '../../scenes/send/Commit';
import { SendScreen } from '../../screens/Send';
import { defaultPreferences } from '../../services/networks';
import { clearHeldRequests } from '../../stage/heldRequests';
import { Stage } from '../../stage/Stage';
import {
  conversionOf,
  inAssetOf,
  snapshotOf,
} from '../../../test-support/fixtures';
import { find, meaning } from '../../../test-support/query';
import PaymentSheet, { YIELD_MS } from '../PaymentSheet';
import { forgetShared } from '../share';

/**
 * The payment sheet (docs/PAYMENT-SHEET.md), from its component down to a
 * stubbed engine: whose wallet it pays from, that it pays nothing without a
 * hold, and what it leaves to the app.
 */

/** 24,425 sats. */
const INVOICE =
  'lnbc244250n1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqw53adf';
const LINK = `lightning:${INVOICE}`;
const ADDRESS = 'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const SESSION = 'com.beignet.wallet.last-session';
const SNAPSHOT = 'com.beignet.wallet.last-snapshot';
const LOCK = 'com.beignet.wallet.lock';
const GUARD = 'com.beignet.wallet.lock-guard';

const sheet = { close: jest.fn(), hold: jest.fn(), openWallet: jest.fn() };
const os = Platform.OS;
let records: Map<string, string>;
let trees: ReactTestRenderer[] = [];

const review = () => ({
  id: 'review-sheet',
  destination: 'recipient',
  description: '',
  amountSats: 24_425,
  feeSats: 35,
  feeLabel: 'Maximum fee',
  totalSats: 24_460,
  route: 'lightning' as const,
  expiresAt: Date.now() + 600_000,
  warnings: [],
});
const paid: SendResult = {
  id: 'review-sheet',
  status: 'completed',
  amountSats: 24_425,
  feeSats: 12,
  message: 'The payment completed.',
};

function deviceClient() {
  const close = jest.fn().mockResolvedValue(undefined);
  const client = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close },
  });
  const wallet = {
    id: 'saved',
    name: 'My saved wallet',
    network: 'mainnet' as const,
    status: 'running',
  };
  client.listWallets = jest.fn().mockResolvedValue([wallet]);
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn(async () => ({
    ...(await new DemoWalletClient().snapshot()),
    updatedAt: Date.now(),
    wallet,
    demo: false,
  }));
  client.prepareSend = jest.fn(async () => review());
  client.quoteMax = jest.fn().mockRejectedValue(new Error('No max here.'));
  client.send = jest.fn().mockResolvedValue(paid);
  return { client, close };
}

let opened: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  forgetShared();
  clearHeldRequests();
  Platform.OS = 'android';
  NativeModules.ChicoryPaymentSheet = sheet;
  (AppState as { currentState: string }).currentState = 'active';
  records = new Map([
    [
      SESSION,
      JSON.stringify({
        mode: 'device',
        network: 'mainnet',
        walletId: 'saved',
        locked: false,
      }),
    ],
  ]);
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : (false as never),
    );
  jest.mocked(Keychain.getAllGenericPasswordServices).mockResolvedValue([]);
  jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(defaultPreferences());
  opened = jest.spyOn(DeviceWallet, 'openDeviceWallet');
});
afterEach(async () => {
  for (const tree of trees) await act(async () => tree.unmount());
  trees = [];
  Platform.OS = os;
  delete NativeModules.ChicoryPaymentSheet;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  });

async function draw(element: React.ReactElement) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(element);
  });
  trees.push(tree);
  await settle();
  return tree;
}

async function gone(tree: ReactTestRenderer) {
  trees = trees.filter(one => one !== tree);
  await act(async () => tree.unmount());
  await settle();
}

const sends = (tree: ReactTestRenderer) => tree.root.findAllByType(SendScreen);
const hold = (tree: ReactTestRenderer) => tree.root.findAllByType(Commit)[0];
const commit = (tree: ReactTestRenderer) =>
  act(async () => {
    hold(tree).props.onCommit();
  });
const emit = (event: string, value?: unknown) =>
  act(async () => {
    DeviceEventEmitter.emit(event, value);
  });

describe('with the app closed', () => {
  test('it opens the wallet, reviews the link, and pays only for the hold', async () => {
    const { client } = deviceClient();
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(client.prepareSend).toHaveBeenCalledWith({ request: INVOICE });
    expect(hold(tree)).toBeDefined();
    expect(client.send).not.toHaveBeenCalled();
    await commit(tree);
    expect(client.send).toHaveBeenCalledTimes(1);
  });

  test('it lets the wallet go as it leaves', async () => {
    const { client, close } = deviceClient();
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    await gone(tree);
    expect(close).toHaveBeenCalled();
  });

  test('a lock is met first, with nothing of the wallet read or shown', async () => {
    records.set(LOCK, 'on');
    opened.mockResolvedValue(deviceClient().client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(sends(tree)).toHaveLength(0);
    expect(opened).not.toHaveBeenCalled();
    records.set(GUARD, 'guard');
    await act(async () => {
      tree.root.findByType(LockScreen).props.onUnlock();
    });
    await settle();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(sends(tree)).toHaveLength(1);
  });

  test('waits for startWallet to finish even with a recent cached snapshot', async () => {
    const { client } = deviceClient();
    const cached = await client.snapshot();
    records.set(
      `${SNAPSHOT}.saved`,
      JSON.stringify({
        version: 1,
        walletId: 'saved',
        snapshot: { ...cached, updatedAt: Date.now() - 5_000 },
      }),
    );
    let started!: () => void;
    client.startWallet = jest.fn(
      () =>
        new Promise<void>(resolve => {
          started = resolve;
        }),
    );
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sends(tree)).toHaveLength(1);
    expect(client.prepareSend).not.toHaveBeenCalled();
    await act(async () => started());
    await settle();
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
    expect(hold(tree)).toBeDefined();
    await commit(tree);
    expect(client.send).toHaveBeenCalledTimes(1);
  });

  test('waits without turning red while channels reestablish after startWallet, then reviews and pays', async () => {
    jest.useFakeTimers();
    const { client } = deviceClient();
    const base = await client.snapshot();
    let reestablished = false;
    client.snapshot = jest.fn(async () => ({
      ...base,
      updatedAt: Date.now(),
      primary: { ...base.primary, connected: true },
      balance: {
        ...base.balance,
        totalSats: 100_000,
        availableSats: reestablished ? 100_000 : 0,
        pendingSats: 0,
      },
    }));
    client.prepareSend = jest.fn(async () => {
      if (!reestablished) {
        throw Object.assign(
          new Error(
            'You can send up to 0 sats over Lightning right now, which is not enough for this payment and its fee.',
          ),
          { code: 'INSUFFICIENT_FUNDS' },
        );
      }
      return review();
    });
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
    expect(hold(tree)).toBeUndefined();
    expect(tree.root.findByType(AmountReadout).props.tone).toBe('plain');
    reestablished = true;
    await act(async () => {
      jest.advanceTimersByTime(600);
    });
    await settle();
    expect(client.prepareSend).toHaveBeenCalledTimes(2);
    expect(hold(tree)).toBeDefined();
    await commit(tree);
    expect(client.send).toHaveBeenCalledTimes(1);
  });

  test('with no wallet yet the app takes the link, and none is made here', async () => {
    records.delete(SESSION);
    await draw(<PaymentSheet request={LINK} />);
    expect(sheet.openWallet).toHaveBeenCalledWith(LINK);
    expect(opened).not.toHaveBeenCalled();
  });

  test('an Umbrel wallet is the app’s, and the phone’s own stays shut', async () => {
    records.set(
      'com.chicory.wallet.location',
      JSON.stringify({
        mode: 'umbrel',
        profile: {
          name: 'Umbrel wallet',
          host: 'a'.repeat(64),
          relay: 'https://relay.example',
          deviceSecret: `${'A'.repeat(43)}=`,
          walletId: 'w1',
          network: 'mainnet',
        },
      }),
    );
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sheet.openWallet).toHaveBeenCalledWith(LINK);
    expect(opened).not.toHaveBeenCalled();
    expect(sends(tree)).toHaveLength(0);
  });
});

describe('with the app open behind', () => {
  test('it pays from the wallet already running', async () => {
    const { client, close } = deviceClient();
    opened.mockResolvedValue(client);
    await draw(<App />);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
    await commit(tree);
    expect(client.send).toHaveBeenCalledTimes(1);
    await gone(tree);
    // The app's wallet, so the sheet does not close it.
    expect(close).not.toHaveBeenCalled();
  });

  test('the app’s screens are out of use while it is up, and back as it goes', async () => {
    opened.mockResolvedValue(deviceClient().client);
    const app = await draw(<App />);
    // A screen in use can be pressed. Nothing behind the sheet can.
    const behind = () => find(app, copy.home.send) === undefined;
    expect(behind()).toBe(false);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(behind()).toBe(true);
    // Off the screen with a payment on its way, it is no longer over anything.
    await emit('ChicoryPaymentSheetShown', false);
    expect(behind()).toBe(false);
    await emit('ChicoryPaymentSheetShown', true);
    expect(behind()).toBe(true);
    await gone(tree);
    expect(behind()).toBe(false);
  });
});

describe('the app opened while the sheet has the wallet', () => {
  test('waits for the sheet to close it, then opens it', async () => {
    const first = deviceClient();
    const second = deviceClient();
    const order: string[] = [];
    first.close.mockImplementation(async () => {
      order.push('closed');
    });
    opened
      .mockResolvedValueOnce(first.client)
      .mockImplementationOnce(async () => {
        order.push('opened');
        return second.client;
      });
    await draw(<PaymentSheet request={LINK} />);
    const app = await draw(<App />);
    await settle();
    expect(order).toEqual(['closed', 'opened']);
    expect(app.root.findByType(Stage).props.phase.kind).toBe('wallet');
  });

  test('waits longer for a payment that has not answered, but not for good', async () => {
    jest.useFakeTimers();
    const first = deviceClient();
    first.client.send = jest.fn(() => new Promise<SendResult>(() => {}));
    opened
      .mockResolvedValueOnce(first.client)
      .mockResolvedValueOnce(deviceClient().client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    await commit(tree);
    await draw(<App />);
    expect(first.close).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(YIELD_MS);
    });
    await settle();
    expect(first.close).toHaveBeenCalled();
    expect(opened).toHaveBeenCalledTimes(2);
  });
});

describe('leaving it', () => {
  test('Back and the close control go back to the browser', async () => {
    opened.mockResolvedValue(deviceClient().client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    await emit('ChicoryPaymentSheetBack');
    expect(sheet.close).toHaveBeenCalledTimes(1);
    await act(async () => find(tree, copy.sheet.close)!.props.onPress());
    expect(sheet.close).toHaveBeenCalledTimes(2);
  });

  test('a payment going out holds it until the answer', async () => {
    const { client } = deviceClient();
    let answer!: (result: SendResult) => void;
    client.send = jest.fn(
      () =>
        new Promise<SendResult>(resolve => {
          answer = resolve;
        }),
    );
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sheet.hold).toHaveBeenLastCalledWith(false, false);
    await commit(tree);
    expect(sheet.hold).toHaveBeenLastCalledWith(true, true);
    await emit('ChicoryPaymentSheetBack');
    expect(sheet.close).not.toHaveBeenCalled();
    await act(async () => answer(paid));
    await settle();
    expect(sheet.hold).toHaveBeenLastCalledWith(false, false);
  });

  test('the whole wallet opens on the link, or on nothing once it is paid', async () => {
    opened.mockResolvedValue(deviceClient().client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    const open = () =>
      act(async () => find(tree, copy.sheet.openWallet)!.props.onPress());
    await open();
    expect(sheet.openWallet).toHaveBeenLastCalledWith(LINK);
    await commit(tree);
    await settle();
    await open();
    expect(sheet.openWallet).toHaveBeenLastCalledWith(null);
  });
});

/**
 * Send here opens without the canvas, which closes every way into it for a
 * wallet that can neither send nor receive (`closedBy`). The sheet asks the
 * same, and leaves the reason to the app.
 */
describe('a wallet that can neither send nor receive', () => {
  const saved = { id: 'saved', name: 'My saved wallet', network: 'mainnet' };
  /** `read`, as the wallet this phone has saved. */
  const own = (read: WalletSnapshot): WalletSnapshot => ({
    ...read,
    wallet: { ...read.wallet, ...saved } as WalletSnapshot['wallet'],
    updatedAt: Date.now(),
  });
  const switching = () =>
    snapshotOf({ assets: { conversion: conversionOf('confirming') } });
  const inUsdt = () => inAssetOf();
  /** The wallet says `read` from now on, and Send asks for it. */
  const becomes = async (
    { client }: ReturnType<typeof deviceClient>,
    tree: ReactTestRenderer,
    read: () => WalletSnapshot,
  ) => {
    client.snapshot = jest.fn(async () => own(read()));
    await act(async () => sends(tree)[0].props.onRefresh());
    await settle();
  };

  test.each<[string, () => WalletSnapshot]>([
    ['holds an asset', inUsdt],
    [
      'holds an asset nobody names yet',
      () => inAssetOf({ assets: { unit: 'unknown', assetBalance: null } }),
    ],
    ['switches', switching],
  ])('leaves the link to the app while it %s', async (_name, read) => {
    const { client } = deviceClient();
    client.snapshot = jest.fn(async () => own(read()));
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sheet.openWallet.mock.calls).toEqual([[LINK]]);
    expect(sends(tree).length).toBe(0);
    expect(client.prepareSend).not.toHaveBeenCalled();
  });

  test('is left to the app from its last view, before it answers', async () => {
    records.set(
      `${SNAPSHOT}.saved`,
      JSON.stringify({
        version: 1,
        walletId: 'saved',
        snapshot: own(inUsdt()),
      }),
    );
    const { client } = deviceClient();
    client.startWallet = jest.fn(() => new Promise<void>(() => {}));
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sheet.openWallet.mock.calls).toEqual([[LINK]]);
    expect(sends(tree).length).toBe(0);
  });

  test('takes a Send that is idle with it', async () => {
    const phone = deviceClient();
    opened.mockResolvedValue(phone.client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(hold(tree)).toBeDefined();
    await becomes(phone, tree, switching);
    expect(sends(tree).length).toBe(0);
    expect(sheet.openWallet.mock.calls).toEqual([[LINK]]);
    expect(phone.client.send).not.toHaveBeenCalled();
  });

  test('leaves a payment that is out its screen until the answer, and the app no link', async () => {
    const phone = deviceClient();
    let answer!: (result: SendResult) => void;
    phone.client.send = jest.fn(
      () =>
        new Promise<SendResult>(resolve => {
          answer = resolve;
        }),
    );
    opened.mockResolvedValue(phone.client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    const { balance } = sends(tree)[0].props;
    await commit(tree);
    await becomes(phone, tree, switching);
    expect(sends(tree).length).toBe(1);
    expect(sends(tree)[0].props.balance).toBe(balance);
    expect(sheet.openWallet).not.toHaveBeenCalled();
    await act(async () => answer(paid));
    await settle();
    expect(sends(tree).length).toBe(0);
    expect(sheet.openWallet.mock.calls).toEqual([[null]]);
  });

  test('pays from here once it is back in bitcoin, whatever else it can hold', async () => {
    const { client } = deviceClient();
    client.snapshot = jest.fn(async () => {
      const read = own(await new DemoWalletClient().snapshot());
      return {
        ...read,
        wallet: { ...read.wallet, assets: true as const },
        unit: null,
        assetBalance: null,
        conversion: null,
        demo: false,
      };
    });
    opened.mockResolvedValue(client);
    const tree = await draw(<PaymentSheet request={LINK} />);
    expect(sheet.openWallet).not.toHaveBeenCalled();
    await commit(tree);
    expect(client.send).toHaveBeenCalledTimes(1);
  });
});

test('another link gets a Send of its own', async () => {
  const { client } = deviceClient();
  opened.mockResolvedValue(client);
  const tree = await draw(<PaymentSheet request={LINK} />);
  await emit('ChicoryPaymentSheetRequest', ADDRESS);
  await settle();
  expect(sends(tree)).toHaveLength(1);
  expect(sends(tree)[0].props.initialRequest).toBe(ADDRESS);
  // It names no amount, so there is one to enter before a review.
  expect(client.prepareSend).toHaveBeenCalledTimes(1);
  expect(meaning(tree)).toContain(copy.send.review);
});

test('nothing is drawn until the phone says the app is in front', async () => {
  (AppState as { currentState: string }).currentState = 'background';
  const heard: ((state: string) => void)[] = [];
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_type, listener) => {
      heard.push(listener as (state: string) => void);
      return { remove: jest.fn() } as never;
    });
  opened.mockResolvedValue(deviceClient().client);
  const tree = await draw(<PaymentSheet request={LINK} />);
  expect(sends(tree)).toHaveLength(0);
  await act(async () => {
    (AppState as { currentState: string }).currentState = 'active';
    heard.forEach(listener => listener('active'));
  });
  await settle();
  expect(sends(tree)).toHaveLength(1);
});
