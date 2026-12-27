import React from 'react';
import { Alert, AppState, Linking, NativeModules } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import * as Sqlite from '@op-engineering/op-sqlite';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import type { WalletSnapshot } from '@beignet/wallet-core';
import App from '../App';
import { Scanner } from '../src/components/Scanner';
import * as Embedded from '../src/embedded/client';
import { LockScreen } from '../src/scenes/phases/Locked';
import type { ControllerProfile } from '../src/services/controllerSelection';
import {
  loadControllerSnapshot,
  saveControllerSnapshot,
} from '../src/services/controllerSnapshot';
import * as Transport from '../src/services/controllerTransport';
import { controllerScope } from '../src/services/controllerWallet';
import { defaultPreferences } from '../src/services/networks';
import { Canvas } from '../src/stage/Canvas';

/**
 * A phone paired with several wallets on an Umbrel. Settings opens any of
 * them in one tap, from the phone's own wallet and from each other, and
 * pairs another from either. The secure store, the phone's wallet and the
 * Umbrels are fakes; everything between them is the app.
 */

const FIRST = 'com.chicory.wallet.location';
const FURTHER = 'com.chicory.wallet.pairings';
const SESSION = 'com.beignet.wallet.last-session';
const LOCK = 'com.beignet.wallet.lock';
const GUARD = 'com.beignet.wallet.lock-guard';
const SCAN = 'Scan Umbrel pairing code';
const PHONE = 'Use wallet on this phone';
const FORGET = 'Forget pairing';

const paired = (letter: string, name: string): ControllerProfile => ({
  host: 'a'.repeat(64),
  relay: 'https://relay.example',
  addresses: [],
  walletId: 'wallet-' + letter,
  network: 'regtest',
  name,
  deviceSecret: letter.repeat(43) + '=',
  notes: { file: letter.repeat(43), key: letter.repeat(43) + '=' },
});
const kitchen = paired('K', 'Kitchen');
const savings = paired('S', 'Savings');
const travel = paired('T', 'Travel');
const names = new Map(
  [kitchen, savings, travel].map(p => [p.walletId, p.name]),
);

/** The code an Umbrel shows for the wallet of `p`. */
const codeOf = (p: ControllerProfile) =>
  `chicory://pair?v=1&host=${p.host}&relay=${encodeURIComponent(p.relay)}` +
  `&wallet=${p.walletId}&network=${p.network}&invite=${'A'.repeat(43)}` +
  `&expires=${Date.now() + 60000}`;

let records: Map<string, string>;
/** A connection the app made to an Umbrel, and what it asked there. */
interface Connection {
  key: string;
  asked: string[];
  closed: boolean;
}
let connections: Connection[];
/** The keys Umbrel has approved, and who waits to hear of one. */
let approved: Set<string>;
let waiting: Map<string, () => void>;
/** Who hears of a payment link, and of the app coming and going. */
let links: Set<unknown>;
let states: Set<(state: string) => void>;
let demo: WalletSnapshot;
let tree: ReactTestRenderer | undefined;
let alert: jest.SpyInstance;
let restore: (() => void)[];

/** What the store holds: which wallet is open, and the pairings. */
function put(
  mode: 'phone' | 'umbrel',
  [first, ...further]: ControllerProfile[],
  open?: ControllerProfile,
) {
  records.set(FIRST, JSON.stringify({ mode, profile: first }));
  if (further.length)
    records.set(
      FURTHER,
      JSON.stringify({
        open: open && controllerScope(open),
        pairings: further,
      }),
    );
}
const read = (service: string) => JSON.parse(records.get(service)!);

async function launch() {
  if (tree) await act(async () => tree!.unmount());
  await act(async () => {
    tree = create(<App />);
  });
}
const button = (label: string) =>
  tree!.root
    .findAllByProps({ accessibilityLabel: label })
    .find(node => typeof node.props.onPress === 'function');
const tap = (label: string) =>
  act(async () => {
    button(label)!.props.onPress();
  });
/** The wallet that is on screen, by its ID. */
const wallet = () =>
  tree!.root.findAllByType(Canvas).map(at => at.props.snapshot.wallet.id);
/** What Settings says about wallets on an Umbrel, top to bottom. */
const rows = () => [
  ...new Set(
    tree!.root
      .findAll(
        node =>
          typeof node.props.onPress === 'function' &&
          (/^Open /.test(node.props.accessibilityLabel) ||
            [SCAN, PHONE, FORGET].includes(node.props.accessibilityLabel)),
      )
      .map(node => node.props.accessibilityLabel),
  ),
];
const cameras = () => tree!.root.findAllByType(Scanner);
const point = (code: string) =>
  act(async () => {
    cameras()[0].props.onDetected(code, 'camera');
  });
const approve = (key: string) =>
  act(async () => {
    approved.add(key);
    waiting.get(key)?.();
  });
const move = (state: 'background' | 'active') =>
  act(async () => {
    for (const heard of [...states]) heard(state);
  });
/** Leaves the app for a minute, which locks it until `unlock`. */
async function lock() {
  records.delete(GUARD);
  await move('background');
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 60000);
  await move('active');
  clock.mockRestore();
}
const unlock = () =>
  act(async () => {
    records.set(GUARD, 'guard');
    await tree!.root.findByType(LockScreen).props.onUnlock();
  });

/** The phone's notices, turned on for no wallet. */
function notices() {
  const bridge = {
    read: jest.fn(async (_scope: string) => ({
      enabled: false,
      removePending: false,
    })),
    resume: jest.fn(async () => {}),
    disable: jest.fn(async () => {}),
    acknowledge: jest.fn(async () => {}),
  };
  NativeModules.ChicoryReceiptAlerts = bridge;
  return bridge;
}

beforeEach(async () => {
  records = new Map([
    [
      SESSION,
      JSON.stringify({
        mode: 'device',
        network: 'mainnet',
        walletId: 'phone',
        locked: false,
      }),
    ],
  ]);
  connections = [];
  approved = new Set([kitchen, savings, travel].map(p => p.deviceSecret));
  waiting = new Map();
  links = new Set();
  states = new Set();
  tree = undefined;
  jest
    .mocked(Keychain.getGenericPassword)
    .mockReset()
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : false,
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockReset()
    .mockImplementation(async (_user, value, options) => {
      records.set(options!.service!, value);
      return { service: options!.service! } as never;
    });
  jest
    .mocked(Keychain.resetGenericPassword)
    .mockReset()
    .mockImplementation(async options => records.delete(options!.service!));

  demo = await new DemoWalletClient().snapshot();
  const local = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  const own = {
    ...demo.wallet,
    id: 'phone',
    network: 'mainnet' as const,
    name: 'Phone wallet',
  };
  local.listWallets = jest.fn().mockResolvedValue([own]);
  local.startWallet = jest.fn().mockResolvedValue(undefined);
  local.snapshot = jest.fn().mockResolvedValue({ ...demo, wallet: own });

  const connect = (target: { deviceSecret: string }) => {
    const made: Connection = {
      key: target.deviceSecret,
      asked: [],
      closed: false,
    };
    connections.push(made);
    const grant = (walletId: string) => ({
      walletId,
      name: names.get(walletId),
      network: 'regtest',
      state: 'approved',
      permissions: { spend: true },
    });
    return {
      request: async (p: { op: string; walletId: string }) => {
        made.asked.push(p.op);
        if (p.op === 'claim') return { pending: true, code: '086429' };
        if (p.op === 'status')
          return approved.has(made.key)
            ? grant(p.walletId)
            : new Promise(resolve => {
                waiting.set(made.key, () => resolve(grant(p.walletId)));
              });
        return {
          ...demo,
          wallet: {
            ...demo.wallet,
            id: p.walletId,
            name: names.get(p.walletId),
            network: 'regtest',
          },
        };
      },
      close: async () => {
        made.closed = true;
      },
    };
  };
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const spies = [
    alert,
    jest.spyOn(Embedded, 'openDeviceWallet').mockResolvedValue(local),
    jest
      .spyOn(Embedded, 'loadDevicePreferences')
      .mockResolvedValue(defaultPreferences()),
    jest
      .spyOn(Transport, 'createControllerTransport')
      .mockImplementation(connect as never),
    jest.spyOn(Linking, 'addEventListener').mockImplementation((_, heard) => {
      links.add(heard);
      return { remove: () => links.delete(heard) } as never;
    }),
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((event, heard) => {
        if (event === 'change') states.add(heard as never);
        return { remove: () => states.delete(heard as never) } as never;
      }),
  ];
  restore = spies.map(spy => () => spy.mockRestore());
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  for (const undo of restore) undo();
  delete NativeModules.ChicoryReceiptAlerts;
});

test("one tap opens any paired wallet, from the phone's own and from each other", async () => {
  put('phone', [kitchen, savings, travel]);
  await launch();
  expect(wallet()).toEqual(['phone']);
  await tap('Settings');
  expect(rows()).toEqual(['Open Kitchen', 'Open Savings', 'Open Travel', SCAN]);
  await tap('Open Travel');
  expect(wallet()).toEqual([travel.walletId]);

  await tap('Settings');
  expect(rows()).toEqual([PHONE, 'Open Kitchen', 'Open Savings', SCAN, FORGET]);
  await tap('Open Savings');
  expect(wallet()).toEqual([savings.walletId]);
  // Each is reached with its own key, and the one left is let go.
  expect(connections.map(({ key, closed }) => [key, closed])).toEqual([
    [travel.deviceSecret, true],
    [savings.deviceSecret, false],
  ]);

  // It is the one the next launch opens, and it opens no other on its way.
  connections = [];
  await launch();
  expect(wallet()).toEqual([savings.walletId]);
  expect(connections.map(({ key }) => key)).toEqual([savings.deviceSecret]);

  // The one an older app knows opens too, and then the phone's own.
  await tap('Settings');
  await tap('Open Kitchen');
  expect(wallet()).toEqual([kitchen.walletId]);
  await tap('Settings');
  expect(rows()).toEqual([PHONE, 'Open Savings', 'Open Travel', SCAN, FORGET]);
  await tap(PHONE);
  expect(wallet()).toEqual(['phone']);
  expect(alert).not.toHaveBeenCalled();
});

test('a lone pairing keeps the words of its row, and another can be scanned beside it', async () => {
  put('phone', [kitchen]);
  await launch();
  await tap('Settings');
  expect(rows()).toEqual(['Open paired Umbrel wallet', SCAN]);
  await tap('Open paired Umbrel wallet');
  expect(wallet()).toEqual([kitchen.walletId]);
  await tap('Settings');
  expect(rows()).toEqual([PHONE, SCAN, FORGET]);
  expect(records.has(FURTHER)).toBe(false);
});

test('first-run network setup offers the same rows', async () => {
  put('phone', [kitchen, savings]);
  jest
    .mocked(Embedded.loadDevicePreferences)
    .mockRejectedValue(new Error('Network settings unavailable'));
  records.delete(SESSION);
  await launch();
  await tap('Network settings');
  expect(rows()).toEqual(['Open Kitchen', 'Open Savings', SCAN]);
  await tap('Open Savings');
  expect(wallet()).toEqual([savings.walletId]);
});

describe('a scan from a paired wallet', () => {
  const made = 'N'.repeat(43) + '=';
  beforeEach(() => {
    const key = jest
      .spyOn(Transport, 'generateControllerKey')
      .mockReturnValue(made);
    restore.push(() => key.mockRestore());
  });

  test('is drawn over it, and pairs and opens the wallet of the code', async () => {
    put('umbrel', [kitchen]);
    await launch();
    expect(links.size).toBe(1);
    await tap('Settings');
    await tap(SCAN);
    expect(cameras()[0].props.purpose).toBe('controller');
    // The wallet stays where it is, and no payment link opens under the scan.
    expect(wallet()).toEqual([kitchen.walletId]);
    expect(links.size).toBe(0);
    await act(async () => cameras()[0].props.onCancel());
    expect(cameras()).toHaveLength(0);
    expect(links.size).toBe(1);
    expect(rows()).toEqual([PHONE, SCAN, FORGET]);
    expect(connections).toHaveLength(1);

    const before = records.get(FIRST);
    await tap(SCAN);
    await point(codeOf(savings));
    expect(wallet()).toEqual([kitchen.walletId]);
    await approve(made);
    expect(wallet()).toEqual([savings.walletId]);
    // An older app goes on opening the wallet it knows.
    expect(records.get(FIRST)).toBe(before);
    expect(read(FURTHER)).toEqual({
      open: controllerScope(savings),
      pairings: [
        {
          ...savings,
          deviceSecret: made,
          notes: { file: 'N'.repeat(43), key: made },
        },
      ],
    });
    await tap('Settings');
    expect(rows()).toEqual([PHONE, 'Open Kitchen', SCAN, FORGET]);
  });

  test('waits behind the lock, and goes on with the same key', async () => {
    records.set(LOCK, 'on');
    records.set(GUARD, 'guard');
    put('umbrel', [kitchen]);
    await launch();
    await tap('Settings');
    await tap(SCAN);
    expect(cameras()).toHaveLength(1);

    // Locked, the camera is off and the paired wallet is not drawn.
    await lock();
    expect(tree!.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(cameras()).toHaveLength(0);
    expect(wallet()).toEqual([]);
    expect(connections.every(({ closed }) => closed)).toBe(true);
    await unlock();
    expect(cameras()).toHaveLength(1);
    expect(wallet()).toEqual([kitchen.walletId]);

    await point(codeOf(savings));
    const claims = () =>
      connections.filter(({ key }) => key === made).flatMap(at => at.asked);
    expect(claims()).toEqual(['claim', 'status']);
    await lock();
    expect(wallet()).toEqual([]);
    expect(connections.every(({ closed }) => closed)).toBe(true);
    // Approved on Umbrel meanwhile, it is read and saved after the unlock.
    await approve(made);
    expect(records.has(FURTHER)).toBe(false);
    await unlock();
    expect(claims()).toEqual(['claim', 'status', 'status', 'status', 'wallet']);
    expect(wallet()).toEqual([savings.walletId]);
    expect(tree!.root.findAllByType(LockScreen)).toHaveLength(0);
  });

  test('of the wallet that is open replaces its key, keeps its notes and starts it afresh', async () => {
    put('umbrel', [kitchen, savings], savings);
    await saveControllerSnapshot(savings, {
      ...demo,
      demo: false,
      wallet: { ...demo.wallet, id: savings.walletId, network: 'regtest' },
    });
    expect(await loadControllerSnapshot(savings)).not.toBeNull();
    await launch();
    const [before] = tree!.root.findAllByType(Canvas);
    await tap('Settings');
    await tap(SCAN);
    await point(codeOf(savings));
    // Nothing the new key has not read is shown for it.
    const saves = jest.mocked(Keychain.setGenericPassword).mock.calls.length;
    await approve(made);
    expect(wallet()).toEqual([savings.walletId]);
    expect(tree!.root.findAllByType(Canvas)[0]).not.toBe(before);
    expect(read(FURTHER).pairings).toEqual([
      { ...savings, deviceSecret: made },
    ]);
    expect(connections.filter(({ closed }) => !closed)).toMatchObject([
      { key: made },
    ]);
    const cleared = jest
      .mocked(Keychain.resetGenericPassword)
      .mock.invocationCallOrder.at(-1)!;
    const kept = jest.mocked(Keychain.setGenericPassword).mock;
    const saved = kept.calls.findIndex(
      ([user], index) => index >= saves && user === 'wallet-pairings',
    );
    expect(cleared).toBeLessThan(kept.invocationCallOrder[saved]);
    await tap('Settings');
    expect(rows()).toEqual([PHONE, 'Open Kitchen', SCAN, FORGET]);
  });

  test.each([
    ["the phone's own wallet", 'phone'],
    ['a paired wallet', 'umbrel'],
  ] as const)(
    'with five paired, from %s, says so before the camera opens',
    async (_name, mode) => {
      const five = [
        kitchen,
        savings,
        travel,
        paired('X', 'Fourth'),
        paired('Y', 'Fifth'),
      ];
      put(mode, five);
      await launch();
      await tap('Settings');
      await tap(SCAN);
      expect(cameras()).toHaveLength(0);
      expect(alert.mock.calls).toEqual([
        [
          'Could not pair with Umbrel',
          'This phone is paired with five wallets, the most it can hold. Forget one of them first.',
        ],
      ]);
    },
  );
});

test('a pairing that could not be opened is kept, listed and opens later', async () => {
  const key = jest
    .spyOn(Transport, 'generateControllerKey')
    .mockReturnValue(savings.deviceSecret);
  restore.push(() => key.mockRestore());
  put('phone', [kitchen]);
  await launch();
  await tap('Settings');
  await tap(SCAN);
  // The new pairing is saved, and then the store fails to open it.
  const save = jest.mocked(Keychain.setGenericPassword);
  const works = save.getMockImplementation()!;
  save.mockImplementationOnce(works).mockResolvedValueOnce(false);
  await point(codeOf(savings));
  expect(button('Retry saving pairing')).toBeDefined();
  await tap('Cancel');
  expect(wallet()).toEqual(['phone']);
  expect(rows()).toEqual(['Open Kitchen', 'Open Savings', SCAN]);
  await tap('Open Savings');
  expect(wallet()).toEqual([savings.walletId]);
});

/** Forgets the paired wallet that is open, from its Settings. */
async function forget() {
  await tap(FORGET);
  await act(async () =>
    alert.mock
      .lastCall![2].find(
        (choice: { text: string }) => choice.text === 'Forget on phone',
      )
      .onPress(),
  );
}

test('forgetting that stops halfway stays where it was with its reason, and is done on the next try', async () => {
  put('umbrel', [kitchen, savings, travel], savings);
  await launch();
  await tap('Settings');
  const [canvas] = tree!.root.findAllByType(Canvas);
  const save = jest.mocked(Keychain.setGenericPassword);
  const works = save.getMockImplementation()!;
  // The pairing is gone, and then the store fails to open the phone's wallet.
  save.mockImplementationOnce(works).mockResolvedValueOnce(false);
  await forget();
  expect(read(FURTHER)).toEqual({ pairings: [travel] });
  expect(tree!.root.findAllByType(Canvas)).toEqual([canvas]);
  expect(
    tree!.root.findAll(
      node =>
        node.props.children ===
        'Could not save the wallet location on this phone.',
    ),
  ).not.toEqual([]);
  expect(rows()).toEqual([PHONE, 'Open Kitchen', 'Open Travel', SCAN, FORGET]);
  await forget();
  expect(wallet()).toEqual(['phone']);
  await tap('Settings');
  expect(rows()).toEqual(['Open Kitchen', 'Open Travel', SCAN]);
});

test('forgetting the first of three removes what is its own, and the others stay', async () => {
  put('umbrel', [kitchen, savings, travel]);
  const overview = (p: ControllerProfile) => ({
    ...demo,
    demo: false,
    wallet: { ...demo.wallet, id: p.walletId, network: p.network },
  });
  for (const p of [kitchen, savings, travel])
    await saveControllerSnapshot(p, overview(p));
  const { disable } = notices();
  const erased: string[] = [];
  const files = jest.mocked(Sqlite.open);
  const none = files.getMockImplementation();
  restore.push(() => files.mockImplementation(none));
  files.mockImplementation((({ name }: { name: string }) => ({
    delete: () => erased.push(name),
    close: () => {},
    executeSync: () => {
      throw new Error('No encrypted storage in this test.');
    },
  })) as never);
  await launch();
  await tap('Settings');
  await forget();
  expect(wallet()).toEqual(['phone']);
  expect(read(FIRST)).toEqual({ mode: 'phone', profile: savings });
  expect(read(FURTHER)).toEqual({ pairings: [travel] });
  expect(await loadControllerSnapshot(kitchen)).toBeNull();
  expect(await loadControllerSnapshot(savings)).not.toBeNull();
  expect(await loadControllerSnapshot(travel)).not.toBeNull();
  expect(disable.mock.calls).toEqual([[controllerScope(kitchen), false]]);
  expect(erased).toEqual([
    `chicory-controller-notes-${kitchen.notes!.file}.sqlite`,
  ]);
  await tap('Settings');
  expect(rows()).toEqual(['Open Savings', 'Open Travel', SCAN]);
  await tap('Open Travel');
  expect(wallet()).toEqual([travel.walletId]);
});

test('a notice tapped for a wallet that is not open is dropped, whichever it is of', async () => {
  const bridge = notices();
  /** Whose notices were read, which takes a tap that waits there. */
  const taken = () => {
    const scopes = bridge.read.mock.calls.map(([scope]) => scope);
    bridge.read.mockClear();
    return [kitchen, savings, travel]
      .filter(p => scopes.includes(controllerScope(p)))
      .map(p => p.name);
  };
  put('phone', [kitchen, savings, travel]);
  await launch();
  expect(taken()).toEqual(['Kitchen', 'Savings', 'Travel']);

  // In a paired wallet its own notice is not: it waits for the wallet, which
  // here is not answered yet, and opens its Activity.
  approved.delete(savings.deviceSecret);
  await tap('Settings');
  await tap('Open Savings');
  expect(taken()).toEqual(['Kitchen', 'Travel']);
  await move('active');
  expect(taken()).toEqual(['Kitchen', 'Travel']);
  await approve(savings.deviceSecret);
  expect(taken()).toEqual(['Savings']);
});

describe('the second entry at launch', () => {
  /** Holds back what the store says of `service` until it is let go. */
  function hold(service: string) {
    const store = jest.mocked(Keychain.getGenericPassword);
    const works = store.getMockImplementation()!;
    let go!: () => void;
    const held = new Promise<void>(resolve => {
      go = resolve;
    });
    store.mockImplementation(async options => {
      if (options!.service === service) await held;
      return works(options);
    });
    return () => act(async () => go());
  }
  const asked = (service: string) =>
    jest
      .mocked(Keychain.getGenericPassword)
      .mock.calls.filter(([options]) => options!.service === service).length;

  test('is not read by a phone with no pairing', async () => {
    await launch();
    expect(wallet()).toEqual(['phone']);
    await tap('Settings');
    expect(rows()).toEqual([SCAN]);
    expect(asked(FIRST)).toBe(1);
    expect(asked(FURTHER)).toBe(0);
  });

  test("does not keep the phone's own wallet waiting", async () => {
    put('phone', [kitchen, savings]);
    const go = hold(FURTHER);
    await launch();
    expect(wallet()).toEqual(['phone']);
    const [canvas] = tree!.root.findAllByType(Canvas);
    await go();
    expect(tree!.root.findAllByType(Canvas)).toEqual([canvas]);
    await tap('Settings');
    expect(rows()).toEqual(['Open Kitchen', 'Open Savings', SCAN]);
  });

  test('read after a pairing was made does not undo it', async () => {
    put('phone', [kitchen, savings]);
    const before = records.get(FURTHER);
    const key = jest
      .spyOn(Transport, 'generateControllerKey')
      .mockReturnValue(travel.deviceSecret);
    restore.push(() => key.mockRestore());
    // The first read is answered as the pairing's last write is.
    const store = jest.mocked(Keychain.getGenericPassword);
    const reads = store.getMockImplementation()!;
    let answer: ((held: unknown) => void) | undefined;
    store.mockImplementation(async options =>
      options!.service === FURTHER && !answer
        ? (new Promise(resolve => {
            answer = resolve;
          }) as never)
        : reads(options),
    );
    const save = jest.mocked(Keychain.setGenericPassword);
    const writes = save.getMockImplementation()!;
    save.mockImplementation(async (user, value, options) => {
      const done = await writes(user, value, options);
      if (options!.service === FIRST) answer!({ password: before });
      return done;
    });
    await launch();
    await tap('Settings');
    await tap(SCAN);
    await point(codeOf(travel));
    expect(wallet()).toEqual([travel.walletId]);
    await tap('Settings');
    await tap('Open Savings');
    expect(read(FURTHER)).toEqual({
      open: controllerScope(savings),
      pairings: [savings, travel],
    });
  });

  test('says which paired wallet to open, and none is reached before', async () => {
    put('umbrel', [kitchen, savings], savings);
    const go = hold(FURTHER);
    await launch();
    expect(connections).toEqual([]);
    await go();
    expect(wallet()).toEqual([savings.walletId]);
    expect(connections.map(({ key }) => key)).toEqual([savings.deviceSecret]);
  });

  test.each([
    ['holds nothing that can be used', async () => ({ password: 'not json' })],
    [
      'cannot be read',
      async () => {
        throw new Error('The store failed.');
      },
    ],
  ])('never keeps the app from opening when it %s', async (_name, answer) => {
    put('umbrel', [kitchen, savings], savings);
    const before = records.get(FURTHER);
    const store = jest.mocked(Keychain.getGenericPassword);
    const works = store.getMockImplementation()!;
    store.mockImplementation(async options =>
      options!.service === FURTHER ? (answer() as never) : works(options),
    );
    await launch();
    expect(wallet()).toEqual([kitchen.walletId]);
    await tap('Settings');
    await tap(PHONE);
    await tap('Settings');
    expect(rows()).toEqual(['Open paired Umbrel wallet', SCAN]);
    await tap('Open paired Umbrel wallet');
    expect(wallet()).toEqual([kitchen.walletId]);
    expect(records.get(FURTHER)).toBe(before);
    expect(alert).not.toHaveBeenCalled();
  });

  test('outlives a first entry that cannot be read', async () => {
    put('umbrel', [kitchen, savings, travel]);
    records.set(FIRST, 'not json');
    await launch();
    await tap('Settings');
    await act(async () =>
      alert.mock.calls[0][2]
        .find((choice: { text: string }) => choice.text === PHONE)
        .onPress(),
    );
    expect(wallet()).toEqual(['phone']);
    await tap('Settings');
    expect(rows()).toEqual(['Open Savings', 'Open Travel', SCAN]);
  });
});
