import React from 'react';
import { AppState, NativeModules, Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { Activity, WalletSnapshot } from '@beignet/wallet-core';
import { copy } from '../src/design/copy';
import {
  REQUEST_FRESH_MS,
  SEND_FRESH_MS,
  SETTLE_MS,
  WINDOW_MS,
  WINDOW_READ_MS,
  clearOfferedRequests,
  offerRequest,
  paymentWindowOpen,
  runPaymentWindow,
  subscribePaymentWindow,
  usePaymentWindow,
  waitingFor,
  walletAwake,
} from '../src/services/paymentWindow';
import { clearHeldRequests, holdRequest } from '../src/stage/heldRequests';
import {
  activityOf,
  assetUnitOf,
  hex,
  snapshotOf,
  unitsRequestOf,
} from '../test-support/fixtures';

/**
 * The payment window (docs/BACKGROUND-PAYMENTS.md): when the wallet asks to
 * stay connected after the app is left, what it says meanwhile, and that it
 * always ends.
 */

const NOW = 1_800_000_000_000;
const INVOICE =
  'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.001';

const window = {
  open: jest.fn(),
  cancel: jest.fn(),
  received: jest.fn(),
  clearReceived: jest.fn(),
};
const os = Platform.OS;
const store = new Map<string, string>();
let listeners: ((state: string) => void)[] = [];

const request = {
  id: 'r1',
  paymentHash: 'a'.repeat(64),
  expiresAt: NOW + 60 * 60_000,
  offlineReceive: undefined,
};
const requestRow = (over: Partial<Activity> = {}) =>
  activityOf('request', 'pending', {
    id: 'r1',
    paymentHash: request.paymentHash,
    timestamp: NOW,
    ...over,
  });

const move = (state: string) =>
  act(async () => {
    (AppState as { currentState: string }).currentState = state;
    listeners.forEach(listener => listener(state));
  });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  Platform.OS = 'android';
  NativeModules.ChicoryPaymentWindow = window;
  Object.values(window).forEach(mock => mock.mockClear());
  listeners = [];
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_type, listener) => {
      const heard = listener as (state: string) => void;
      listeners.push(heard);
      return {
        remove: () => {
          listeners = listeners.filter(one => one !== heard);
        },
      } as never;
    });
  (AppState as { currentState: string }).currentState = 'active';
  store.clear();
  store.set('com.beignet.wallet.payment-alerts', 'on');
  store.set('com.beignet.wallet.balance-visibility', 'visible');
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      store.has(options?.service ?? '')
        ? ({ password: store.get(options!.service!) } as never)
        : false,
    );
  clearOfferedRequests();
  clearHeldRequests();
});
afterEach(() => {
  Platform.OS = os;
  delete NativeModules.ChicoryPaymentWindow;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('what is waited for', () => {
  test('nothing, for a wallet with nothing under way', () => {
    expect(
      waitingFor([
        activityOf('sent', 'completed', { timestamp: NOW }),
        activityOf('received', 'completed', { timestamp: NOW }),
        // Requests of another day are not waited for each time the app goes.
        requestRow({ id: 'old' }),
      ]),
    ).toBeNull();
  });

  test('a payment whose call has not answered, before any row shows it', () => {
    holdRequest(INVOICE, { status: 'pending', calling: true, id: 'p1' });
    expect(waitingFor([])).toBe('sending');
    holdRequest(INVOICE, { status: 'completed' });
    expect(waitingFor([])).toBeNull();
    // A call that never answers does not hold a window for good.
    holdRequest(INVOICE.replace('0.001', '0.002'), {
      status: 'pending',
      calling: true,
    });
    expect(waitingFor([], NOW + SEND_FRESH_MS)).toBeNull();
  });

  test('a payment in flight, until it settles, has a transaction, or is old', () => {
    const row = activityOf('sent', 'pending', {
      timestamp: NOW,
      txid: undefined,
    });
    expect(waitingFor([row])).toBe('sending');
    expect(waitingFor([{ ...row, status: 'uncertain' }])).toBe('sending');
    expect(waitingFor([{ ...row, status: 'failed' }])).toBeNull();
    expect(waitingFor([{ ...row, txid: 'f'.repeat(64) }])).toBeNull();
    expect(waitingFor([row], NOW + SEND_FRESH_MS)).toBeNull();
  });

  test('a request just offered, until it is paid, expires, or is old', () => {
    offerRequest(request);
    // On trust until a read shows it, then only while the history has it open.
    expect(waitingFor([])).toBe('receiving');
    expect(waitingFor([], NOW + 61_000)).toBeNull();
    expect(waitingFor([requestRow()], NOW + 61_000)).toBe('receiving');
    expect(
      waitingFor([requestRow({ kind: 'received', status: 'completed' })]),
    ).toBeNull();
    expect(waitingFor([requestRow()], NOW + REQUEST_FRESH_MS)).toBeNull();
    offerRequest({ ...request, expiresAt: NOW + 1_000 });
    expect(waitingFor([requestRow()], NOW + 1_000)).toBeNull();
  });

  test('not a request whose coin is already on its way, nor an offline one', () => {
    offerRequest(request);
    expect(
      waitingFor([
        requestRow({
          receiveStatus: { phase: 'detected', method: 'bitcoin' } as never,
        }),
      ]),
    ).toBeNull();
    clearOfferedRequests();
    offerRequest({ ...request, offlineReceive: {} as never });
    expect(waitingFor([requestRow()])).toBeNull();
  });
});

describe('the window', () => {
  const refresh = jest.fn(async () => {});
  let tree: ReactTestRenderer;
  function Host({ snapshot }: { snapshot: WalletSnapshot | null }) {
    usePaymentWindow({ client: snapshot && {}, snapshot, refresh });
    return null;
  }
  const show = (activity: Activity[]) =>
    act(async () => {
      const element = <Host snapshot={snapshotOf({ activity })} />;
      if (tree) tree.update(element);
      else tree = create(element);
    });
  /** The service starting, as Android starts its task. */
  const start = async () => {
    let ended = false;
    await act(async () => {
      runPaymentWindow().then(() => {
        ended = true;
      });
    });
    return () => ended;
  };
  beforeEach(() => {
    refresh.mockClear();
    tree = undefined as never;
  });
  afterEach(() => act(async () => tree.unmount()));

  test('is not asked for when the app is left with nothing under way', async () => {
    await show([]);
    await move('background');
    expect(window.open).not.toHaveBeenCalled();
    expect(walletAwake()).toBe(false);
  });

  test('is asked for with a request open, keeps the wallet reading, and ends a moment after it is paid', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    expect(window.open).toHaveBeenCalledWith(
      copy.home.notice.receiving,
      copy.home.notice.connected,
    );
    const ended = await start();
    expect(paymentWindowOpen()).toBe(true);
    expect(walletAwake()).toBe(true);
    await act(async () => jest.advanceTimersByTime(2 * WINDOW_READ_MS));
    expect(refresh).toHaveBeenCalledTimes(2);

    await show([
      requestRow({ kind: 'received', status: 'completed', amountSats: 2_000 }),
    ]);
    expect(window.received).toHaveBeenCalledTimes(1);
    expect(window.received).toHaveBeenCalledWith('Payment received', '₿2,000');
    expect(ended()).toBe(false);
    await act(async () => jest.advanceTimersByTime(SETTLE_MS));
    expect(ended()).toBe(true);
    expect(paymentWindowOpen()).toBe(false);
    // Nothing goes on reading once it has.
    refresh.mockClear();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  test.each([
    [
      'the balance is hidden',
      'com.beignet.wallet.balance-visibility',
      'hidden',
    ],
    ['the app has a lock', 'com.beignet.wallet.lock', 'on'],
  ])('keeps the amount to itself while %s', async (_, service, value) => {
    store.set(service, value);
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    await start();
    await show([requestRow({ kind: 'received', status: 'completed' })]);
    expect(window.received).toHaveBeenCalledWith(
      'Payment received',
      copy.home.notice.receivedHidden,
    );
  });

  test('ends on time however often the wallet is read meanwhile', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    const ended = await start();
    const paid = () =>
      show([requestRow({ kind: 'received', status: 'completed' })]);
    await paid();
    // Each read lands a snapshot of its own, whether or not anything changed.
    for (let read = 0; read < 4; read++) {
      await act(async () => jest.advanceTimersByTime(SETTLE_MS / 5));
      await paid();
    }
    expect(ended()).toBe(false);
    await act(async () => jest.advanceTimersByTime(SETTLE_MS / 5));
    expect(ended()).toBe(true);
  });

  test('stays when something new is waited for before it has settled', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    const ended = await start();
    const done = requestRow({ kind: 'received', status: 'completed' });
    await show([done]);
    const other = { ...request, id: 'r2', paymentHash: 'cd'.repeat(32) };
    offerRequest(other);
    await show([done]);
    await act(async () => jest.advanceTimersByTime(SETTLE_MS * 2));
    expect(ended()).toBe(false);
  });

  test('says all that has arrived when payments come one after another', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    await start();
    const first = requestRow({
      kind: 'received',
      status: 'completed',
      amountSats: 2_000,
    });
    await show([first]);
    await show([
      first,
      { ...first, id: 'another', receiveRequest: undefined, amountSats: 500 },
    ]);
    expect(window.received.mock.calls).toEqual([
      ['Payment received', '₿2,000'],
      [copy.home.notice.received(2), '₿2,500'],
    ]);
  });

  describe('in units', () => {
    const usdt = assetUnitOf();
    const euro = assetUnitOf({ assetId: hex(702), ticker: 'EURT' });
    const came = (id: string, over: Partial<Activity>) =>
      requestRow({
        id,
        paymentHash: hex(800 + id.length),
        kind: 'received',
        status: 'completed',
        // What wallet-core knows it was worth, which nothing says.
        amountSats: 4_321,
        ...over,
      });
    /** What is said once all of `rows` have come in while the app is away. */
    const saidOf = async (...rows: Activity[]) => {
      offerRequest(request);
      await show([requestRow()]);
      await move('background');
      await start();
      await show([requestRow(), ...rows]);
      return window.received.mock.calls;
    };

    test.each<[string, Partial<Activity>, string[][]]>([
      [
        'paid, and says them',
        { status: 'completed', asset: { unit: usdt, units: '1250' } },
        [['Payment received', '12.50 USDT']],
      ],
      [
        'taken back on chain, and says nothing arrived',
        { status: 'failed', asset: { unit: usdt, units: '1250', lost: true } },
        [],
      ],
    ])('stays for a request until it is %s', async (_name, over, said) => {
      const made = unitsRequestOf({
        createdAt: NOW,
        expiresAt: NOW + 10 * 60_000,
      });
      // The history has it under its payment, before it is paid and after.
      const row = requestRow({
        id: `payment:${made.paymentHash}`,
        paymentHash: made.paymentHash,
        receiveRequest: made,
      });
      offerRequest(made);
      await show([row]);
      await move('background');
      expect(window.open).toHaveBeenCalledWith(
        copy.home.notice.receiving,
        copy.home.notice.connected,
      );
      const ended = await start();
      await act(async () => jest.advanceTimersByTime(2 * 60_000));
      expect(ended()).toBe(false);
      await show([{ ...row, kind: 'received', ...over }]);
      expect(window.received.mock.calls).toEqual(said);
      await act(async () => jest.advanceTimersByTime(SETTLE_MS));
      expect(ended()).toBe(true);
    });

    test('says one sum for each unit that came in', async () => {
      const said = await saidOf(
        came('a', { asset: { unit: usdt, units: '18446744073709551614' } }),
        came('bb', { amountSats: 2_000 }),
        came('ccc', { asset: { unit: usdt, units: '1' } }),
        came('dddd', { asset: { unit: euro, units: '50' } }),
        came('eeeee', { amountSats: 500 }),
      );
      expect(said).toEqual([
        [
          copy.home.notice.received(5),
          '184,467,440,737,095,516.15 USDT, ₿2,500, 0.50 EURT',
        ],
      ]);
    });

    test('leaves a sum that nobody knows to the general words', async () => {
      const said = await saidOf(
        came('a', { asset: { unit: usdt, units: '1250' } }),
        came('bb', { asset: { unit: usdt, units: null } }),
        // Known, and still only part of what came in.
        came('ccc', { asset: { unit: euro, units: '50' } }),
      );
      expect(said).toEqual([
        [copy.home.notice.received(3), copy.home.notice.receivedHidden],
      ]);
      window.received.mockClear();
      await move('active');
      expect(
        await saidOf(came('ccc', { asset: { unit: 'unknown', units: null } })),
      ).toEqual([['Payment received', copy.home.notice.receivedHidden]]);
    });
  });

  test('keeps the amount to itself when the lock cannot be read', async () => {
    const read = jest.mocked(Keychain.getGenericPassword);
    const real = read.getMockImplementation()!;
    read.mockImplementation(async options => {
      if (options?.service === 'com.beignet.wallet.lock')
        throw new Error('locked away');
      return real(options);
    });
    try {
      offerRequest(request);
      await show([requestRow()]);
      await move('background');
      await start();
      await show([requestRow({ kind: 'received', status: 'completed' })]);
      expect(window.received).toHaveBeenCalledWith(
        'Payment received',
        copy.home.notice.receivedHidden,
      );
    } finally {
      read.mockImplementation(real);
    }
  });

  test('says nothing of an arrival unless alerts are on', async () => {
    store.delete('com.beignet.wallet.payment-alerts');
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    await start();
    await show([requestRow({ kind: 'received', status: 'completed' })]);
    expect(window.received).not.toHaveBeenCalled();
  });

  test('ends as the app comes back, and never opens over it', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    const ended = await start();
    await move('active');
    expect(ended()).toBe(true);
    expect(paymentWindowOpen()).toBe(false);
    expect(window.cancel).toHaveBeenCalled();
    expect(window.clearReceived).toHaveBeenCalled();
    // The service got here after the app did.
    const late = await start();
    expect(late()).toBe(true);
    expect(paymentWindowOpen()).toBe(false);
  });

  test('ends by itself before Android would end it, however long the wait', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    const heard = jest.fn();
    const stop = subscribePaymentWindow(heard);
    const ended = await start();
    await act(async () => jest.advanceTimersByTime(WINDOW_MS - 1));
    expect(ended()).toBe(false);
    await act(async () => jest.advanceTimersByTime(1));
    expect(ended()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  test('ends with the wallet closed under it', async () => {
    offerRequest(request);
    await show([requestRow()]);
    await move('background');
    const ended = await start();
    await act(async () => tree.update(<Host snapshot={null} />));
    expect(ended()).toBe(true);
  });
});
