import React from 'react';
import { AccessibilityInfo, BackHandler } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { assetMessage, refusalMessage } from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  Conversion,
  ConversionReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { closedBy } from '../src/holding';
import { forgetSpoken } from '../src/design/announce';
import { copy } from '../src/design/copy';
import { haptics } from '../src/design/haptics';
import { ControllerWallet } from '../src/screens/ControllerWallet';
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
import {
  activate,
  allText,
  find,
  holds,
  press,
  visibleText,
} from '../test-support/query';

/**
 * The switch of a paired wallet between bitcoin and an asset, from Settings,
 * against an Umbrel that a test moves on: what is asked of it and how often,
 * that no switch is started twice, and that what the phone says is true when a
 * reply is lost, the app is closed or another phone was first.
 */

const { holds: held, switching: words } = copy.settings;
const usdt = assetUnitOf();
const euro = assetUnitOf({
  assetId: hex(4_000, 32),
  name: 'Euro Test',
  ticker: 'EURX',
});
const SEE_USDT = words.see('USDT');
const SEE_BITCOIN = words.see('Bitcoin');
const TO_USDT = words.hold('USDT');
const TO_BITCOIN = words.hold('Bitcoin');

const profile: ControllerProfile = {
  host: 'a'.repeat(64),
  relay: 'https://relay.example',
  walletId: 'paired',
  name: 'Umbrel',
  network: 'regtest',
  deviceSecret: 'A'.repeat(43) + '=',
  notes: { file: 'switch-fixture', key: 'unused' },
};
const NOW = Date.parse('2026-06-06T12:00:00Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Between two reads of the wallet. */
const READ = 10 * SECOND;

const coded = (code: string, message = assetMessage(code)) =>
  Object.assign(new Error(message), { code });
const offline = () =>
  coded('CONTROLLER_OFFLINE', 'Cannot reach this Umbrel wallet.');

type Over = NonNullable<Parameters<typeof snapshotOf>[0]>;
const paired = (over: Over = {}) =>
  snapshotOf({
    ...over,
    wallet: { id: profile.walletId, network: profile.network, ...over.wallet },
  });
/** A paired wallet of 250,000 sats that can hold an asset. */
const inBitcoin = (assets: Over['assets'] = {}, activity: Activity[] = []) =>
  paired({
    activity,
    wallet: { assets: true },
    assets: { unit: null, conversion: null, assetsOnChain: [], ...assets },
  });
/** One of 1,745.80 USDT. */
const inUsdt = (assets: Over['assets'] = {}, activity: Activity[] = []) =>
  inBitcoin(
    { unit: usdt, assetBalance: assetBalanceOf(), ...assets },
    activity,
  );
/** The row of a switch in Activity. */
const rowOf = (conversion: Conversion) =>
  activityOf('transfer', conversion.phase === 'done' ? 'completed' : 'failed', {
    id: `switch:${conversion.id}`,
    conversion,
  });

const toUsdt = (over: Partial<ConversionReview> = {}): ConversionReview => ({
  id: hex(940, 32),
  to: usdt.assetId,
  gives: { unit: null, sats: 50_000 },
  getsAbout: { unit: usdt, units: '3210' },
  feeSats: 420,
  feeFromBalanceSats: 0,
  keepsSats: 5_000,
  receiveUnits: '90000',
  expiresAt: Date.now() + 2 * MINUTE,
  warnings: [],
  ...over,
});
const toBitcoin = (over: Partial<ConversionReview> = {}): ConversionReview => ({
  id: hex(941, 32),
  to: null,
  gives: { unit: usdt, units: '174580' },
  getsAbout: { unit: null, sats: 1_700_000 },
  feeSats: 420,
  feeFromBalanceSats: 0,
  expiresAt: Date.now() + 2 * MINUTE,
  warnings: [],
  ...over,
});

/** The Umbrel at the other end: what it holds, and what it answers. */
interface Umbrel {
  online: boolean;
  spend: boolean;
  /** By how much its clock is ahead of the phone's. */
  ahead: number;
  wallet: WalletSnapshot;
  offers: AssetUnit[] | Error;
  price: (to: string | null, satPerVbyte?: number) => unknown;
  start: (review: ConversionReview) => unknown;
  known: (id: string) => unknown;
  /** What it was asked, but for reads of the wallet. */
  asked: [string, ...unknown[]][];
}
let umbrel: Umbrel;
const times = (action: string) =>
  umbrel.asked.filter(([name]) => name === action).length;

const answer = async ({ op, action, args = [] }: Record<string, any>) => {
  if (!umbrel.online) throw offline();
  if (op === 'status') {
    return {
      walletId: profile.walletId,
      network: profile.network,
      name: profile.name,
      state: 'approved',
      permissions: { spend: umbrel.spend },
    };
  }
  if (op !== 'wallet') return {};
  if (action === 'snapshot') {
    return { ...umbrel.wallet, updatedAt: Date.now() + umbrel.ahead };
  }
  umbrel.asked.push([action, ...args]);
  if (action === 'listAssets') {
    if (umbrel.offers instanceof Error) throw umbrel.offers;
    return umbrel.offers;
  }
  if (action === 'quoteConversion')
    return umbrel.price(args[0].to, args[0].satPerVbyte);
  if (action === 'convert') return umbrel.start(args[0]);
  if (action === 'getConversion') return umbrel.known(args[0]);
  throw new Error(`Not a call of a switch: ${action}`);
};

let entries: Map<string, string>;
let page: ReactTestRenderer;
let open: Set<() => void>;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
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
  umbrel = {
    online: true,
    spend: true,
    ahead: 0,
    wallet: inBitcoin(),
    offers: [usdt, euro],
    price: to => (to === null ? toBitcoin() : toUsdt()),
    // It writes the agreement down, and names the switch from then on.
    start: ({ id, gives, getsAbout: gets }) => {
      const conversion = conversionOf('starting', { id, gives, gets });
      umbrel.wallet = { ...umbrel.wallet, conversion };
      return conversion;
    },
    known: id => {
      const { conversion } = umbrel.wallet;
      if (conversion?.id === id) return conversion;
      throw coded('NOT_FOUND', 'This wallet knows no such switch.');
    },
    asked: [],
  };
  open = new Set();
  // Closing it gives up every request that is out, as the real one does.
  jest.spyOn(Iroh, 'createControllerTransport').mockImplementation(() => {
    const cuts = new Set<() => void>();
    return {
      request: ((payload: Record<string, any>) =>
        new Promise((resolve, reject) => {
          const money = ['send', 'convert'].includes(payload.action);
          const cut = () =>
            reject(money ? coded('RESULT_UNCERTAIN') : offline());
          cuts.add(cut);
          open.add(cut);
          answer(payload)
            .then(value =>
              value === undefined ? value : JSON.parse(JSON.stringify(value)),
            )
            .then(resolve, reject);
        })) as never,
      close: async () => cuts.forEach(cut => cut()),
    };
  });
});
afterEach(async () => {
  await act(async () => page?.unmount());
  await clearControllerSnapshot(profile);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** Every request that is out now gets no answer. */
const cutOff = () => act(async () => open.forEach(cut => cut()));

const pass = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

/** Opens the app on the paired wallet, as after a launch or a lock. */
const launch = async () => {
  page = await mount(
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
  await pass(0);
};
const close = () => act(async () => page.unmount());

const settings = async () => {
  await press(page, 'Settings');
  await pass(SECOND);
};
const row = () => press(page, held.heading);
/** Settings with the row open. */
const look = async () => {
  await launch();
  await settings();
  await row();
};
const home = async () => {
  await press(page, 'Close');
  await pass(SECOND);
};
/** A price for USDT on the screen, or for bitcoin. */
const priced = async (see = SEE_USDT) => {
  await look();
  await press(page, see);
};
const drawn = () => visibleText(page).join('\n');
const canHold = (label: string) => holds(page, label).length > 0;
/** The control labelled `label` as a screen reader has it. */
const control = (label: string) =>
  page.root.findAll(
    node =>
      typeof node.type === 'string' && node.props.accessibilityLabel === label,
  )[0]?.props;
/** Whether it is drawn, and does nothing. */
const isOff = (label: string) =>
  control(label).accessibilityState?.disabled === true;
/** What the rest of the app reads. */
const shared = (): WalletSnapshot =>
  page.root.findByType(Canvas).props.snapshot;
const kept = async () => (await loadControllerSnapshot(profile))!;

/** A start whose answer a test gives. */
function starting() {
  let settle!: {
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
  };
  umbrel.start = () =>
    new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
  return {
    is: (value: Conversion) => act(async () => settle.resolve(value)),
    fails: (reason: Error) => act(async () => settle.reject(reason)),
  };
}

describe('the row and what it opens', () => {
  test('a wallet that can hold an asset is asked what it can switch to, and for no price', async () => {
    await launch();
    await settings();
    const heading = find(page, held.heading)!;
    expect(heading.props.accessibilityValue).toEqual({ text: 'Bitcoin' });
    expect(umbrel.asked).toEqual([]);
    await row();
    expect(umbrel.asked).toEqual([['listAssets']]);
    const text = drawn();
    expect(text).toContain('USDT');
    expect(text).toContain('Test Dollar');
    expect(text).toContain(`#${usdt.shortId}`);
    expect(text).toContain('EURX');
    expect(control(SEE_USDT).accessibilityValue).toEqual({
      text: `Test Dollar, asset ${usdt.shortId}`,
    });
    expect(isOff(SEE_USDT)).toBe(false);
    // It holds bitcoin, so that is nothing to switch to.
    expect(find(page, SEE_BITCOIN)).toBeUndefined();
    await pass(3 * READ);
    expect(times('quoteConversion')).toBe(0);
    expect(times('listAssets')).toBe(1);
  });

  test('a wallet that cannot has no such row, and is asked nothing', async () => {
    umbrel.wallet = paired();
    await launch();
    await settings();
    expect(find(page, held.heading)).toBeUndefined();
    expect(allText(page)).not.toContain(held.atRisk);
    await pass(3 * READ);
    expect(umbrel.asked).toEqual([]);
    expect(shared()).not.toHaveProperty('conversion');
  });

  test('one that holds an asset can go to bitcoin, and to no other asset', async () => {
    umbrel.wallet = inUsdt();
    await look();
    expect(find(page, SEE_BITCOIN)).toBeDefined();
    expect(isOff(SEE_BITCOIN)).toBe(false);
    expect(isOff(words.see('EURX'))).toBe(true);
    expect(drawn()).toContain(words.throughBitcoin);
    expect(drawn()).not.toContain(words.gone);
    // It is what the wallet holds, and stands above.
    expect(find(page, SEE_USDT)).toBeUndefined();
  });

  test('says when the asset it holds is not offered any more', async () => {
    umbrel.wallet = inUsdt();
    umbrel.offers = [];
    await look();
    expect(drawn()).toContain(words.gone);
    expect(drawn()).not.toContain(words.none);
    expect(drawn()).not.toContain(words.throughBitcoin);
    await press(page, SEE_BITCOIN);
    expect(canHold(TO_BITCOIN)).toBe(true);
  });

  test('an asset without a ticker goes by its ID, which is said once', async () => {
    const [named, plain] = ['Plain Coin', null].map((name, index) =>
      assetUnitOf({ assetId: hex(5_000 + index, 32), name, ticker: null }),
    );
    umbrel.offers = [named, plain];
    await look();
    const lines = visibleText(page);
    for (const { shortId } of [named, plain]) {
      expect(lines.filter(line => line.includes(shortId))).toEqual([
        `#${shortId}`,
      ]);
    }
    expect(drawn()).toContain('Plain Coin');
    const said = ({ shortId }: AssetUnit) =>
      control(words.see(`asset ${shortId}`)).accessibilityValue?.text;
    expect([said(named), said(plain)]).toEqual(['Plain Coin', undefined]);
  });

  test('says when nothing is offered, and why nobody can say it', async () => {
    umbrel.offers = [];
    await look();
    expect(drawn()).toContain(words.none);
    // There is nothing to tap.
    expect(drawn()).not.toContain(words.intro);
    await row();
    umbrel.offers = coded('PEER_UNREACHABLE');
    await row();
    expect(drawn()).toContain(assetMessage('PEER_UNREACHABLE'));
    expect(drawn()).not.toContain(words.none);
    expect(drawn()).not.toContain(words.intro);
    umbrel.offers = [usdt];
    await press(page, words.retry);
    expect(drawn()).not.toContain(assetMessage('PEER_UNREACHABLE'));
    expect(drawn()).toContain(words.intro);
    expect(find(page, SEE_USDT)).toBeDefined();
  });

  test('says for good that the money is lost with the disk', async () => {
    for (const wallet of [inBitcoin(), inUsdt()]) {
      umbrel.wallet = wallet;
      await launch();
      await settings();
      expect(drawn()).toContain(held.atRisk);
      await close();
    }
  });

  test('a phone that may not spend sees the list, and why it can do nothing', async () => {
    umbrel.spend = false;
    umbrel.wallet = inUsdt();
    await look();
    expect(isOff(SEE_BITCOIN)).toBe(true);
    expect(drawn()).toContain(words.viewOnly);
    expect(drawn()).not.toContain(words.intro);
    expect(times('listAssets')).toBe(1);
    expect(times('quoteConversion')).toBe(0);
  });

  test('without the Umbrel nothing can be tapped, until it answers again', async () => {
    await saveControllerSnapshot(profile, umbrel.wallet);
    umbrel.online = false;
    await look();
    expect(drawn()).toContain(words.waiting);
    expect(umbrel.asked).toEqual([]);
    umbrel.online = true;
    await pass(READ);
    expect(drawn()).not.toContain(words.waiting);
    expect(find(page, SEE_USDT)).toBeDefined();
  });
});

describe('the price', () => {
  test('names what the wallet gives and gets, the fee, and what stays', async () => {
    umbrel.price = () =>
      toUsdt({
        warnings: [
          { code: 'UNPAID_INVOICES', message: 'Two are still unpaid.' },
        ],
      });
    await priced();
    expect(umbrel.asked.slice(1)).toEqual([
      ['quoteConversion', { to: usdt.assetId }],
    ]);
    const text = drawn();
    for (const said of [
      '\u{20BF}50,000',
      '32.10 USDT',
      // It is in what the wallet gives, not on top of it.
      words.feeWithin,
      '\u{20BF}420',
      '\u{20BF}5,000',
      '900.00 USDT',
      usdt.assetId.match(/.{4}/g)!.join(' '),
      words.compare,
      words.keepsNote,
      words.setByPrimary,
      words.wait,
      'Two are still unpaid.',
    ]) {
      expect(text).toContain(said);
    }
    expect(text).not.toContain(words.nothingBack);
    expect(text).not.toContain('does not cover');
    // One who hears the screen commits the hold with all of it.
    const { text: heard } = holds(page, TO_USDT)[0].props.accessibilityValue;
    expect(heard).toContain(
      'Gives 50,000 sats. Gets about 32.10 USDT. Network fee 420 sats, already taken off.',
    );
    expect(heard).toContain('Two are still unpaid.');
    expect(heard).toContain(words.lasts(120));
  });

  test('to bitcoin says what the bitcoin in the wallet pays, and that nothing comes back', async () => {
    umbrel.wallet = inUsdt();
    await priced(SEE_BITCOIN);
    expect(umbrel.asked.slice(1)).toEqual([['quoteConversion', { to: null }]]);
    expect(drawn()).toContain(words.feeWithin);
    expect(drawn()).toContain('1,745.80 USDT');
    expect(drawn()).toContain('\u{20BF}1,700,000');
    expect(drawn()).not.toContain('does not cover');
    expect(drawn()).not.toContain(words.compare);
    expect(drawn()).not.toContain(words.keepsNote);
    await press(page, words.notNow);
    await pass(3 * MINUTE);
    umbrel.price = () =>
      toBitcoin({
        getsAbout: { unit: null, sats: 0 },
        feeFromBalanceSats: 300,
      });
    await press(page, SEE_BITCOIN);
    expect(drawn()).toContain(words.feeFromBalance('\u{20BF}300'));
    expect(drawn()).not.toContain('already taken off');
    expect(drawn()).toContain(words.nothingBack);
    // There is no price in it, good or bad.
    expect(drawn()).not.toContain(words.setByPrimary);
    const { text: heard } = holds(page, TO_BITCOIN)[0].props.accessibilityValue;
    expect(heard).toContain(words.feeFromBalance('300 sats'));
    expect(heard).not.toContain('already taken off');
    expect(heard).toContain(words.nothingBack);
  });

  test('is asked for once, however often the person comes back to it', async () => {
    await priced();
    expect(canHold(TO_USDT)).toBe(true);
    await press(page, words.notNow);
    expect(canHold(TO_USDT)).toBe(false);
    expect(find(page, SEE_USDT)).toBeDefined();
    // Nor is the primary asked again what it offers.
    expect(times('listAssets')).toBe(1);
    await press(page, SEE_USDT);
    expect(canHold(TO_USDT)).toBe(true);
    // Another screen, and back: the list, until it is tapped again.
    await home();
    await settings();
    await row();
    expect(canHold(TO_USDT)).toBe(false);
    await press(page, SEE_USDT);
    expect(canHold(TO_USDT)).toBe(true);
    await pass(3 * READ);
    expect(times('quoteConversion')).toBe(1);
  });

  test('whose answer comes when the person has left is there on the next tap', async () => {
    let give!: (review: ConversionReview) => void;
    umbrel.price = () =>
      new Promise(resolve => {
        give = resolve;
      });
    await priced();
    expect(drawn()).toContain(words.askingPrice);
    // Nor is another one asked for beside it.
    expect(isOff(words.see('EURX'))).toBe(true);
    await home();
    await act(async () => give(toUsdt()));
    await settings();
    await row();
    await press(page, SEE_USDT);
    expect(canHold(TO_USDT)).toBe(true);
    expect(times('quoteConversion')).toBe(1);
  });

  test('is left by Android’s back, one step at a time', async () => {
    const steps: (() => boolean | null | undefined)[] = [];
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        const step = () =>
          handler({ type: 'hardwareBackPress', timeStamp: Date.now() });
        steps.push(step);
        return { remove: () => steps.splice(steps.indexOf(step), 1) } as never;
      });
    const back = async () => {
      await act(async () => {
        steps[steps.length - 1]();
      });
      await pass(SECOND);
    };
    const inSettings = () => !!find(page, 'Close');
    await priced();
    expect(canHold(TO_USDT)).toBe(true);
    await back();
    expect(canHold(TO_USDT)).toBe(false);
    expect(inSettings()).toBe(true);
    await back();
    expect(inSettings()).toBe(false);
  });

  test('that has run out starts nothing, and is asked for again on a tap', async () => {
    await priced();
    await pass(2 * MINUTE - 1);
    expect(canHold(TO_USDT)).toBe(true);
    await pass(SECOND);
    expect(canHold(TO_USDT)).toBe(false);
    expect(drawn()).toContain(words.over);
    await pass(MINUTE);
    expect(times('quoteConversion')).toBe(1);
    await press(page, words.again);
    expect(times('quoteConversion')).toBe(2);
    expect(drawn()).not.toContain(words.over);
    expect(canHold(TO_USDT)).toBe(true);
    // One that ran out while nobody looked is not shown again either.
    await press(page, words.notNow);
    await pass(3 * MINUTE);
    await press(page, SEE_USDT);
    expect(times('quoteConversion')).toBe(3);
  });

  test('ends by this phone’s clock where the Umbrel has another', async () => {
    umbrel.ahead = -45 * MINUTE;
    umbrel.price = () => toUsdt({ expiresAt: NOW - 43 * MINUTE });
    await priced();
    expect(canHold(TO_USDT)).toBe(true);
    await activate(page, TO_USDT);
    expect(umbrel.asked.find(([name]) => name === 'convert')).toEqual([
      'convert',
      toUsdt({ expiresAt: NOW - 43 * MINUTE }),
    ]);
  });

  test('that is refused says why, and is asked for again on a tap alone', async () => {
    umbrel.price = () => {
      throw coded('SWITCH_BUSY');
    };
    await priced();
    expect(drawn()).toContain(assetMessage('SWITCH_BUSY'));
    expect(canHold(TO_USDT)).toBe(false);
    await pass(3 * READ);
    expect(times('quoteConversion')).toBe(1);
    expect(drawn()).toContain(assetMessage('SWITCH_BUSY'));
    umbrel.price = () => toUsdt();
    await press(page, SEE_USDT);
    expect(drawn()).not.toContain(assetMessage('SWITCH_BUSY'));
    expect(canHold(TO_USDT)).toBe(true);
  });

  test('that was refused is told to a person who comes back, and once', async () => {
    let refuse!: (reason: Error) => void;
    umbrel.price = () =>
      new Promise((_resolve, reject) => {
        refuse = reject;
      });
    await priced();
    await home();
    await act(async () => refuse(coded('PRIMARY_SHORT')));
    await settings();
    await row();
    expect(drawn()).toContain(assetMessage('PRIMARY_SHORT'));
    await row();
    await row();
    expect(drawn()).not.toContain(assetMessage('PRIMARY_SHORT'));
  });

  test('cannot be agreed to while the Umbrel does not answer', async () => {
    await priced();
    umbrel.online = false;
    await pass(READ);
    expect(canHold(TO_USDT)).toBe(false);
    expect(drawn()).toContain(words.waiting);
    umbrel.online = true;
    await pass(READ);
    expect(canHold(TO_USDT)).toBe(true);
    // Nor once the phone may not spend any more.
    umbrel.spend = false;
    await pass(READ);
    expect(canHold(TO_USDT)).toBe(false);
    expect(drawn()).toContain(words.viewOnly);
    expect(times('quoteConversion')).toBe(1);
  });

  test('goes when another phone was first', async () => {
    await priced();
    umbrel.wallet = inBitcoin({
      conversion: conversionOf('agreeing', { id: hex(77, 32) }),
    });
    await pass(READ);
    expect(canHold(TO_USDT)).toBe(false);
    expect(drawn()).toContain(assetMessage('agreeing'));
    expect(find(page, SEE_USDT)).toBeUndefined();
    expect(times('convert')).toBe(0);
    // It was for what the wallet held before, so it is not shown again.
    umbrel.wallet = inBitcoin();
    await pass(READ);
    await press(page, SEE_USDT);
    expect(times('quoteConversion')).toBe(2);
  });
});

describe('a price that is refused for its network fee', () => {
  const quotes = () =>
    umbrel.asked.flatMap(([name, input]) =>
      name === 'quoteConversion' ? [input] : [],
    );
  /** As the Umbrel refuses it: in words that know no way but to wait. */
  const refuse = (feeSats: number, satPerVbyte: number) => {
    const message = refusalMessage('SWITCH_FEE_HIGH', { feeSats });
    throw Object.assign(coded('SWITCH_FEE_HIGH', message), {
      feeSats,
      satPerVbyte,
    });
  };
  /** Given for `rate` alone, at a fee of 22,500 sats. */
  const dearAt = (rate: number) => (to: string | null, named?: number) => {
    if (named !== rate) refuse(22_500, rate);
    return to === null ? toBitcoin() : toUsdt({ feeSats: 22_500 });
  };
  const fee = () => words.feeHigh('\u{20BF}22,500');

  test.each<[string, Parameters<typeof inBitcoin>[0], string, string]>([
    ['to an asset', {}, SEE_USDT, TO_USDT],
    [
      'to bitcoin',
      { unit: usdt, assetBalance: assetBalanceOf() },
      SEE_BITCOIN,
      TO_BITCOIN,
    ],
  ])(
    '%s says the fee, and is given on a tap that takes it',
    async (_name, assets, see, hold) => {
      const to = see === SEE_USDT ? usdt.assetId : null;
      umbrel.wallet = inBitcoin(assets);
      umbrel.price = dearAt(20.5);
      await priced(see);
      expect(drawn()).toContain(fee());
      expect(fee()).toContain('more than a tenth of what it moves');
      // In place of the words that came, which know no way but to wait.
      expect(drawn()).not.toContain('Try again when fees are lower');
      // Heard with its amount in sats.
      expect(control(words.feeHigh('22,500 sats'))).toBeDefined();
      expect(control(words.askWithFee).accessibilityHint).toBe(words.seeHint);
      expect(canHold(hold)).toBe(false);
      await pass(3 * READ);
      expect(quotes()).toEqual([{ to }]);
      await press(page, words.askWithFee);
      expect(quotes()).toEqual([{ to }, { to, satPerVbyte: 20.5 }]);
      // It was for the price alone. The switch takes the hold it always took.
      expect(canHold(hold)).toBe(true);
      expect(times('convert')).toBe(0);
      await activate(page, hold);
      expect(times('convert')).toBe(1);
    },
  );

  test('says the new figures when fees have gone up meanwhile', async () => {
    umbrel.price = () => refuse(22_500, 20.5);
    await priced();
    // The Umbrel gives no figure for a rate that is too low by then. What the
    // fee is now, it says to whoever names none.
    umbrel.price = (_to, named) => {
      if (named === 20.5) throw coded('SWITCH_FEERATE');
      if (named === undefined) refuse(31_000, 28);
      return toUsdt({ feeSats: 31_000 });
    };
    await press(page, words.askWithFee);
    expect(canHold(TO_USDT)).toBe(false);
    expect(drawn()).toContain(words.feeHigh('\u{20BF}31,000'));
    expect(drawn()).not.toContain('22,500');
    await press(page, words.askWithFee);
    expect(quotes().slice(1)).toEqual([
      { to: usdt.assetId, satPerVbyte: 20.5 },
      { to: usdt.assetId },
      { to: usdt.assetId, satPerVbyte: 28 },
    ]);
    expect(canHold(TO_USDT)).toBe(true);
    // The price that came is the one that stays.
    await press(page, words.notNow);
    expect(drawn()).not.toContain('a tenth of what it moves');
    expect(find(page, words.askWithFee)).toBeUndefined();
    await press(page, SEE_USDT);
    expect(quotes()).toHaveLength(4);
  });

  test('is told so where nobody can say what the fee is', async () => {
    umbrel.price = dearAt(20.5);
    await priced();
    umbrel.price = () => {
      throw coded('SWITCH_FEERATE');
    };
    await press(page, words.askWithFee);
    expect(drawn()).toContain(assetMessage('SWITCH_FEERATE'));
    expect(find(page, words.askWithFee)).toBeUndefined();
    await press(page, SEE_USDT);
    expect(quotes()).toEqual([
      { to: usdt.assetId },
      { to: usdt.assetId, satPerVbyte: 20.5 },
      { to: usdt.assetId },
      { to: usdt.assetId },
    ]);
  });

  test('stays where it was read while it is asked for again, once', async () => {
    let give!: (review: ConversionReview) => void;
    umbrel.price = (_to, named) =>
      named === undefined
        ? refuse(22_500, 20.5)
        : new Promise(resolve => {
            give = resolve;
          });
    await priced();
    await press(page, words.askWithFee);
    expect(control(words.askWithFee).accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(drawn()).toContain(fee());
    expect(drawn()).toContain(words.askingPrice);
    // Nor is another one asked for beside it.
    expect(isOff(words.see('EURX'))).toBe(true);
    await act(async () => give(toUsdt()));
    expect(canHold(TO_USDT)).toBe(true);
    expect(quotes()).toHaveLength(2);
  });

  test('is plainly asked for once the price at that fee has run out', async () => {
    umbrel.price = dearAt(20.5);
    await priced();
    await press(page, words.askWithFee);
    await pass(3 * MINUTE);
    await press(page, words.again);
    expect(quotes()).toEqual([
      { to: usdt.assetId },
      { to: usdt.assetId, satPerVbyte: 20.5 },
      { to: usdt.assetId },
    ]);
    expect(drawn()).toContain(fee());
    expect(find(page, words.askWithFee)).toBeDefined();
  });

  test('is not asked for with it while nobody can, and is gone with another unit', async () => {
    umbrel.price = dearAt(20.5);
    await priced();
    umbrel.online = false;
    await pass(READ);
    expect(isOff(words.askWithFee)).toBe(true);
    umbrel.online = true;
    umbrel.spend = false;
    await pass(READ);
    expect(isOff(words.askWithFee)).toBe(true);
    umbrel.spend = true;
    await pass(READ);
    umbrel.price = () => toUsdt();
    await press(page, words.see('EURX'));
    await press(page, words.notNow);
    expect(drawn()).not.toContain('a tenth of what it moves');
  });

  test('is shown though the balance is hidden, as it was asked for to be seen', async () => {
    umbrel.price = dearAt(20.5);
    await launch();
    await act(async () => {
      page.root.findByType(Canvas).props.view.setHidden(true);
    });
    await settings();
    await row();
    await press(page, SEE_USDT);
    expect(drawn()).toContain(fee());
  });

  test('is told in the words that came where nobody says the fee, or for a hold', async () => {
    const plain = assetMessage('SWITCH_FEE_HIGH');
    umbrel.price = () => {
      throw coded('SWITCH_FEE_HIGH');
    };
    await priced();
    expect(drawn()).toContain(plain);
    expect(find(page, words.askWithFee)).toBeUndefined();
    umbrel.price = () => toUsdt();
    umbrel.start = () => refuse(22_500, 20.5);
    await press(page, SEE_USDT);
    await activate(page, TO_USDT);
    expect(drawn()).toContain(
      words.nothing(refusalMessage('SWITCH_FEE_HIGH', { feeSats: 22_500 })),
    );
    expect(find(page, words.askWithFee)).toBeUndefined();
  });
});

describe('a switch of less or more than the network allows', () => {
  const limits = { leastSats: 100_000, mostSats: 1_000_000 };

  test.each([
    [
      'SWITCH_BELOW_LIMIT',
      98_300,
      'A switch to an asset takes at least 100,000 sats, and this one would give about 98,300 sats. A payment to this wallet can change that.',
    ],
    [
      'SWITCH_ABOVE_LIMIT',
      1_212_000,
      'A switch to an asset takes at most 1,000,000 sats, and this one would give about 1,212,000 sats. Pay some of it out first.',
    ],
  ])('%s says the bound and what it would give', async (code, sats, said) => {
    const details = { limits, givesAbout: { sats } };
    umbrel.price = () => {
      throw coded(code, refusalMessage(code, details));
    };
    await priced();
    expect(drawn()).toContain(said);
    expect(canHold(TO_USDT)).toBe(false);
    expect(find(page, words.askWithFee)).toBeUndefined();
    // It is the answer to the tap. Nothing else is asked for it.
    expect(umbrel.asked.map(([name]) => name)).toEqual([
      'listAssets',
      'quoteConversion',
    ]);
  });
});

describe('the hold', () => {
  test('starts the switch once, with the price as it was given', async () => {
    const start = starting();
    const review = toUsdt();
    umbrel.price = () => review;
    await priced();
    await activate(page, TO_USDT);
    // The button is still there while the answer is out, and does nothing.
    const [button] = holds(page, TO_USDT);
    await act(async () => button?.props.onAccessibilityAction?.());
    expect(umbrel.asked.filter(([name]) => name === 'convert')).toEqual([
      ['convert', review],
    ]);
    // The whole app knows of it at once.
    expect(shared().conversion).toMatchObject({ phase: 'starting' });
    expect(closedBy(shared(), 'send')).toBe(assetMessage('starting'));
    await start.is(conversionOf('starting'));
    await pass(3 * READ);
    expect(times('convert')).toBe(1);
  });

  test('of a price that has just run out starts nothing', async () => {
    await priced();
    jest.setSystemTime(Date.now() + 2 * MINUTE);
    await activate(page, TO_USDT);
    expect(times('convert')).toBe(0);
    expect(shared().conversion ?? null).toBeNull();
    await pass(SECOND);
    expect(drawn()).toContain(words.over);
  });

  test('that is refused has begun nothing, and says so', async () => {
    umbrel.start = () => {
      throw coded('SWITCH_CHANGED');
    };
    await priced();
    await activate(page, TO_USDT);
    expect(drawn()).toContain(words.nothing(assetMessage('SWITCH_CHANGED')));
    expect(shared().conversion ?? null).toBeNull();
    expect((await kept()).conversion ?? null).toBeNull();
    expect(canHold(TO_USDT)).toBe(false);
    // The price went with it.
    await press(page, SEE_USDT);
    expect(times('quoteConversion')).toBe(2);
    expect(drawn()).not.toContain(assetMessage('SWITCH_CHANGED'));
  });

  test('is kept as not known before it is sent, so that a relaunch knows of it', async () => {
    const seen: unknown[] = [];
    umbrel.start = async () => {
      seen.push((await kept()).conversion);
      return conversionOf('starting');
    };
    await priced();
    await activate(page, TO_USDT);
    expect(seen).toEqual([
      expect.objectContaining({
        id: toUsdt().id,
        phase: 'uncertain',
        message: assetMessage('uncertain'),
        gives: toUsdt().gives,
        gets: toUsdt().getsAbout,
      }),
    ]);
  });
});

describe('after the hold', () => {
  const agreed = async () => {
    await priced();
    await activate(page, TO_USDT);
  };

  test('the wallet’s own word is followed to the end', async () => {
    await agreed();
    expect(drawn()).toContain(assetMessage('starting'));
    expect(find(page, SEE_USDT)).toBeUndefined();
    umbrel.wallet = inBitcoin({ conversion: conversionOf('agreeing') });
    await pass(READ);
    expect(drawn()).toContain(assetMessage('agreeing'));
    umbrel.wallet = inBitcoin({ conversion: conversionOf('confirming') });
    await pass(READ);
    expect(drawn()).toContain(assetMessage('confirming'));
    expect(drawn()).toContain(held.blocksOf(1, 3));
    // It names the switch itself, so nobody asks for it.
    const asked = times('getConversion');
    await pass(2 * READ);
    expect(times('getConversion')).toBe(asked);
    umbrel.wallet = inUsdt({}, [rowOf(conversionOf('done'))]);
    await pass(READ);
    expect(drawn()).toContain(assetMessage('done'));
    expect(find(page, held.heading)!.props.accessibilityValue).toEqual({
      text: 'USDT',
    });
    expect(find(page, SEE_BITCOIN)).toBeDefined();
    // Said until the next price is asked for.
    await press(page, SEE_BITCOIN);
    await press(page, words.notNow);
    expect(drawn()).not.toContain(assetMessage('done'));
  });

  test('its end is told to a person who comes back, and once', async () => {
    await agreed();
    await home();
    umbrel.wallet = inUsdt({}, [rowOf(conversionOf('done'))]);
    await pass(READ);
    await settings();
    await row();
    expect(drawn()).toContain(assetMessage('done'));
    await row();
    await row();
    expect(drawn()).not.toContain(assetMessage('done'));
    expect(find(page, SEE_BITCOIN)).toBeDefined();
  });

  test.each<[Conversion['phase'], string]>([
    ['returned', 'Nothing was traded'],
    ['closed', 'comes back on chain'],
  ])('one that ends as %s says it', async (phase, said) => {
    await agreed();
    umbrel.wallet = inBitcoin({}, [rowOf(conversionOf(phase))]);
    await pass(READ);
    expect(drawn()).toContain(assetMessage(phase));
    expect(assetMessage(phase)).toContain(said);
    expect(find(page, SEE_USDT)).toBeDefined();
    expect(closedBy(shared(), 'send')).toBeNull();
  });

  test('the answer to the hold is not believed over a wallet that knows better', async () => {
    // It stopped right after it had answered.
    await agreed();
    umbrel.wallet = inBitcoin();
    umbrel.known = () =>
      conversionOf('returned', {
        reason: 'SWITCH_FAILED',
        message: assetMessage('returned'),
      });
    await pass(READ);
    expect(umbrel.asked).toContainEqual(['getConversion', toUsdt().id]);
    expect(drawn()).toContain(assetMessage('returned'));
    expect(closedBy(shared(), 'send')).toBeNull();
    // One that has ended is not asked for again.
    const asked = times('getConversion');
    await pass(3 * READ);
    expect(times('getConversion')).toBe(asked);
  });

  test('one that the wallet had named and does not know is claimed nothing about', async () => {
    await agreed();
    umbrel.wallet = inBitcoin({ conversion: conversionOf('agreeing') });
    await pass(READ);
    umbrel.wallet = inBitcoin();
    await pass(READ);
    for (const phase of ['done', 'returned', 'closed', 'uncertain']) {
      expect(drawn()).not.toContain(assetMessage(phase));
    }
    expect(find(page, SEE_USDT)).toBeDefined();
  });

  test('one that the wallet cannot tell by its ID goes with the wallet’s word', async () => {
    umbrel.wallet = inBitcoin({
      conversion: conversionOf('agreeing', { id: undefined }),
    });
    await look();
    expect(drawn()).toContain(assetMessage('agreeing'));
    umbrel.wallet = inBitcoin();
    await pass(READ);
    expect(drawn()).not.toContain(assetMessage('agreeing'));
    expect(closedBy(shared(), 'send')).toBeNull();
    expect(find(page, SEE_USDT)).toBeDefined();
    expect(times('getConversion')).toBe(0);
  });

  test('a hold that came second makes room for the switch that was first', async () => {
    umbrel.start = () => {
      umbrel.wallet = inBitcoin({
        conversion: conversionOf('agreeing', { id: hex(77, 32) }),
      });
      throw coded('SWITCH_IN_PROGRESS');
    };
    await agreed();
    await pass(READ);
    expect(drawn()).toContain(assetMessage('agreeing'));
    const other = conversionOf('done', { id: hex(77, 32) });
    umbrel.wallet = inUsdt({}, [rowOf(other)]);
    await pass(READ);
    expect(drawn()).toContain(assetMessage('done'));
    // What the hold was told is about nothing that is so now.
    expect(drawn()).not.toContain('Nothing was switched');
    expect(times('convert')).toBe(1);
  });

  test.each<[string, Partial<Conversion> & Pick<Conversion, 'phase'>]>([
    ['stuck', { phase: 'stuck' }],
    [
      'held',
      {
        phase: 'agreeing',
        held: true,
        message: assetMessage('CHANNEL_HELD'),
      },
    ],
  ])('one that is %s says where the way out is', async (_name, over) => {
    umbrel.wallet = inBitcoin({ conversion: conversionOf(over.phase, over) });
    await look();
    expect(drawn()).toContain(over.message ?? assetMessage('stuck'));
    expect(drawn()).toContain(words.closeThere);
    expect(find(page, words.check)).toBeUndefined();
    expect(find(page, SEE_USDT)).toBeUndefined();
  });

  test('its amounts are hidden with the balance again', async () => {
    await launch();
    await act(async () => {
      page.root.findByType(Canvas).props.view.setHidden(true);
    });
    await settings();
    await row();
    await press(page, SEE_USDT);
    // A price is asked for to be seen.
    expect(drawn()).toContain('\u{20BF}50,000');
    await activate(page, TO_USDT);
    expect(allText(page)).not.toMatch(/50,000|32\.10/);
    expect(drawn()).toContain(assetMessage('starting'));
  });
});

describe('a switch that waits for its Bitcoin server', () => {
  const HOUR = 60 * MINUTE;
  /** As the Umbrel tells it, in its words too, for `lasted` by its own clock. */
  const waiting = (
    reason = 'CHAIN_NO_ANSWER',
    lasted: number | null = 25 * MINUTE,
    over: Partial<Conversion> = {},
  ) =>
    conversionOf('confirming', {
      reason,
      message: `${assetMessage('confirming')} ${assetMessage(reason)}`,
      ...(lasted === null ? {} : { since: Date.now() + umbrel.ahead - lasted }),
      ...over,
    });
  const inSwitch = (conversion: Conversion) =>
    inBitcoin({ conversion }, [{ ...rowOf(conversion), status: 'pending' }]);
  const spoken = () => {
    forgetSpoken();
    return jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockClear();
  };

  test.each(['CHAIN_NO_ANSWER', 'CHAIN_SILENT'])(
    '%s: its page says so under the blocks, and nothing else does',
    async reason => {
      const said = spoken();
      umbrel.wallet = inSwitch(waiting(reason));
      await launch();
      expect(allText(page)).toContain(assetMessage('confirming'));
      expect(allText(page)).not.toContain(assetMessage(reason));
      expect(closedBy(shared(), 'send')).toBe(assetMessage('confirming'));
      expect(shared().activity[0].conversion?.message).toBe(
        assetMessage('confirming'),
      );
      await settings();
      expect(allText(page)).not.toContain(assetMessage(reason));
      await row();
      const lines = visibleText(page);
      const note = [
        assetMessage(reason),
        words.waited('about 25 minutes'),
        words.serverThere,
      ].join(' ');
      expect(lines).toContain(note);
      expect(lines.indexOf(note)).toBeGreaterThan(
        lines.indexOf(held.blocksOf(1, 3)),
      );
      // How the switch itself stands is said as it always was.
      expect(lines).toContain(assetMessage('confirming'));
      expect(JSON.stringify(said.mock.calls)).not.toContain(
        assetMessage(reason),
      );
      expect((await kept()).conversion?.message).toBe(
        assetMessage('confirming'),
      );
    },
  );

  test.each<[string, number | null, string | null]>([
    ['not since when', null, null],
    ['less than ten minutes', 9 * MINUTE, null],
    ['ten minutes', 10 * MINUTE, 'about 10 minutes'],
    ['almost an hour', 59 * MINUTE, 'about 59 minutes'],
    ['an hour', 70 * MINUTE, 'about an hour'],
    ['some hours', 5 * HOUR, 'about 5 hours'],
    ['days', 50 * HOUR, 'about 2 days'],
  ])('for %s', async (_name, lasted, span) => {
    // The times are of the Umbrel's clock.
    umbrel.ahead = 40 * MINUTE;
    umbrel.wallet = inSwitch(waiting('CHAIN_SILENT', lasted));
    await look();
    expect(visibleText(page)).toContain(
      [
        assetMessage('CHAIN_SILENT'),
        ...(span ? [words.waited(span)] : []),
        words.serverThere,
      ].join(' '),
    );
  });

  test('is counted on while the page is open, and goes when the server is back', async () => {
    umbrel.wallet = inSwitch(waiting('CHAIN_NO_ANSWER', 9 * MINUTE));
    await look();
    expect(drawn()).toContain(assetMessage('CHAIN_NO_ANSWER'));
    expect(drawn()).not.toContain('It has been so');
    await pass(MINUTE);
    expect(drawn()).toContain(words.waited('about 10 minutes'));
    umbrel.wallet = inSwitch(conversionOf('confirming', { confirmations: 2 }));
    await pass(READ);
    expect(drawn()).not.toContain(assetMessage('CHAIN_NO_ANSWER'));
    expect(drawn()).not.toContain(words.serverThere);
    expect(drawn()).toContain(held.blocksOf(2, 3));
  });

  test('is not claimed while nobody answers, nor of a view that was kept', async () => {
    umbrel.wallet = inSwitch(waiting());
    await look();
    expect(drawn()).toContain(assetMessage('CHAIN_NO_ANSWER'));
    umbrel.online = false;
    await pass(READ);
    expect(drawn()).not.toContain(assetMessage('CHAIN_NO_ANSWER'));
    expect(drawn()).toContain(held.blocksOf(1, 3));
    await close();
    await look();
    expect(drawn()).toContain(assetMessage('confirming'));
    expect(drawn()).not.toContain(assetMessage('CHAIN_NO_ANSWER'));
    umbrel.online = true;
    await pass(READ);
    expect(drawn()).toContain(assetMessage('CHAIN_NO_ANSWER'));
  });

  test('is heard once as it begins, while its page is open', async () => {
    umbrel.wallet = inSwitch(conversionOf('confirming'));
    await look();
    const said = spoken();
    const heard = () =>
      said.mock.calls.filter(([text]) =>
        text.includes(assetMessage('CHAIN_NO_ANSWER')),
      ).length;
    umbrel.wallet = inSwitch(waiting());
    await pass(READ);
    expect(heard()).toBe(1);
    await pass(2 * MINUTE);
    expect(heard()).toBe(1);
  });

  test('says instead why it is held, where the channel has to be closed', async () => {
    umbrel.wallet = inSwitch(
      waiting('CHAIN_SILENT', HOUR, {
        held: true,
        message: assetMessage('CHANNEL_HELD'),
      }),
    );
    await look();
    expect(drawn()).toContain(assetMessage('CHANNEL_HELD'));
    expect(drawn()).toContain(words.closeThere);
    expect(drawn()).not.toContain(assetMessage('CHAIN_SILENT'));
    expect(drawn()).not.toContain(words.serverThere);
  });
});

describe('a screen reader', () => {
  const moves = () => jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
  /** What it has landed on since `moves` was cleared. */
  const landed = () =>
    moves()
      .mock.calls.filter(([, kind]) => kind === 'focus')
      .map(([node]) => {
        const { props } = node as unknown as ReactTestInstance;
        return props.accessibilityLabel ?? props.children;
      });
  const after = async (work: () => Promise<unknown>) => {
    moves().mockClear();
    await work();
    await pass(SECOND);
    return landed();
  };

  test('goes from a unit to its price, and back to it', async () => {
    await look();
    expect(await after(() => press(page, SEE_USDT))).toEqual([held.gives]);
    expect(await after(() => press(page, words.notNow))).toEqual([SEE_USDT]);
    expect(await after(() => press(page, SEE_USDT))).toEqual([held.gives]);
  });

  test('goes from the hold to how the switch stands', async () => {
    await priced();
    expect(await after(() => activate(page, TO_USDT))).toEqual([
      assetMessage('starting'),
    ]);
  });

  test('goes from a hold that began nothing to the unit', async () => {
    umbrel.start = () => {
      throw coded('QUOTE_EXPIRED');
    };
    await priced();
    expect(await after(() => activate(page, TO_USDT))).toEqual([SEE_USDT]);
  });

  test('stays where it is when a price is refused, and when the switch goes on', async () => {
    umbrel.price = () => {
      throw coded('SWITCH_BUSY');
    };
    await look();
    expect(await after(() => press(page, SEE_USDT))).toEqual([]);
    umbrel.price = () => toUsdt();
    await press(page, SEE_USDT);
    await activate(page, TO_USDT);
    await pass(SECOND);
    umbrel.wallet = inBitcoin({ conversion: conversionOf('confirming') });
    expect(await after(() => pass(READ))).toEqual([]);
    expect(drawn()).toContain(assetMessage('confirming'));
  });

  test('hears a fee that is high, and its new figures, and goes from it to the price', async () => {
    forgetSpoken();
    const spoken = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockClear();
    const heard = () =>
      spoken.mock.calls
        .map(([text]) => text)
        .filter(text => text.includes('a tenth of what it moves'));
    const fees = [
      { feeSats: 22_500, satPerVbyte: 20.5 },
      { feeSats: 31_000, satPerVbyte: 28 },
    ];
    umbrel.price = () => {
      const high = fees.shift();
      if (!high) return toUsdt();
      throw Object.assign(coded('SWITCH_FEE_HIGH'), high);
    };
    await look();
    expect(await after(() => press(page, SEE_USDT))).toEqual([]);
    expect(heard()).toEqual([words.feeHigh('22,500 sats')]);
    expect(await after(() => press(page, words.askWithFee))).toEqual([]);
    expect(heard()).toEqual([
      words.feeHigh('22,500 sats'),
      words.feeHigh('31,000 sats'),
    ]);
    expect(await after(() => press(page, words.askWithFee))).toEqual([
      held.gives,
    ]);
    expect(heard()).toHaveLength(2);
  });

  test('hears each step of the switch once, and its end', async () => {
    forgetSpoken();
    const spoken = jest.spyOn(
      AccessibilityInfo,
      'announceForAccessibilityWithOptions',
    );
    spoken.mockClear();
    const phases = [
      'starting',
      'agreeing',
      'stuck',
      'confirming',
      'done',
    ] as const;
    /** What was said of the switch, in order, whoever said it. */
    const heard = () =>
      spoken.mock.calls.flatMap(([text]) =>
        phases.filter(phase => text.includes(assetMessage(phase))),
      );
    const [step, end] = (['soft', 'success'] as const).map(kind =>
      jest.spyOn(haptics, kind).mockClear(),
    );
    await priced();
    await activate(page, TO_USDT);
    await pass(SECOND);
    for (const phase of phases.slice(1, -1)) {
      umbrel.wallet = inBitcoin({ conversion: conversionOf(phase) });
      await pass(READ);
      await pass(READ);
    }
    // Home itself tells of one that stops, and of one that goes on again.
    expect(step).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
    umbrel.wallet = inUsdt({}, [rowOf(conversionOf('done'))]);
    await pass(READ);
    await pass(READ);
    expect(heard()).toEqual(phases);
    expect(step).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe('a start whose answer is lost', () => {
  const lost = async () => {
    const start = starting();
    await priced();
    await activate(page, TO_USDT);
    await start.fails(coded('RESULT_UNCERTAIN'));
  };

  test('is not known, and nothing else can be started', async () => {
    await lost();
    expect(drawn()).toContain(assetMessage('uncertain'));
    expect(closedBy(shared(), 'send')).toBe(assetMessage('uncertain'));
    expect(find(page, SEE_USDT)).toBeUndefined();
    expect(canHold(TO_USDT)).toBe(false);
    // Activity has it too, where the words send the person.
    expect(shared().activity[0]).toMatchObject({
      id: `switch:${toUsdt().id}`,
      status: 'uncertain',
      kind: 'transfer',
    });
    expect(times('convert')).toBe(1);
  });

  test('is asked for with each read, and at once when the person checks', async () => {
    await lost();
    const asked = times('getConversion');
    await pass(READ);
    expect(times('getConversion')).toBe(asked + 1);
    umbrel.known = () => conversionOf('agreeing');
    await press(page, words.check);
    expect(times('getConversion')).toBe(asked + 2);
    expect(drawn()).toContain(assetMessage('agreeing'));
    expect(find(page, words.check)).toBeUndefined();
  });

  test('was not made once it cannot begin any more, and not before', async () => {
    await lost();
    // The price's two minutes and one more.
    await pass(3 * MINUTE - 2 * READ);
    expect(drawn()).toContain(assetMessage('uncertain'));
    await pass(3 * READ);
    expect(drawn()).toContain(assetMessage('returned'));
    expect(drawn()).not.toContain(assetMessage('uncertain'));
    expect(closedBy(shared(), 'send')).toBeNull();
    expect(shared().activity).toEqual([]);
    await pass(READ);
    expect((await kept()).conversion ?? null).toBeNull();
    expect(times('convert')).toBe(1);
  });

  test('stays not known while nobody answers', async () => {
    await lost();
    umbrel.online = false;
    await pass(10 * MINUTE);
    expect(drawn()).toContain(assetMessage('uncertain'));
    expect(closedBy(shared(), 'send')).toBe(assetMessage('uncertain'));
  });

  test('is what the wallet says as soon as it names it', async () => {
    await lost();
    umbrel.wallet = inBitcoin({ conversion: conversionOf('confirming') });
    await pass(READ);
    expect(drawn()).toContain(assetMessage('confirming'));
    // Known once, it is not one that never began, however long ago.
    umbrel.wallet = inBitcoin();
    await pass(5 * MINUTE);
    expect(drawn()).not.toContain(assetMessage('uncertain'));
    expect(drawn()).not.toContain(assetMessage('returned'));
    expect(find(page, SEE_USDT)).toBeDefined();
  });
});

describe('the app closed in between', () => {
  test('a hold without an answer is not known after a relaunch, and closes the wallet', async () => {
    starting();
    await priced();
    await activate(page, TO_USDT);
    await close();
    umbrel.online = false;
    await look();
    expect(drawn()).toContain(assetMessage('uncertain'));
    expect(closedBy(shared(), 'send')).toBe(assetMessage('uncertain'));
    expect(find(page, SEE_USDT)).toBeUndefined();
    // It answers, and does not know of it: it can still begin.
    umbrel.online = true;
    await pass(READ);
    expect(umbrel.asked).toContainEqual(['getConversion', toUsdt().id]);
    expect(drawn()).toContain(assetMessage('uncertain'));
    expect(find(page, SEE_USDT)).toBeUndefined();
    expect((await kept()).conversion).toMatchObject({ phase: 'uncertain' });
    await pass(3 * MINUTE);
    expect(drawn()).toContain(assetMessage('returned'));
    expect(find(page, SEE_USDT)).toBeDefined();
    await pass(READ);
    expect((await kept()).conversion ?? null).toBeNull();
    expect(times('convert')).toBe(1);
  });

  test('it is found again where it stands', async () => {
    starting();
    await priced();
    await activate(page, TO_USDT);
    await close();
    umbrel.wallet = inBitcoin({ conversion: conversionOf('confirming') });
    await look();
    expect(drawn()).toContain(assetMessage('confirming'));
    await close();
    umbrel.wallet = inUsdt({}, [rowOf(conversionOf('done'))]);
    await look();
    expect(drawn()).toContain(assetMessage('done'));
    expect(find(page, SEE_BITCOIN)).toBeDefined();
  });

  test('a price is asked for again, by a tap', async () => {
    await priced();
    await close();
    await look();
    expect(canHold(TO_USDT)).toBe(false);
    expect(times('quoteConversion')).toBe(1);
    await press(page, SEE_USDT);
    expect(times('quoteConversion')).toBe(2);
  });

  test('a start that was never sent leaves nothing behind', async () => {
    umbrel.start = () => {
      throw offline();
    };
    await priced();
    await activate(page, TO_USDT);
    expect(drawn()).toContain(words.nothing(offline().message));
    await close();
    await look();
    expect(find(page, SEE_USDT)).toBeDefined();
    expect(closedBy(shared(), 'send')).toBeNull();
  });
});

test('every request that is out when the connection is cut is given up once', async () => {
  const start = starting();
  await priced();
  await activate(page, TO_USDT);
  await cutOff();
  expect(drawn()).toContain(assetMessage('uncertain'));
  // Late, it says nothing any more.
  await start.is(conversionOf('starting'));
  expect(drawn()).toContain(assetMessage('uncertain'));
  expect(times('convert')).toBe(1);
});
