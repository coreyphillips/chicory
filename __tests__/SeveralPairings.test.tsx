import React from 'react';
import {
  Alert,
  AppState,
  Dimensions,
  Linking,
  NativeModules,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import * as Sqlite from '@op-engineering/op-sqlite';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import type { WalletSnapshot } from '@beignet/wallet-core';
import App from '../App';
import { Scanner } from '../src/components/Scanner';
import * as Embedded from '../src/embedded/client';
import { copy } from '../src/design/copy';
import {
  MAX_SCALE,
  cellsFor,
  heroSize,
  unitScaleFor,
} from '../src/glyphs/Odometer';
import { miniWidth } from '../src/scenes/home/motion';
import { StatusRow } from '../src/scenes/home/StatusRow';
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
import { HERO_MINI } from '../src/stage/layout';
import { space, unitAffixes } from '../src/theme';
import type { Unit } from '../src/theme';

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

/**
 * How wide the row's word and the balance are in the systems' own faces, in
 * ems, as measured: "Umbrel", a light figure, and the two units after figures,
 * which take more room than the bitcoin sign before them.
 */
const ROBOTO = { umbrel: 3.19, figure: 0.555, sats: 1.91, btc: 1.87 };
const SAN_FRANCISCO = { umbrel: 3.35, figure: 0.608, sats: 1.96, btc: 1.97 };
/** Of the pages tried here, the one that is an iPhone's is 390 across. */
const faceOn = (width: number) => (width === 390 ? SAN_FRANCISCO : ROBOTO);
/** The least an l and a figure leave clear inside their boxes, in points. */
const CLEAR_INSIDE = 1.5;

/** How wide the balance is in the row, set as the odometer sets it. */
function strip(sats: number, unit: Unit, width: number, scale: number) {
  const face = faceOn(width);
  const cells = cellsFor(sats, unit);
  const marks = cells.filter(({ kind }) => kind === 'mark').length;
  const figures = cells.length - marks;
  const { suffix } = unitAffixes(unit);
  const room = width - 2 * space.xl;
  const size = heroSize(figures, marks, suffix, room, scale);
  const set = figures * (face.figure - 1.5 / 64) + marks * 0.3;
  const after = face[unit] * 15 * unitScaleFor(HERO_MINI, size);
  return HERO_MINI * ((set * size + after) * scale + 6);
}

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
/** The keys whose Umbrel cannot be reached, and whether the rest may spend. */
let offline: Set<string>;
let spends: boolean;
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
/** What Home's status row says of the wallet that is open. */
const labels = () =>
  tree!.root
    .findByType(StatusRow)
    .findAllByType(Text)
    .map(node => node.props);
const said = () => labels().map(props => props.children);
/** What a screen reader says for it. */
const heard = () =>
  labels().map(props => props.accessibilityLabel ?? props.children);
/** The mark before it, and the words of the mark. */
const mark = () => button(copy.home.refresh)!.props;
const words = () => mark().accessibilityValue.text;
/** Where the label starts, and where it has to end, if anywhere. */
const place = () => {
  const [row, identity] = tree!.root
    .findByType(StatusRow)
    .findAllByType(View)
    .map(node => StyleSheet.flatten(node.props.style));
  const from = Number(row.paddingLeft);
  const { width } = StyleSheet.flatten(mark().style);
  return {
    starts: from + Number(width) + Number(identity.gap),
    ends: identity.maxWidth && from + Number(identity.maxWidth),
  };
};
/** Opens a payment's detail, from Activity. */
const openPayment = () =>
  act(async () => {
    tree!.root
      .findAllByProps({ accessibilityHint: copy.activity.rowHint })
      .find(node => typeof node.props.onPress === 'function')!
      .props.onPress();
  });
/** The scene the row is drawn over. */
const shown = () => tree!.root.findByType(StatusRow).props.shown;
/** A page `width` points across, with the phone's text at `fontScale`. */
const page = (width: number, fontScale: number) =>
  act(async () => {
    const window = { ...Dimensions.get('window'), width, fontScale };
    Dimensions.set({ window, screen: window });
  });
/**
 * Tries `check` where the balance rests in the row, on four pages and at
 * three text sizes. Everywhere else the label is what it was.
 */
async function beside(check: (width: number, text: number) => void) {
  const home = said();
  expect(place().ends).toBeUndefined();
  for (const [scene, open] of [
    ['activity', () => tap('Activity')],
    ['detail', openPayment],
  ] as const) {
    await open();
    expect(shown()).toBe(scene);
    for (const width of [411, 390, 360, 320])
      for (const text of [1, 1.3, 2]) {
        await page(width, text);
        check(width, text);
      }
  }
  await tap('Close');
  await tap('Close');
  // Receive leaves the balance a band of its own.
  for (const scene of ['home', 'receive']) {
    if (scene === 'receive') await tap('Receive');
    expect(shown()).toBe(scene);
    expect(said()).toEqual(home);
    expect(heard()).toEqual(home);
    expect(labels()[0].maxFontSizeMultiplier).toBeUndefined();
    expect(place().ends).toBeUndefined();
  }
}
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
/** Taps `text` in the alert that came last. */
const choose = (text: string) =>
  act(async () =>
    alert.mock
      .lastCall![2].find((choice: { text: string }) => choice.text === text)
      .onPress(),
  );
/** Title and text of each alert there was. */
const alerts = () => alert.mock.calls.map(call => call.slice(0, 2));

/** Has the store fail to read the second entry, `times` times or until told. */
function unread(times = Infinity) {
  let left = times;
  const store = jest.mocked(Keychain.getGenericPassword);
  const works = store.getMockImplementation()!;
  store.mockImplementation(async options => {
    if (options!.service !== FURTHER || left <= 0) return works(options);
    left -= 1;
    throw new Error('The store failed.');
  });
  return () => {
    left = 0;
  };
}
/** Has it refuse the next `times` writes of `service`, which can take it. */
function refuse(service: string, takes = false, times = 1) {
  let left = times;
  const save = jest.mocked(Keychain.setGenericPassword);
  const works = save.getMockImplementation()!;
  save.mockImplementation(async (user, value, options) => {
    if (options!.service !== service) return works(user, value, options);
    left -= 1;
    if (!left) save.mockImplementation(works);
    // An iPhone replaces an entry by deleting it and adding the new one.
    if (takes) records.delete(service);
    return false;
  });
}
const asked = (service: string) =>
  jest
    .mocked(Keychain.getGenericPassword)
    .mock.calls.filter(([options]) => options!.service === service).length;
/** The overview of a wallet that the phone keeps between launches. */
const overview = (p: ControllerProfile): WalletSnapshot => ({
  ...demo,
  demo: false,
  wallet: { ...demo.wallet, id: p.walletId, network: p.network },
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
  offline = new Set();
  spends = true;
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
      permissions: { spend: spends },
    });
    return {
      request: async (p: { op: string; walletId: string }) => {
        made.asked.push(p.op);
        if (offline.has(made.key)) throw new Error('Umbrel is offline.');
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

test.each<[string, ControllerProfile[], string]>([
  ['one pairing', [kitchen], 'Umbrel'],
  ['several', [kitchen, savings], 'Kitchen'],
  [
    'several of one name',
    [kitchen, { ...savings, name: 'Kitchen' }],
    'Kitchen · regtest · wallet-K',
  ],
])('Home says which wallet is open, with %s', async (_name, list, name) => {
  put('umbrel', list);
  await saveControllerSnapshot(kitchen, overview(kitchen));
  approved.delete(kitchen.deviceSecret);
  await launch();
  const lone = list.length === 1;
  /** Home says `label`, and Activity no more of it than the name. */
  const says = async (label: string) => {
    expect(said()).toEqual([label]);
    expect(place().ends).toBeUndefined();
    await tap('Activity');
    expect(said()).toEqual([name]);
    // A lone "Umbrel" is whole however it is, and a screen reader says how.
    expect(place().ends === undefined).toBe(lone);
    expect(heard()).toEqual([lone ? label : name]);
    await tap('Close');
  };
  await says(`Connecting to ${name}`);
  await approve(kitchen.deviceSecret);
  await says(name);
  const again = async () => {
    await move('background');
    await move('active');
  };
  offline.add(kitchen.deviceSecret);
  await again();
  await says(`${name} offline`);
  offline.clear();
  spends = false;
  await again();
  await says(`${name} · View and receive`);
  await tap('Settings');
  await tap(PHONE);
  expect(said()).toEqual([]);
  // Of several, the row that opens it says the same.
  await tap('Settings');
  expect(rows()[0]).toBe(
    list.length > 1 ? `Open ${name}` : 'Open paired Umbrel wallet',
  );
});

describe('where the balance rests in its row', () => {
  beforeEach(() => {
    const window = Dimensions.get('window');
    restore.push(() => Dimensions.set({ window, screen: window }));
    spends = false;
  });

  test('the name of one of several is cut before it', async () => {
    put('umbrel', [kitchen, savings]);
    await launch();
    expect(said()).toEqual(['Kitchen · View and receive']);
    await beside(width => {
      expect(said()).toEqual(['Kitchen']);
      expect(place().ends).toBeLessThan((width - miniWidth(width)) / 2);
      // Nor does large text make it larger than the balance beside it.
      expect(labels()[0].maxFontSizeMultiplier).toBe(MAX_SCALE.hero);
    });
  });

  test('a lone "Umbrel" is whole and clear of it, or left to the mark', async () => {
    put('umbrel', [kitchen]);
    await launch();
    const [home] = said();
    expect(home).toBe('Umbrel · View and receive');
    const health = words();
    await beside((width, text) => {
      expect(place().ends).toBeUndefined();
      if (width < 360) {
        expect(said()).toEqual([]);
        expect(words()).toBe(`${home}. ${health}`);
        return;
      }
      expect(said()).toEqual(['Umbrel']);
      expect(heard()).toEqual([home]);
      expect(words()).toBe(health);
      expect(labels()[0].maxFontSizeMultiplier).toBe(MAX_SCALE.hero);
      // Both grow as far as that, and the word is set at 14pt.
      const scale = Math.min(text, MAX_SCALE.hero);
      const face = faceOn(width);
      const ends = place().starts + face.umbrel * 14 * scale;
      for (const unit of ['sats', 'btc'] as const)
        for (let sats = 9; sats < 1e7; sats = sats * 10 + 9)
          expect(
            (width - strip(sats, unit, width, scale)) / 2 - ends,
          ).toBeGreaterThan(-CLEAR_INSIDE);
    });
  });
});

test('a second tap while a wallet is being opened says so, and opens nothing more', async () => {
  put('phone', [kitchen, savings, travel]);
  await launch();
  await tap('Settings');
  await act(async () => {
    const { onPress } = button('Open Savings')!.props;
    onPress();
    onPress();
  });
  expect(wallet()).toEqual([savings.walletId]);
  expect(connections.map(({ key }) => key)).toEqual([savings.deviceSecret]);
  expect(alerts()).toEqual([
    ['Could not open Umbrel wallet', 'A wallet change is already in progress.'],
  ]);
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

  describe('when the other pairings could not be read', () => {
    const claims = () => connections.filter(({ key }) => key === made);

    test('reads them again before the camera opens', async () => {
      put('phone', [kitchen, savings]);
      // At launch, and as Settings would list them.
      const mend = unread();
      await launch();
      await tap('Settings');
      expect(rows()).toEqual(['Open paired Umbrel wallet', SCAN]);
      mend();
      await tap(SCAN);
      expect(cameras()).toHaveLength(1);
      expect(alert).not.toHaveBeenCalled();
      expect(rows()).toEqual(['Open Kitchen', 'Open Savings', SCAN]);
      await point(codeOf(travel));
      await approve(made);
      expect(wallet()).toEqual([travel.walletId]);
      expect(read(FURTHER).pairings).toHaveLength(2);
    });

    test('and there are five, it says so then', async () => {
      const more = [paired('X', 'Fourth'), paired('Y', 'Fifth')];
      put('phone', [kitchen, savings, travel, ...more]);
      const mend = unread();
      await launch();
      await tap('Settings');
      mend();
      await tap(SCAN);
      expect(cameras()).toHaveLength(0);
      expect(alerts()).toEqual([
        [
          'Could not pair with Umbrel',
          'This phone is paired with five wallets, the most it can hold. Forget one of them first.',
        ],
      ]);
    });

    test('still cannot be, it asks, and nothing was approved for nothing', async () => {
      put('phone', [kitchen, savings]);
      const before = records.get(FURTHER);
      const mend = unread();
      await launch();
      await tap('Settings');
      await tap(SCAN);
      expect(cameras()).toHaveLength(0);
      const question = [
        'Could not pair with Umbrel',
        'The other paired wallets on this phone could not be read.',
      ];
      expect(alerts()).toEqual([question]);
      expect(
        alert.mock.lastCall![2].map((at: { text: string }) => at.text),
      ).toEqual(['Cancel', 'Try again', 'Forget them']);
      await choose('Try again');
      expect(alerts()).toEqual([question, question]);
      expect(cameras()).toHaveLength(0);

      // What forgetting them does is said before it is done.
      await choose('Forget them');
      expect(alerts().at(-1)).toEqual([
        'Forget the other pairings?',
        'The other pairings on this phone are forgotten, and nothing changes on Umbrel or in the wallets.',
      ]);
      expect(
        alert.mock.lastCall![2].map((at: { text: string }) => at.text),
      ).toEqual(['Cancel', 'Forget them']);
      expect(records.get(FURTHER)).toBe(before);
      expect(claims()).toEqual([]);

      await tap(SCAN);
      mend();
      await choose('Try again');
      expect(cameras()).toHaveLength(1);
      expect(rows()).toEqual(['Open Kitchen', 'Open Savings', SCAN]);
    });

    test.each([
      ["the phone's own wallet", 'phone'],
      ['a paired wallet', 'umbrel'],
    ] as const)(
      'never again, %s can forget them and go on to the scan',
      async (_name, mode) => {
        put(mode, [kitchen, savings]);
        // A key that is lost is made anew with the next write.
        const mend = unread();
        const save = jest.mocked(Keychain.setGenericPassword);
        const works = save.getMockImplementation()!;
        save.mockImplementation(async (user, value, options) => {
          if (options!.service === FURTHER) mend();
          return works(user, value, options);
        });
        await launch();
        await tap('Settings');
        await tap(SCAN);
        await choose('Forget them');
        await choose('Forget them');
        expect(cameras()).toHaveLength(1);
        expect(read(FURTHER)).toEqual({ pairings: [] });
        expect(read(FIRST)).toEqual({ mode, profile: kitchen });
        await point(codeOf(travel));
        await approve(made);
        expect(wallet()).toEqual([travel.walletId]);
        await tap('Settings');
        expect(rows()).toEqual([PHONE, 'Open Kitchen', SCAN, FORGET]);
      },
    );

    test('a refusal to forget them is said, and leaves them', async () => {
      put('phone', [kitchen, savings]);
      const before = records.get(FURTHER);
      unread();
      await launch();
      await tap('Settings');
      await tap(SCAN);
      refuse(FURTHER);
      await choose('Forget them');
      await choose('Forget them');
      expect(cameras()).toHaveLength(0);
      expect(alerts().at(-1)).toEqual([
        'Could not pair with Umbrel',
        'Could not save the paired wallets on this phone.',
      ]);
      expect(records.get(FURTHER)).toBe(before);
    });
  });

  test('of the wallet that is open replaces its key, keeps its notes and starts it afresh', async () => {
    put('umbrel', [kitchen, savings], savings);
    await saveControllerSnapshot(savings, overview(savings));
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
  await choose('Forget on phone');
}

test('forgetting that stops halfway stays where it was with its reason, and is done on the next try', async () => {
  put('umbrel', [kitchen, savings, travel], savings);
  await launch();
  await tap('Settings');
  const [canvas] = tree!.root.findAllByType(Canvas);
  // The phone's wallet is the open one, and then the pairing does not go.
  refuse(FURTHER);
  await forget();
  expect(read(FIRST)).toEqual({ mode: 'phone', profile: kitchen });
  expect(read(FURTHER).pairings).toEqual([savings, travel]);
  expect(tree!.root.findAllByType(Canvas)).toEqual([canvas]);
  expect(
    tree!.root.findAll(
      node =>
        node.props.children ===
        'Could not save the paired wallets on this phone.',
    ),
  ).not.toEqual([]);
  expect(rows()).toEqual([PHONE, 'Open Kitchen', 'Open Travel', SCAN, FORGET]);
  // A launch now opens no paired wallet, and none that nobody chose.
  await launch();
  expect(wallet()).toEqual(['phone']);
  await tap('Settings');
  expect(rows()).toEqual(['Open Kitchen', 'Open Savings', 'Open Travel', SCAN]);
  await tap('Open Savings');
  await tap('Settings');
  await forget();
  expect(wallet()).toEqual(['phone']);
  await tap('Settings');
  expect(rows()).toEqual(['Open Kitchen', 'Open Travel', SCAN]);
});

test.each([
  ['as it was', false],
  ['without the entry', true],
])(
  'a wallet whose pairing is forgotten closes, also when the others could not be saved, which leaves the store %s',
  async (_name, takes) => {
    put('umbrel', [kitchen, savings, travel]);
    await saveControllerSnapshot(kitchen, overview(kitchen));
    await launch();
    await tap('Settings');
    refuse(FURTHER, takes);
    await forget();
    expect(wallet()).toEqual(['phone']);
    expect(alerts().at(-1)).toEqual([
      'Pairing forgotten',
      'Could not save the paired wallets on this phone.',
    ]);
    // Nothing reaches it any more, or keeps its overview.
    expect(connections.every(({ closed }) => closed)).toBe(true);
    await move('background');
    await move('active');
    expect(await loadControllerSnapshot(kitchen)).toBeNull();
    await tap('Settings');
    expect(rows()).toEqual(['Open Savings', 'Open Travel', SCAN]);
    // The next change saves them.
    await tap('Open Savings');
    await launch();
    expect(wallet()).toEqual([savings.walletId]);
    await tap('Settings');
    expect(rows()).toEqual([PHONE, 'Open Travel', SCAN, FORGET]);
  },
);

test.each([
  [
    PHONE,
    FIRST,
    'Could not open phone wallet',
    'Could not save the wallet location on this phone.',
    'Open Savings',
    [savings.walletId],
    [PHONE, 'Open Kitchen', 'Open Travel', SCAN, FORGET],
  ],
  [
    'Open Savings',
    FURTHER,
    'Could not open Umbrel wallet',
    'Could not save the paired wallets on this phone.',
    PHONE,
    ['phone'],
    ['Open Kitchen', 'Open Savings', 'Open Travel', SCAN],
  ],
])(
  'after "%s" is refused, and takes %s with it, another change saves that too',
  async (first, service, title, reason, next, open, listed) => {
    put('umbrel', [kitchen, savings, travel]);
    await launch();
    await tap('Settings');
    refuse(service, true, 2);
    await tap(first);
    expect(alerts()).toEqual([[title, reason]]);
    expect(wallet()).toEqual([kitchen.walletId]);
    expect(records.has(service)).toBe(false);
    await tap(next);
    expect(wallet()).toEqual(open);
    await launch();
    expect(wallet()).toEqual(open);
    await tap('Settings');
    expect(rows()).toEqual(listed);
  },
);

test.each([
  [PHONE, FIRST],
  ['Open Travel', FURTHER],
])(
  'after "%s" is refused, and takes %s with it, a launch is as before',
  async (label, service) => {
    put('umbrel', [kitchen, savings, travel], savings);
    await launch();
    await tap('Settings');
    refuse(service, true);
    await tap(label);
    expect(alerts()).toHaveLength(1);
    await launch();
    expect(wallet()).toEqual([savings.walletId]);
    await tap('Settings');
    expect(rows()).toEqual([
      PHONE,
      'Open Kitchen',
      'Open Travel',
      SCAN,
      FORGET,
    ]);
  },
);

test('forgetting the first of three removes what is its own, and the others stay', async () => {
  put('umbrel', [kitchen, savings, travel]);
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
  /** What is said when Kitchen opens because it is the one that can be read. */
  const OPENED = [
    'Opened Kitchen',
    'Chicory could not read your other paired wallets, or which one was open last. Settings lists them once it can.',
  ];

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

  test('is asked again if it fails, and nothing has to be said', async () => {
    put('umbrel', [kitchen, savings, travel], savings);
    unread(1);
    await launch();
    expect(wallet()).toEqual([savings.walletId]);
    expect(alert).not.toHaveBeenCalled();
    await tap('Settings');
    expect(rows()).toEqual([
      PHONE,
      'Open Kitchen',
      'Open Travel',
      SCAN,
      FORGET,
    ]);
    expect(asked(FURTHER)).toBe(2);
  });

  test.each([
    ['holds no list of pairings', async () => ({ password: 'not json' })],
    [
      'cannot be read',
      async () => {
        throw new Error('The store failed.');
      },
    ],
  ])(
    'never keeps the app from opening when it %s, which is said',
    async (_name, answer) => {
      put('umbrel', [kitchen, savings], savings);
      const before = records.get(FURTHER);
      const store = jest.mocked(Keychain.getGenericPassword);
      const works = store.getMockImplementation()!;
      store.mockImplementation(async options =>
        options!.service === FURTHER ? (answer() as never) : works(options),
      );
      await launch();
      expect(wallet()).toEqual([kitchen.walletId]);
      expect(alert.mock.calls).toEqual([OPENED]);
      await tap('Settings');
      await tap(PHONE);
      expect(alert.mock.calls).toEqual([OPENED]);
      await tap('Settings');
      expect(rows()).toEqual(['Open paired Umbrel wallet', SCAN]);
      await tap('Open paired Umbrel wallet');
      expect(wallet()).toEqual([kitchen.walletId]);
      expect(alert.mock.calls).toEqual([OPENED, OPENED]);
      expect(records.get(FURTHER)).toBe(before);
    },
  );

  test('lists the others once it can be read, as the app comes back', async () => {
    put('umbrel', [kitchen, savings, travel], savings);
    const before = records.get(FURTHER);
    const mend = unread();
    await launch();
    await tap('Settings');
    expect(rows()).toEqual([PHONE, SCAN, FORGET]);
    const [canvas] = tree!.root.findAllByType(Canvas);
    mend();
    await move('background');
    await move('active');
    expect(rows()).toEqual([
      PHONE,
      'Open Savings',
      'Open Travel',
      SCAN,
      FORGET,
    ]);
    expect(said()).toEqual(['Kitchen']);
    // The wallet that is open stays, and what the owner chose last does too.
    expect(tree!.root.findAllByType(Canvas)).toEqual([canvas]);
    expect(records.get(FURTHER)).toBe(before);
    const reads = asked(FURTHER);
    await move('background');
    await move('active');
    expect(asked(FURTHER)).toBe(reads);
    await tap('Open Savings');
    expect(wallet()).toEqual([savings.walletId]);
    expect(alert.mock.calls).toEqual([OPENED]);
  });

  test('is not read by a locked app, and is once it is unlocked', async () => {
    records.set(LOCK, 'on');
    records.set(GUARD, 'guard');
    put('umbrel', [kitchen, savings]);
    const mend = unread();
    await launch();
    expect(alert.mock.calls).toEqual([OPENED]);
    mend();
    const reads = asked(FURTHER);
    await lock();
    expect(tree!.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(asked(FURTHER)).toBe(reads);
    await unlock();
    expect(asked(FURTHER)).toBe(reads + 1);
    await tap('Settings');
    expect(rows()).toEqual([PHONE, 'Open Savings', SCAN, FORGET]);
  });

  test('that could not be read while a wallet was opened still says which was open before', async () => {
    put('phone', [kitchen, savings], savings);
    const mend = unread();
    await launch();
    await tap('Settings');
    await tap('Open paired Umbrel wallet');
    expect(wallet()).toEqual([kitchen.walletId]);
    expect(alert.mock.calls).toEqual([OPENED]);
    mend();
    await launch();
    expect(wallet()).toEqual([savings.walletId]);
    expect(said()).toEqual(['Savings']);
    expect(alert.mock.calls).toEqual([OPENED]);
  });

  test('that is read while a wallet is being opened opens no other', async () => {
    put('phone', [kitchen, savings], savings);
    const mend = unread();
    await launch();
    await tap('Settings');
    const save = jest.mocked(Keychain.setGenericPassword);
    const works = save.getMockImplementation()!;
    let write = () => {};
    save.mockImplementationOnce(
      (...entry) =>
        new Promise(resolve => {
          write = () => resolve(works(...entry));
        }),
    );
    await tap('Open paired Umbrel wallet');
    mend();
    await move('active');
    await act(async () => write());
    expect(wallet()).toEqual([kitchen.walletId]);
    expect(alert.mock.calls).toEqual([OPENED]);
    await tap('Settings');
    expect(rows()).toEqual([PHONE, 'Open Savings', SCAN, FORGET]);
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

  test('and leaves that one as it is when going on without it is refused', async () => {
    put('umbrel', [kitchen, savings, travel]);
    records.set(FIRST, 'not json');
    await launch();
    await tap('Settings');
    refuse(FIRST);
    await choose(PHONE);
    expect(records.get(FIRST)).toBe('not json');
  });

  test('and is there for a retry, if its write was refused and took it', async () => {
    put('umbrel', [kitchen, savings, travel]);
    records.set(FIRST, 'not json');
    await launch();
    await tap('Settings');
    refuse(FURTHER, true);
    await choose(PHONE);
    await tap('Retry');
    expect(wallet()).toEqual(['phone']);
    await tap('Settings');
    expect(rows()).toEqual(['Open Savings', 'Open Travel', SCAN]);
  });
});
