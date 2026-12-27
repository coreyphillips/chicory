import * as Keychain from 'react-native-keychain';
import {
  readAhead,
  takeFurther,
  takeLocation,
  takeLock,
  takeNetworks,
  takeSession,
} from '../src/services/readAhead';

/** What a launch reads before its code has loaded, and what it must not. */

const LOCK = 'com.beignet.wallet.lock';
const LOCATION = 'com.chicory.wallet.location';
const FURTHER = 'com.chicory.wallet.pairings';
const SESSION = 'com.beignet.wallet.last-session';
const NETWORKS = 'com.beignet.wallet.network-profiles';

const profile = {
  host: 'a'.repeat(64),
  relay: 'https://relay.example',
  walletId: 'umbrel01',
  network: 'regtest',
  name: 'Kitchen wallet',
  deviceSecret: 'Z'.repeat(43) + '=',
};
const further = { open: 'wallet', pairings: [profile] };

let store: Map<string, string>;
const asked = () =>
  jest
    .mocked(Keychain.getGenericPassword)
    .mock.calls.map(([options]) => options?.service);
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  store = new Map([
    [
      SESSION,
      JSON.stringify({ mode: 'device', network: 'mainnet', locked: false }),
    ],
  ]);
  jest
    .mocked(Keychain.getGenericPassword)
    .mockClear()
    .mockImplementation(async options =>
      store.has(options?.service ?? '')
        ? ({ password: store.get(options!.service!) } as never)
        : false,
    );
});
afterEach(async () => {
  // Whatever a test left is taken, so the next starts with nothing ahead.
  await Promise.allSettled([
    takeLock(),
    takeLocation(),
    takeFurther(),
    takeSession(),
    takeNetworks(),
  ]);
});

test('an unlocked phone wallet has its session and networks waiting, each read once', async () => {
  readAhead();
  await settle();
  expect(asked()).toEqual([LOCK, LOCATION, SESSION, NETWORKS]);
  expect(await takeLock()).toBe(false);
  expect(await takeLocation()).toEqual({ mode: 'phone' });
  expect((await takeSession())?.network).toBe('mainnet');
  await takeNetworks();
  expect(asked()).toHaveLength(4);
  // Asked again, as a retry or a remounted gate does, it is read afresh.
  store.set(LOCK, 'on');
  expect(await takeLock()).toBe(true);
  expect(asked()).toHaveLength(5);
});

test('a locked app reads nothing past its lock', async () => {
  store.set(LOCK, 'on');
  readAhead();
  await settle();
  expect(asked()).toEqual([LOCK]);
  expect(await takeLock()).toBe(true);
});

test("the phone's wallet is not read for an app that opens on an Umbrel's, nor after a location that cannot be read", async () => {
  store.set(LOCATION, 'not json');
  readAhead();
  await settle();
  expect(asked()).toEqual([LOCK, LOCATION]);
  // The failure is the gate's to show, and a retry reads again.
  await expect(takeLocation()).rejects.toThrow();
  store.delete(LOCATION);
  expect(await takeLocation()).toEqual({ mode: 'phone' });
});

test("the phone's wallet has its further pairings asked for last, so that nothing it opens with waits for them", async () => {
  store.set(LOCATION, JSON.stringify({ mode: 'phone', profile }));
  store.set(FURTHER, JSON.stringify(further));
  readAhead();
  await settle();
  expect(asked()).toEqual([LOCK, LOCATION, SESSION, NETWORKS, FURTHER]);
  expect(await takeFurther()).toEqual(further);
  expect(asked()).toHaveLength(5);
});

test("an app that opens on an Umbrel's reads which one, and nothing of the phone's wallet", async () => {
  store.set(LOCATION, JSON.stringify({ mode: 'umbrel', profile }));
  store.set(FURTHER, JSON.stringify(further));
  readAhead();
  await settle();
  expect(asked()).toEqual([LOCK, LOCATION, FURTHER]);
  // What asks only where the wallet is hears of the first entry alone.
  expect(await takeLocation()).toEqual({ mode: 'umbrel', profile });
  expect(await takeFurther()).toEqual(further);
  expect(asked()).toHaveLength(3);
});

test('further pairings that cannot be read are no failure, and are read afresh when asked again', async () => {
  store.set(LOCATION, JSON.stringify({ mode: 'umbrel', profile }));
  store.set(FURTHER, JSON.stringify(further));
  const works = jest.mocked(Keychain.getGenericPassword);
  const answer = works.getMockImplementation()!;
  works.mockImplementation(async options => {
    if (options?.service === FURTHER) throw new Error('The store failed.');
    return answer(options);
  });
  readAhead();
  await settle();
  expect(await takeFurther()).toBeUndefined();
  works.mockImplementation(answer);
  expect(await takeFurther()).toEqual(further);
});
