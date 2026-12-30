import React from 'react';
import { AppState, Share, StyleSheet } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { DemoWalletClient, assetMessage } from '@beignet/wallet-core';
import type { AssetUnit, ReceiveStatus } from '@beignet/wallet-core';
import * as spoken from '../../../design/announce';
import { copy } from '../../../design/copy';
import { Glyph } from '../../../design/glyphs';
import type { GlyphName } from '../../../design/glyphs';
import { haptics } from '../../../design/haptics';
import { palette } from '../../../design/palette';
import { ExpiryRing } from '../../../glyphs/ExpiryRing';
import { Odometer } from '../../../glyphs/Odometer';
import { QrBloom } from '../../../glyphs/QrBloom';
import { ReceiveScreen } from '../../../screens/Receive';
import type { WalletAdapter } from '../../../services/wallet';
import {
  assetUnitOf,
  unitsQuoteOf,
  unitsReceiptOf,
  unitsRequestOf,
} from '../../../../test-support/fixtures';
import { mount } from '../../../../test-support/guard';
import { enterAmount } from '../../../../test-support/keypad';
import {
  alerts,
  allText,
  find,
  meaning,
  press,
  visibleText,
} from '../../../../test-support/query';
import { Unplugged } from '../../send/LoopingGlyphs';

/**
 * Receive in a wallet that holds an asset: an amount in its units, a price for
 * it that runs out, and a Lightning invoice, which says what arrived for it.
 * The primary gives few prices, so each is one tap.
 */
const words = copy.receive;
const usdt = assetUnitOf();
const FIELD = 'Amount in USDT';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const waiting: ReceiveStatus = {
  phase: 'waiting',
  receivedSats: 0,
  confirmedSats: 0,
  pendingSats: 0,
  txids: [],
};

beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** The wallet as somebody receives in it, with every way it is asked counted. */
function clientOf(over: Partial<Record<keyof WalletAdapter, unknown>> = {}) {
  const now = Date.now();
  const asked = {
    getConfig: jest.fn().mockResolvedValue({ offlineReceiveAvailable: true }),
    quoteReceive: jest.fn(async () =>
      unitsQuoteOf({ expiresAt: Date.now() + MINUTE }),
    ),
    receive: jest
      .fn()
      .mockResolvedValue(
        unitsRequestOf({ createdAt: now, expiresAt: now + 10 * MINUTE }),
      ),
    getReceiveStatus: jest.fn().mockResolvedValue(waiting),
  };
  return Object.assign(asked, over) as unknown as Omit<
    WalletAdapter,
    keyof typeof asked
  > &
    typeof asked;
}

const refusal = (code: string) =>
  Object.assign(new Error(assetMessage(code)), { code });

const screen = (
  client: WalletAdapter,
  props: Partial<React.ComponentProps<typeof ReceiveScreen>> = {},
) =>
  mount(
    <ReceiveScreen
      client={client}
      asset={usdt}
      receivableUnits="50000"
      primaryOfflineAvailable={false}
      onActivity={() => {}}
      onBusy={() => {}}
      {...props}
    />,
  );
const leave = (tree: ReactTestRenderer) => act(async () => tree.unmount());
const pass = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
/** The app sleeps for `ms`, and is looked at again. */
const sleep = (ms: number) => {
  jest.setSystemTime(Date.now() + ms);
  return pass(SECOND);
};
/** Asked before the screen opens, brings the app back to the front of it. */
const returning = () => {
  const heard = jest.spyOn(AppState, 'addEventListener');
  heard.mockClear();
  return async () => {
    await act(async () =>
      heard.mock.calls.forEach(([, listener]) => listener('active')),
    );
    await pass(10 * SECOND);
  };
};

const toPrice = async (tree: ReactTestRenderer, amount = '12.5') => {
  await enterAmount(tree, amount, FIELD);
  await press(tree, words.continue);
};
const toRequest = async (tree: ReactTestRenderer) => {
  await toPrice(tree);
  await press(tree, words.create);
};

const labelled = (tree: ReactTestRenderer, label: string | RegExp) =>
  tree.root.findAll(({ type, props }) => {
    const said = props.accessibilityLabel;
    if (typeof type !== 'string' || typeof said !== 'string') return false;
    return typeof label === 'string' ? said === label : label.test(said);
  });
/** Every drawing of `memo`, whose own function is what is in the tree. */
const each = (tree: ReactTestRenderer, memo: object) =>
  tree.root.findAll(({ type }) => type === (memo as { type: unknown }).type);
const glyphs = (tree: ReactTestRenderer) =>
  each(tree, Glyph).map(({ props }) => props.name as GlyphName);
/** Whether a control is dimmed, so that a finger does nothing there. */
const waits = (tree: ReactTestRenderer, label: string) =>
  !!find(tree, label)!.props.accessibilityState.disabled;
/** The amounts the odometers of a tree draw, in turn. */
const drawn = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Odometer).map(({ props }) => props.sats);
const units = (amount: string) => ({ unit: usdt, units: amount });

describe('the amount', () => {
  test('is keyed in the unit of the asset, with its point, and nothing makes a request without one', async () => {
    const client = clientOf();
    const tree = await screen(client);
    const [amount] = labelled(tree, FIELD);
    expect(amount.props.accessibilityValue).toEqual({ text: '0 USDT' });
    expect(find(tree, copy.amount.point)).toBeDefined();
    // No amounts in sats to choose from, no open request and none for offline.
    for (const preset of ['1,000', '10,000', '50,000']) {
      expect(find(tree, preset)).toBeUndefined();
    }
    expect(glyphs(tree)).not.toContain('infinity');
    expect(glyphs(tree)).not.toContain('moon');
    expect(labelled(tree, words.offline).length).toBe(0);
    expect(allText(tree)).not.toMatch(/₿|\bsats?\b/);

    for (const nothing of ['', '.00']) {
      await enterAmount(tree, nothing, FIELD);
      expect(waits(tree, words.continue)).toBe(true);
      await press(tree, words.continue);
    }
    expect(client.quoteReceive).not.toHaveBeenCalled();
    await leave(tree);
  });

  test.each<[string, Partial<AssetUnit>, string, string]>([
    ['two decimals', {}, '1234.5', '123450'],
    ['none', { decimals: 0, ticker: 'PTS' }, '1234', '1234'],
    [
      'more figures than a number holds',
      { decimals: 8, ticker: 'BIGT' },
      '123456789012.12345678',
      '12345678901212345678',
    ],
  ])('of %s is handed over to the unit', async (_name, over, typed, exact) => {
    const client = clientOf();
    const unit = assetUnitOf(over);
    const tree = await screen(client, {
      asset: unit,
      receivableUnits: '18446744073709551615',
    });
    expect(!!find(tree, copy.amount.point)).toBe(!!unit.decimals);
    await enterAmount(tree, typed, `Amount in ${unit.ticker}`);
    await press(tree, words.continue);
    // Nothing else, or the wallet refuses what it is asked.
    expect(client.quoteReceive.mock.calls).toEqual([
      [{ amountUnits: exact, description: '' }],
    ]);
    await leave(tree);
  });

  /** What stands after the `≤` over the amount. */
  const strip = (tree: ReactTestRenderer) => {
    const [, most] = visibleText(tree).join('\n').split('≤\n');
    return most?.split('\n')[0];
  };

  test('says how much can arrive before one is keyed, and asks for no more', async () => {
    const client = clientOf();
    const tree = await screen(client);
    expect(strip(tree)).toBe('500.00 USDT');
    expect(
      labelled(tree, 'You can receive up to 500.00 USDT right now.'),
    ).toHaveLength(1);
    await enterAmount(tree, '500.01', FIELD);
    const sentence = assetMessage('INSUFFICIENT_INBOUND');
    expect(labelled(tree, sentence)).toHaveLength(1);
    expect(labelled(tree, FIELD)[0].props.accessibilityHint).toBe(sentence);
    await press(tree, words.continue);
    expect(client.quoteReceive).not.toHaveBeenCalled();
    // The last unit of it still fits.
    await enterAmount(tree, '500', FIELD);
    expect(labelled(tree, sentence).length).toBe(0);
    await press(tree, words.continue);
    expect(client.quoteReceive).toHaveBeenCalledTimes(1);
    await leave(tree);
  });

  test('keeps the most to itself while the balance is hidden, and holds to it', async () => {
    const tree = await screen(clientOf(), { hidden: true });
    for (const [typed, over] of [
      ['', false],
      ['500.01', true],
      ['500', false],
    ] as const) {
      if (typed) await enterAmount(tree, typed, FIELD);
      expect(strip(tree)).toBeUndefined();
      expect(labelled(tree, /up to/).length).toBe(0);
      expect(labelled(tree, copy.amount.required)).toHaveLength(typed ? 0 : 1);
      expect(labelled(tree, FIELD)[0].props.accessibilityHint).toBe(
        over ? assetMessage('INSUFFICIENT_INBOUND') : undefined,
      );
      expect(waits(tree, words.continue)).toBe(!typed || over);
    }
    await leave(tree);
  });

  test('fills the slot with its step, so the way on is never drawn past the end of it', async () => {
    // Android can keep the first size of a view that is about to enter. The
    // step grew as the slot was measured, and Continue took no touch then.
    const tree = await screen(clientOf());
    const entering: ReactTestInstance[] = [];
    for (let at = find(tree, words.continue)!.parent; at; at = at.parent) {
      if (at.props.entering) entering.push(at);
    }
    expect(entering.length).toBeGreaterThan(0);
    for (const { props } of entering) {
      expect(StyleSheet.flatten(props.style)).toMatchObject({ flexGrow: 1 });
    }
    await leave(tree);
  });

  test('is asked for where nobody knows how much can arrive', async () => {
    const client = clientOf();
    const tree = await screen(client, { receivableUnits: null });
    expect(strip(tree)).toBeUndefined();
    expect(labelled(tree, copy.amount.required)).toHaveLength(1);
    await toPrice(tree, '900000');
    expect(client.quoteReceive).toHaveBeenCalledTimes(1);
    await leave(tree);
  });
});

describe('the price', () => {
  test('is for the amount, with the fee, what is left of it and the sats of its payer', async () => {
    const client = clientOf({
      quoteReceive: jest.fn(async () =>
        unitsQuoteOf({
          openingFeeUnits: '30',
          netUnits: '1220',
          expiresAt: Date.now() + MINUTE,
        }),
      ),
    });
    const tree = await screen(client);
    await toPrice(tree);
    expect(drawn(tree)).toEqual([units('1250'), units('30'), units('1220')]);
    expect(visibleText(tree)).toContain('5,012 sats');
    expect(find(tree, words.editAmount)!.props.accessibilityValue).toEqual({
      text: 'Requested, 12.50 USDT. The payer sees 5,012 sats.',
    });
    // A channel that is made for it costs something.
    expect(
      labelled(tree, `Receive fee, 0.30 USDT ${words.justInTime}`).length,
    ).toBeGreaterThan(0);
    expect(labelled(tree, 'You receive, 12.20 USDT')).toHaveLength(1);
    expect(glyphs(tree)).toContain('sprout');
    await leave(tree);
  });

  test('without a fee says 0, as in bitcoin, and comes over the channel there is', async () => {
    const tree = await screen(clientOf());
    await toPrice(tree);
    expect(drawn(tree)).toEqual([units('1250'), units('0'), units('1250')]);
    expect(labelled(tree, 'Receive fee, 0.00 USDT').length).toBeGreaterThan(0);
    expect(glyphs(tree)).toContain('bolt');
    expect(glyphs(tree)).not.toContain('sprout');
    await leave(tree);
  });

  test('that ran out makes nothing, and is asked for again by a tap alone', async () => {
    const client = clientOf();
    const tree = await screen(client);
    await toPrice(tree);
    await pass(MINUTE + SECOND);
    expect(find(tree, words.create)).toBeUndefined();
    await pass(60 * MINUTE);
    expect(client.receive).not.toHaveBeenCalled();
    expect(client.quoteReceive).toHaveBeenCalledTimes(1);
    await press(tree, words.refreshQuote);
    expect(client.quoteReceive.mock.calls).toEqual([
      [{ amountUnits: '1250', description: '' }],
      [{ amountUnits: '1250', description: '' }],
    ]);
    expect(find(tree, words.create)).toBeDefined();
    await leave(tree);
  });

  test('that the wallet calls run out first keeps its place, with refresh', async () => {
    const client = clientOf({
      receive: jest.fn().mockRejectedValue(refusal('QUOTE_EXPIRED')),
    });
    const tree = await screen(client);
    await toRequest(tree);
    expect(find(tree, words.create)).toBeUndefined();
    expect(find(tree, words.refreshQuote)).toBeDefined();
    expect(client.quoteReceive).toHaveBeenCalledTimes(1);
    await leave(tree);
  });

  test.each([
    [
      'the answer to Create is lost',
      'CONTROLLER_OFFLINE',
      'Cannot reach this Umbrel wallet. Check its connection and try again.',
    ],
    [
      'the Umbrel has restarted since',
      'INVALID_REVIEW',
      'Review this receive request again.',
    ],
  ])(
    'goes back to the amount when %s, and a tap asks for another',
    async (_name, code, said) => {
      const client = clientOf();
      client.receive.mockRejectedValueOnce(
        Object.assign(new Error(said), { code }),
      );
      const tree = await screen(client);
      await toRequest(tree);
      expect(alerts(tree)).toEqual([said]);
      expect(labelled(tree, FIELD)[0].props.accessibilityValue).toEqual({
        text: '12.5 USDT',
      });
      await pass(5 * MINUTE);
      expect(client.quoteReceive).toHaveBeenCalledTimes(1);
      expect(client.receive).toHaveBeenCalledTimes(1);
      await press(tree, words.continue);
      await press(tree, words.create);
      expect(client.quoteReceive).toHaveBeenCalledTimes(2);
      expect(each(tree, QrBloom)).toHaveLength(1);
      expect(alerts(tree)).toEqual([]);
      await leave(tree);
    },
  );

  /** Ten ways to receive once, and how many prices each asks the primary for. */
  test.each<[string, (tree: ReactTestRenderer) => Promise<void>, number]>([
    ['looking and leaving', async () => {}, 0],
    [
      'keying an amount and taking it back',
      async tree => {
        await enterAmount(tree, '123.45', FIELD);
        await enterAmount(tree, '', FIELD);
        await enterAmount(tree, '12.5', FIELD);
      },
      0,
    ],
    ['asking what it costs', toPrice, 1],
    ['making a request', toRequest, 1],
    [
      'tapping Continue twice at once',
      async tree => {
        await enterAmount(tree, '12.5', FIELD);
        const { onPress } = find(tree, words.continue)!.props;
        await act(async () => {
          onPress();
          onPress();
        });
      },
      1,
    ],
    [
      'leaving the price for an hour',
      async tree => {
        await toPrice(tree);
        await sleep(60 * MINUTE);
      },
      1,
    ],
    [
      'leaving the app at the price and coming back',
      async tree => {
        await toPrice(tree);
        AppState.currentState = 'background';
        await pass(5 * MINUTE);
        AppState.currentState = 'active';
        await pass(SECOND);
      },
      1,
    ],
    [
      'leaving the request until it has run out',
      async tree => {
        await toRequest(tree);
        await sleep(60 * MINUTE);
      },
      1,
    ],
    [
      'changing the amount once',
      async tree => {
        await toPrice(tree);
        await press(tree, words.editAmount);
        await toPrice(tree, '20');
      },
      2,
    ],
    [
      'letting the price run out three times',
      async tree => {
        await toPrice(tree);
        for (let times = 0; times < 3; times++) {
          await pass(MINUTE + SECOND);
          await press(tree, words.refreshQuote);
        }
        await press(tree, words.create);
      },
      4,
    ],
  ])(
    'is asked for by %s as often as it was tapped for',
    async (_name, use, asks) => {
      const client = clientOf();
      const tree = await screen(client);
      await use(tree);
      expect(client.quoteReceive).toHaveBeenCalledTimes(asks);
      await leave(tree);
    },
  );
});

describe('what the wallet refuses', () => {
  const refused = async (code: string, props = {}) => {
    const client = clientOf({
      quoteReceive: jest.fn().mockRejectedValue(refusal(code)),
    });
    const tree = await screen(client, props);
    return { client, tree };
  };

  test.each(['PRIMARY_LIMIT', 'RATE_TOO_COARSE'])(
    '%s is of the amount, and waits for another',
    async code => {
      const { client, tree } = await refused(code);
      await toPrice(tree);
      const [amount] = labelled(tree, FIELD);
      expect(amount.props.accessibilityHint).toBe(assetMessage(code));
      expect(alerts(tree)).toEqual([assetMessage(code)]);
      expect(waits(tree, words.continue)).toBe(true);
      expect(client.quoteReceive).toHaveBeenCalledTimes(1);
      await enterAmount(tree, '12', FIELD);
      expect(alerts(tree)).toEqual([]);
      await press(tree, words.continue);
      expect(client.quoteReceive).toHaveBeenCalledTimes(2);
      await leave(tree);
    },
  );

  test('units that an earlier price holds may be free at any time, so the way on stays open', async () => {
    let left = 50_000;
    const client = clientOf();
    const priced = client.quoteReceive.getMockImplementation()!;
    // The primary keeps the units of a price aside for ten minutes.
    client.quoteReceive.mockImplementation(async (...[ask]: any[]) => {
      if (Number(ask.amountUnits) > left) throw refusal('INSUFFICIENT_INBOUND');
      left -= Number(ask.amountUnits);
      return priced();
    });
    const tree = await screen(client);
    await toPrice(tree, '300');
    await pass(MINUTE + SECOND);
    await press(tree, words.refreshQuote);
    expect(alerts(tree)).toEqual([words.unitsHeld]);
    expect(waits(tree, words.continue)).toBe(false);
    left = 50_000;
    await pass(10 * MINUTE);
    expect(client.quoteReceive).toHaveBeenCalledTimes(2);
    await press(tree, words.continue);
    expect(find(tree, words.create)).toBeDefined();
    await leave(tree);
  });

  test('and where nobody knew the most, it is not said that any are held', async () => {
    const { tree } = await refused('INSUFFICIENT_INBOUND', {
      receivableUnits: undefined,
    });
    await toPrice(tree);
    expect(alerts(tree)).toEqual([assetMessage('INSUFFICIENT_INBOUND')]);
    expect(waits(tree, words.continue)).toBe(false);
    await leave(tree);
  });

  test('a primary that is away is honey, felt as a warning, and asked again by a tap', async () => {
    const warned = jest.spyOn(haptics, 'warning');
    const wrong = jest.spyOn(haptics, 'error');
    const { client, tree } = await refused('PEER_UNREACHABLE');
    await toPrice(tree);
    expect(alerts(tree)).toEqual([assetMessage('PEER_UNREACHABLE')]);
    expect(each(tree, Unplugged)).toHaveLength(1);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(wrong).not.toHaveBeenCalled();
    await pass(5 * MINUTE);
    expect(client.quoteReceive).toHaveBeenCalledTimes(1);
    await press(tree, words.continue);
    expect(client.quoteReceive).toHaveBeenCalledTimes(2);
    await leave(tree);
  });

  test.each([
    'PEER_CHANNEL_BITCOIN_SHORT',
    'PEER_GAVE_NO_PRICE',
    'PRIMARY_DAILY_LIMIT',
    'SWITCH_IN_PROGRESS',
  ])('%s is said beside the way on, in its own words', async code => {
    const { tree } = await refused(code);
    await toPrice(tree);
    expect(alerts(tree)).toEqual([assetMessage(code)]);
    expect(labelled(tree, FIELD)[0].props.accessibilityHint).toBeUndefined();
    await leave(tree);
  });

  test('the same words of a wallet in bitcoin refuse no amount, as before', async () => {
    const { tree } = await refused('INSUFFICIENT_INBOUND', {
      asset: null,
      receivableSats: 10_000,
    });
    await enterAmount(tree, '1000');
    await press(tree, words.continue);
    expect(alerts(tree)).toEqual([assetMessage('INSUFFICIENT_INBOUND')]);
    const [amount] = labelled(tree, copy.amount.field);
    expect(amount.props.accessibilityHint).toBeUndefined();
    await leave(tree);
  });
});

describe('the request', () => {
  const invoice = unitsRequestOf().bolt11;

  test('is the invoice alone, for its units and with the sats its payer sees', async () => {
    const shared = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    const copied = jest.spyOn(Clipboard, 'setString');
    const client = clientOf();
    const tree = await screen(client);
    await toRequest(tree);
    // The price goes back as it came.
    expect(client.receive).toHaveBeenCalledWith(
      await client.quoteReceive.mock.results[0].value,
    );
    expect(each(tree, QrBloom)[0].props.value).toBe(invoice);
    await press(tree, words.share);
    expect(shared).toHaveBeenCalledWith({ message: invoice });
    await press(tree, words.copy);
    expect(copied).toHaveBeenCalledWith(invoice);
    expect(drawn(tree)).toEqual([units('1250')]);
    expect(visibleText(tree)).toContain('5,012 sats');
    expect(
      labelled(tree, 'Your request, 12.50 USDT. The payer sees 5,012 sats.'),
    ).toHaveLength(1);
    expect(labelled(tree, words.lightningOnly)).toHaveLength(1);
    expect(glyphs(tree)).not.toContain('chain');
    expect(glyphs(tree)).not.toContain('infinity');
    await leave(tree);
  });

  test('says when it runs out, and then cannot be given to anybody', async () => {
    const tree = await screen(clientOf());
    await toRequest(tree);
    const { createdAt, expiresAt } = tree.root.findByType(ExpiryRing).props;
    expect(expiresAt - createdAt).toBe(10 * MINUTE);
    const [rails] = labelled(tree, words.lightningOnly);
    expect(rails.props.accessibilityValue.text).toBe(words.expiresIn(10));
    await sleep(10 * MINUTE);
    expect(each(tree, QrBloom)[0].props.state).toBe('expired');
    expect(labelled(tree, words.expired)).toHaveLength(1);
    for (const way of [words.share, words.copy]) {
      expect(find(tree, way)).toBeUndefined();
    }
    // Another one begins with no amount.
    await press(tree, words.createAnother);
    expect(labelled(tree, FIELD)[0].props.accessibilityValue.text).toBe(
      '0 USDT',
    );
    await leave(tree);
  });
});

describe('what arrived', () => {
  /** The request on screen, and then `status` for it. */
  const arrives = async (
    status: ReceiveStatus,
    props: Partial<React.ComponentProps<typeof ReceiveScreen>> = {},
  ) => {
    const getReceiveStatus = jest.fn().mockResolvedValue(waiting);
    const tree = await screen(clientOf({ getReceiveStatus }), {
      completionsFelt: true,
      ...props,
    });
    await toRequest(tree);
    getReceiveStatus.mockResolvedValue(status);
    await pass(2 * SECOND);
    return { tree, getReceiveStatus };
  };
  const mark = (tree: ReactTestRenderer): ReactTestInstance =>
    labelled(tree, /received\.|taken back/)[0];

  test('is the units, counted up from none of them, and read once', async () => {
    const onRefresh = jest.fn();
    const { tree, getReceiveStatus } = await arrives(
      unitsReceiptOf('completed'),
      { onRefresh },
    );
    onRefresh.mockClear();
    const reads = getReceiveStatus.mock.calls.length;
    expect(drawn(tree)).toEqual([
      expect.objectContaining({ unit: usdt, units: '0' }),
    ]);
    await pass(SECOND);
    expect(drawn(tree)).toEqual([expect.objectContaining(units('1250'))]);
    expect(mark(tree).props.accessibilityLabel).toBe(
      'Payment received. 12.50 USDT received.',
    );
    expect(allText(tree)).not.toMatch(/₿|\bsats?\b/);
    await pass(10 * SECOND);
    expect(getReceiveStatus).toHaveBeenCalledTimes(reads);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(find(tree, words.share)).toBeUndefined();
    await leave(tree);
  });

  test('is told once the app is back and the wallet in reach, however long that took', async () => {
    const getReceiveStatus = jest.fn().mockResolvedValue(waiting);
    const tree = await screen(clientOf({ getReceiveStatus }));
    await toRequest(tree);
    AppState.currentState = 'background';
    await pass(10 * SECOND);
    expect(getReceiveStatus).toHaveBeenCalledTimes(1);
    // It is paid meanwhile, and then its time is up.
    await sleep(60 * MINUTE);
    AppState.currentState = 'active';
    getReceiveStatus.mockRejectedValue(refusal('NETWORK_ERROR'));
    await pass(10 * SECOND);
    getReceiveStatus.mockResolvedValue(unitsReceiptOf('completed'));
    await pass(4 * SECOND);
    expect(mark(tree).props.accessibilityLabel).toBe(
      'Payment received. 12.50 USDT received.',
    );
    await leave(tree);
  });

  test.each([
    ['completed', `Payment received. ${copy.amount.hidden} received.`],
    ['failed', `${copy.detail.takenBack} ${copy.amount.hidden}`],
  ] as const)(
    '%s, is hidden with the balance, and so is which asset it is',
    async (phase, said) => {
      const { tree } = await arrives(unitsReceiptOf(phase), { hidden: true });
      await pass(SECOND);
      expect(mark(tree).props.accessibilityLabel).toBe(said);
      expect(allText(tree)).not.toMatch(/USDT|12\.5|1250|5,?012/);
      await leave(tree);
    },
  );

  test('and was taken back on chain says so once, and is not celebrated', async () => {
    const warned = jest.spyOn(haptics, 'warning');
    const came = jest.spyOn(haptics, 'incoming');
    const said = jest.spyOn(spoken, 'announce');
    const { tree, getReceiveStatus } = await arrives(unitsReceiptOf('failed'));
    await pass(SECOND);
    expect(mark(tree).props.accessibilityLabel).toBe(
      `${copy.detail.takenBack} 12.50 USDT`,
    );
    expect(glyphs(tree)).toContain('rewind');
    expect(tree.root.findByType(Odometer).props).toMatchObject({
      sats: units('1250'),
      color: palette.dust,
    });
    expect(warned).toHaveBeenCalledTimes(1);
    expect(came).not.toHaveBeenCalled();
    expect(said.mock.calls.map(([text]) => text)).toEqual([
      copy.detail.takenBack,
    ]);
    const reads = getReceiveStatus.mock.calls.length;
    await pass(10 * SECOND);
    expect(getReceiveStatus).toHaveBeenCalledTimes(reads);
    await leave(tree);
  });

  test('is asked for once more each time the app is back, in case it was taken back since', async () => {
    const comeBack = returning();
    const onRefresh = jest.fn();
    const { tree, getReceiveStatus } = await arrives(
      unitsReceiptOf('completed'),
      { onRefresh },
    );
    await pass(SECOND);
    getReceiveStatus.mockClear();
    onRefresh.mockClear();
    const felt = [
      jest.spyOn(haptics, 'warning'),
      jest.spyOn(haptics, 'incoming'),
    ];
    const said = jest.spyOn(spoken, 'announce');

    // Still there, and then nobody to ask: it stands, and nothing is said.
    await comeBack();
    getReceiveStatus.mockRejectedValue(refusal('NETWORK_ERROR'));
    await comeBack();
    expect(getReceiveStatus).toHaveBeenCalledTimes(2);
    expect(mark(tree).props.accessibilityLabel).toBe(
      'Payment received. 12.50 USDT received.',
    );
    expect(alerts(tree)).toEqual([]);
    expect(said).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();

    getReceiveStatus.mockResolvedValue(unitsReceiptOf('failed'));
    await comeBack();
    expect(mark(tree).props.accessibilityLabel).toBe(
      `${copy.detail.takenBack} 12.50 USDT`,
    );
    expect(said.mock.calls.map(([text]) => text)).toEqual([
      copy.detail.takenBack,
    ]);
    expect(felt.map(({ mock }) => mock.calls.length)).toEqual([1, 0]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // That is the end of it.
    await comeBack();
    expect(getReceiveStatus).toHaveBeenCalledTimes(3);
    await leave(tree);
  });
});

describe('with wallet-core itself, as the preview runs it', () => {
  const started = async (receiveEnds: 'paid' | 'lost' | 'expired') => {
    const client = new DemoWalletClient({
      unit: DemoUnit,
      receiveEnds,
    });
    const snapshot = await client.snapshot();
    const unit = snapshot.unit as AssetUnit;
    const tree = await screen(client as unknown as WalletAdapter, {
      asset: unit,
      receivableUnits: snapshot.assetReceive!.maxUnits,
    });
    await enterAmount(tree, '12.5', `Amount in ${unit.ticker}`);
    await press(tree, words.continue);
    await press(tree, words.create);
    return tree;
  };
  /** The dollar of its preview. */
  const DemoUnit = 'de0d011a'.repeat(8);

  test('a request is made at its price and paid', async () => {
    const tree = await started('paid');
    expect(meaning(tree)).toContain('Your request, 12.50 DEMO');
    await pass(8 * SECOND);
    expect(meaning(tree)).toContain('Payment received. 12.50 DEMO received.');
    await pass(SECOND);
    expect(drawn(tree)).toEqual([expect.objectContaining({ units: '1250' })]);
    await leave(tree);
  });

  test('one that is taken back after it was paid says so once the app is back', async () => {
    const comeBack = returning();
    const tree = await started('lost');
    await pass(8 * SECOND);
    expect(meaning(tree)).toContain('Payment received. 12.50 DEMO received.');
    await pass(MINUTE);
    expect(meaning(tree)).toContain('Payment received. 12.50 DEMO received.');
    await comeBack();
    expect(meaning(tree)).toContain(`${copy.detail.takenBack} 12.50 DEMO`);
    expect(meaning(tree)).not.toContain('Payment received.');
    await leave(tree);
  });

  test('one that nobody pays runs out', async () => {
    const tree = await started('expired');
    await sleep(11 * MINUTE);
    expect(labelled(tree, words.expired)).toHaveLength(1);
    await leave(tree);
  });
});
