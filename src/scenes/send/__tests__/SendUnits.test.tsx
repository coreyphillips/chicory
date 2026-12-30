import React, { createRef } from 'react';
import { AppState, StyleSheet, Text, TextInput } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  DEMO_ASSETS,
  DemoWalletClient,
  assetMessage,
  parsePayment,
} from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  SendResult,
  SendReview,
} from '@beignet/wallet-core';
import { copy } from '../../../design/copy';
import { Odometer } from '../../../glyphs/Odometer';
import { SendScreen } from '../../../screens/Send';
import type { SendHandle } from '../../../screens/Send';
import {
  AUTO_PAY_OFF,
  setAutoPayPreference,
} from '../../../services/autoPayPreference';
import { setPaymentListLookup } from '../../../services/paykit';
import type { WalletAdapter } from '../../../services/wallet';
import { clearHeldRequests, holdRequest } from '../../../stage/heldRequests';
import { MASK } from '../../../theme';
import {
  activityOf,
  assetUnitOf,
  unitsReviewOf,
  unitsSentOf,
} from '../../../../test-support/fixtures';
import { mount } from '../../../../test-support/guard';
import { hashOf, invoiceOf } from '../../../../test-support/invoice';
import { enterAmount } from '../../../../test-support/keypad';
import {
  ACTIVATE,
  a11yText,
  activate,
  alerts,
  allText,
  drawnIn,
  field,
  find,
  holds,
  press,
} from '../../../../test-support/query';

/**
 * Send in a wallet that holds an asset: a Lightning invoice, its cost in units
 * at a price that runs out, and one hold that pays that very review. The
 * primary gives few prices, so each is one tap.
 */
const words = copy.send;
const usdt = assetUnitOf();
const units = (amount: string) => ({ unit: usdt, units: amount });
const FIELD = 'Amount in USDT';
const HOLD = 'Send 12.50 USDT';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
/** An invoice for 5,012 sats, and one for as much as its payer likes. */
const INVOICE = invoiceOf({ sats: 5_012, network: 'mainnet' });
const OPEN = invoiceOf({ seed: 1, network: 'mainnet' });

let opened: ReactTestRenderer[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
  clearHeldRequests();
});
afterEach(async () => {
  await act(async () => opened.forEach(tree => tree.unmount()));
  opened = [];
  jest.restoreAllMocks();
  jest.useRealTimers();
  setPaymentListLookup(null);
  setAutoPayPreference(AUTO_PAY_OFF);
});

const price = (over: Partial<SendReview> = {}) =>
  unitsReviewOf({ expiresAt: Date.now() + MINUTE, ...over });
const refusal = (code: string, message = assetMessage(code)) =>
  Object.assign(new Error(message), { code });

/** The wallet as somebody pays with it, with every way it is asked counted. */
function clientOf(over: Partial<Record<keyof WalletAdapter, unknown>> = {}) {
  const asked = {
    prepareSend: jest.fn(async (_input: object) => price()),
    send: jest.fn(async (_review: SendReview) => unitsSentOf('completed')),
    quoteMax: jest.fn().mockRejectedValue(new Error('No most here.')),
  };
  return Object.assign(asked, over) as unknown as Omit<
    WalletAdapter,
    keyof typeof asked
  > &
    typeof asked;
}

type Props = Partial<React.ComponentProps<typeof SendScreen>>;

const element = (client: WalletAdapter, props: Props = {}) => (
  <GestureHandlerRootView>
    <SendScreen
      client={client}
      asset={usdt}
      sendableUnits="170000"
      onActivity={() => {}}
      onRefresh={() => {}}
      onBusy={() => {}}
      {...props}
    />
  </GestureHandlerRootView>
);
const pass = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

/** Every way that a request comes into Send. */
const WAYS = ['typed', 'pasted', 'scanned', 'tapped', 'linked'] as const;

/** Send as `request` has come into it, by `way`. */
async function brought(
  way: (typeof WAYS)[number],
  request: string,
  client: WalletAdapter,
  props: Props = {},
) {
  const send = createRef<SendHandle>();
  const initialRequest = way === 'linked' ? request : '';
  const tree = await mount(
    element(client, { ref: send, initialRequest, ...props }),
  );
  opened.push(tree);
  if (way === 'typed') {
    const well = tree.root.findByType(TextInput).props;
    await act(async () => well.onChangeText(request));
    await act(async () => tree.root.findByType(TextInput).props.onBlur());
  }
  if (way === 'pasted') {
    jest.mocked(Clipboard.getString).mockResolvedValueOnce(request);
    await press(tree, words.paste);
  }
  if (way === 'scanned' || way === 'tapped') {
    const source = way === 'scanned' ? 'camera' : 'tap';
    await act(async () => send.current!.receive(request, source));
  }
  await pass(SECOND);
  return { tree, send };
}

/** Send with the review of the invoice for 5,012 sats up. */
async function toReview(client = clientOf(), props: Props = {}) {
  const { tree } = await brought('linked', INVOICE, client, props);
  await press(tree, words.review);
  return { tree, client };
}

const labelled = (tree: ReactTestRenderer, label: string | RegExp) =>
  tree.root.findAll(({ type, props }) => {
    const said = props.accessibilityLabel;
    if (typeof type !== 'string' || typeof said !== 'string') return false;
    return typeof label === 'string' ? said === label : label.test(said);
  });
/** The amounts the odometers of a tree draw, in turn. */
const drawn = (tree: ReactTestRenderer) =>
  tree.root
    .findAllByType(Odometer)
    .map(({ props: { sats } }) =>
      typeof sats === 'number' ? sats : { unit: sats.unit, units: sats.units },
    );
/** What a screen reader is told of the amount, or of the hold. */
const hintOf = (tree: ReactTestRenderer, label: string) =>
  labelled(tree, label)[0].props.accessibilityHint;
const told = (tree: ReactTestRenderer, label: string) =>
  holds(tree, label)[0].props.accessibilityValue.text;

describe('what can be paid', () => {
  test.each(WAYS)(
    'an invoice that is %s is reviewed at its price, and nothing goes along with it',
    async way => {
      for (const request of [
        INVOICE,
        `lightning:${INVOICE}`,
        INVOICE.toUpperCase(),
        `bitcoin:${ADDRESS}?lightning=${INVOICE}`,
        `bitcoin:${ADDRESS}?amount=0.00005012&lightning=${INVOICE}`,
      ]) {
        const client = clientOf();
        const { tree } = await brought(way, request, client);
        expect(alerts(tree)).toEqual([]);
        expect(client.prepareSend).not.toHaveBeenCalled();
        await press(tree, words.review);
        // Not its sats either: the wallet reads them from the invoice.
        expect(client.prepareSend.mock.calls).toStrictEqual([[{ request }]]);
        expect(holds(tree, HOLD)).toHaveLength(1);
      }
    },
  );

  test.each<[string, string, string?]>([
    ['an address', ADDRESS],
    ['a request without an invoice', `bitcoin:${ADDRESS}?amount=0.000042`],
    [
      'a link whose invoice does not read',
      `bitcoin:${ADDRESS}?amount=0.000042&lightning=lnbc1broken`,
      'PAYMENT_UNSUPPORTED link',
    ],
    [
      'an offer',
      'lno1zcss9mk8y3wkklfvevcrszlmu23kfrxh49px20665dqwmn4p72pksese',
    ],
    [
      'an LNURL',
      'LNURL1DP68GURN8GHJ7UM9WFMXJCM99E3K7MF0V9CXJ0M385EKVCENXC6R2C35XVUKXEFCV5MKVV34X5EKZD3EV56NYD3HXQURZEPEXEJXXEPNXSCRVWFNV9NXZCN9XQ6XYEFHVGCXXCMYXYMNSERXFQ5FNS',
    ],
    ['a Lightning address', 'sam@example.com'],
    [
      'a silent payment address',
      'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv',
    ],
  ])(
    '%s is refused as it comes, in the words the wallet has for it',
    async (_name, request, code = 'PAYMENT_UNSUPPORTED') => {
      const sentence = assetMessage(code);
      const demo = new DemoWalletClient({ unit: DEMO_ASSETS[0].assetId });
      await expect(demo.prepareSend({ request })).rejects.toMatchObject({
        code: 'PAYMENT_UNSUPPORTED',
        message: sentence,
      });
      for (const way of WAYS) {
        const client = clientOf();
        const { tree } = await brought(way, request, client);
        expect(alerts(tree)).toEqual([sentence]);
        expect(find(tree, words.review)).toBeUndefined();
        expect(client.prepareSend).not.toHaveBeenCalled();
        expect(client.quoteMax).not.toHaveBeenCalled();
      }
    },
  );

  test('a pubky is refused before anybody looks it up', async () => {
    const lookup = jest.fn();
    setPaymentListLookup(lookup);
    const pubky = '5jsjx1o6fzu6aeeo697r3i5rx15zq41kikcye8wtwdqm4nb4tryo';
    for (const way of WAYS) {
      const { tree } = await brought(way, pubky, clientOf());
      expect(alerts(tree)).toEqual([assetMessage('PAYMENT_UNSUPPORTED')]);
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  test('what does not read is refused as it is in bitcoin', async () => {
    const elsewhere = invoiceOf({ sats: 5_012, network: 'regtest' });
    for (const [request, sentence] of [
      ['hello', (parsePayment('hello') as { message: string }).message],
      [elsewhere, words.wrongNetwork],
    ]) {
      const { tree } = await brought('scanned', request, clientOf());
      expect(alerts(tree)).toEqual([sentence]);
    }
  });
});

describe('the amount', () => {
  test('that an invoice names stands in its sats, and cannot be changed', async () => {
    const { tree } = await brought('linked', INVOICE, clientOf());
    const [amount] = labelled(tree, copy.amount.field);
    expect(amount.props.accessibilityValue).toEqual({ text: '5,012 sats' });
    expect(amount.props.accessibilityHint).toBe(copy.amount.fixed);
    expect(labelled(tree, FIELD).length).toBe(0);
    expect(find(tree, copy.keypad.digits[1])).toBeUndefined();
  });

  test('is keyed in the unit of the asset where the invoice names none, and nothing offers sats, a share or all of it', async () => {
    const client = clientOf();
    const { tree } = await brought('linked', OPEN, client);
    const [amount] = labelled(tree, FIELD);
    expect(amount.props.accessibilityValue).toEqual({ text: '0 USDT' });
    expect(find(tree, copy.amount.point)).toBeDefined();
    expect(find(tree, words.reviewMax)).toBeUndefined();
    expect(allText(tree)).not.toMatch(/₿|%|\bsats?\b/);

    for (const nothing of ['', '.00']) {
      await enterAmount(tree, nothing, FIELD);
      expect(hintOf(tree, words.review)).toBe(words.amountWaits);
      expect(find(tree, words.review)).toBeUndefined();
    }
    await pass(MINUTE);
    expect(client.prepareSend).not.toHaveBeenCalled();
    expect(client.quoteMax).not.toHaveBeenCalled();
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
    const asset = assetUnitOf(over);
    const { tree } = await brought('linked', OPEN, client, {
      asset,
      sendableUnits: '18446744073709551615',
    });
    await enterAmount(tree, typed, `Amount in ${asset.ticker}`);
    await press(tree, words.review);
    // Never an amount in sats, or the wallet refuses what it is asked.
    expect(client.prepareSend.mock.calls).toStrictEqual([
      [{ request: OPEN, amountUnits: exact }],
    ]);
  });

  test('past the most that can be sent asks for no price', async () => {
    const client = clientOf();
    const { tree } = await brought('linked', OPEN, client);
    await enterAmount(tree, '1700.01', FIELD);
    const sentence = assetMessage('INSUFFICIENT_OUTBOUND');
    expect(hintOf(tree, FIELD)).toBe(sentence);
    expect(hintOf(tree, words.review)).toBe(sentence);
    expect(find(tree, words.review)).toBeUndefined();
    // The most itself may still go: only a price tells its fee.
    await enterAmount(tree, '1700', FIELD);
    expect(hintOf(tree, FIELD)).toBeUndefined();
    await press(tree, words.review);
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
  });

  const { feeOnTop } = words;
  const tooMuch = assetMessage('INSUFFICIENT_OUTBOUND');
  /** One wallet says so itself. The other does not, and its review tells. */
  const costsMore: [string, () => Promise<SendReview>][] = [
    [
      'the wallet refuses',
      async () => {
        throw refusal('INSUFFICIENT_OUTBOUND');
      },
    ],
    [
      'the wallet reviews all the same',
      async () => price({ units: '170000', totalUnits: '170850' }),
    ],
  ];

  test.each(costsMore)(
    'that fits alone and not with its fee, which %s, is never held to send',
    async (_name, prepareSend) => {
      const client = clientOf({ prepareSend: jest.fn(prepareSend) });
      const { tree } = await brought('linked', OPEN, client);
      await enterAmount(tree, '1700', FIELD);
      await press(tree, words.review);
      const sentence = `${tooMuch} ${feeOnTop}`;
      expect(alerts(tree)).toEqual([sentence]);
      expect(hintOf(tree, FIELD)).toBe(sentence);
      expect(labelled(tree, /^Send /).length).toBe(0);
      // Asking again would only cost another price: it waits for less.
      expect(find(tree, words.review)).toBeUndefined();
      await enterAmount(tree, '1690', FIELD);
      expect(alerts(tree)).toEqual([]);
      expect(find(tree, words.review)).toBeDefined();
      expect(client.prepareSend).toHaveBeenCalledTimes(1);
    },
  );

  test.each(costsMore)(
    'that an invoice names and that costs more than there is, which %s, is never held to send',
    async (_name, prepareSend) => {
      const client = clientOf({ prepareSend: jest.fn(prepareSend) });
      const { tree } = await brought('linked', INVOICE, client);
      await press(tree, words.review);
      expect(alerts(tree)).toEqual([tooMuch]);
      expect(labelled(tree, /^Send /).length).toBe(0);
      expect(find(tree, words.review)).toBeUndefined();
      // Once there is more to send, it can be asked for again.
      await act(async () =>
        tree.update(
          element(client, {
            initialRequest: INVOICE,
            sendableUnits: '9000000',
          }),
        ),
      );
      expect(alerts(tree)).toEqual([]);
      await press(tree, words.review);
      expect(client.prepareSend).toHaveBeenCalledTimes(2);
    },
  );

  test('is asked for where nobody knows how much can be sent', async () => {
    const client = clientOf();
    const { tree } = await brought('linked', OPEN, client, {
      sendableUnits: null,
    });
    await enterAmount(tree, '900000', FIELD);
    await press(tree, words.review);
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
  });

  test('says nothing of what the wallet holds, hidden or not', async () => {
    for (const masked of [false, true]) {
      const { tree } = await brought('linked', OPEN, clientOf(), { masked });
      for (const typed of ['12.5', '1700.01']) {
        await enterAmount(tree, typed, FIELD);
        expect(allText(tree)).not.toMatch(/1,?700\.00|1,?745|\bof this wallet/);
      }
    }
  });
});

describe('the review', () => {
  test('has the units, what they are to the recipient, both costs and the sum', async () => {
    const { tree } = await toReview();
    expect(drawn(tree)).toEqual([units('1250'), units('2'), units('1252')]);
    const seen = drawnIn(tree.root);
    expect(seen).toContain('5,012 sats');
    expect(seen).toContain('355 sats');
    expect(
      labelled(tree, '12.50 USDT. The recipient gets 5,012 sats.'),
    ).toHaveLength(1);
    const [fee] = labelled(tree, 'Lightning, Maximum fee');
    expect(fee.props.accessibilityValue).toEqual({
      text: '0.02 USDT, and 355 sats of this wallet’s bitcoin',
    });
    expect(told(tree, HOLD)).toBe(
      'Total including fee 12.52 USDT. Maximum fee 0.02 USDT, and 355 sats of this wallet’s bitcoin. The recipient gets 5,012 sats. Fee quote expires in 60s',
    );
  });

  test('has the units of the price, though they are fewer than were keyed', async () => {
    const client = clientOf({
      prepareSend: jest.fn(async () => price({ units: '1249' })),
    });
    const { tree } = await brought('linked', OPEN, client);
    await enterAmount(tree, '12.5', FIELD);
    await press(tree, words.review);
    expect(drawn(tree)[0]).toEqual(units('1249'));
    expect(holds(tree, 'Send 12.49 USDT')).toHaveLength(1);
  });

  test('says of no bitcoin that it goes along where the wallet names none', async () => {
    const client = clientOf({
      prepareSend: jest.fn(async () => price({ carrierSats: undefined })),
    });
    const { tree } = await toReview(client);
    const [fee] = labelled(tree, 'Lightning, Maximum fee');
    expect(fee.props.accessibilityValue).toEqual({ text: '0.02 USDT' });
    expect(a11yText(tree).join(' ')).not.toContain('bitcoin');
  });

  test('stands while the balance is hidden, since it is what is agreed to', async () => {
    const { tree } = await toReview(clientOf(), { masked: true });
    expect(drawn(tree)).toEqual([units('1250'), units('2'), units('1252')]);
    expect(allText(tree)).not.toContain(MASK);
  });

  test('is left to change the amount, and asked for again', async () => {
    const client = clientOf();
    const { tree } = await brought('linked', OPEN, client);
    await enterAmount(tree, '12.5', FIELD);
    await press(tree, words.review);
    await press(tree, words.edit);
    await enterAmount(tree, '13', FIELD);
    await press(tree, words.review);
    expect(client.prepareSend.mock.calls).toStrictEqual([
      [{ request: OPEN, amountUnits: '1250' }],
      [{ request: OPEN, amountUnits: '1300' }],
    ]);
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('the hold', () => {
  test('sends the review that is on the screen, once', async () => {
    const review = price();
    const client = clientOf({
      prepareSend: jest.fn(async () => review),
      send: jest.fn(() => new Promise(() => {})),
    });
    const { tree } = await toReview(client);
    const [hold] = holds(tree, HOLD);
    await act(async () => {
      hold.props.onAccessibilityAction(ACTIVATE);
      hold.props.onAccessibilityAction(ACTIVATE);
    });
    expect(client.send.mock.calls).toEqual([[review]]);
    // To the byte: the wallet compares it with the one that it gave.
    expect(JSON.stringify(client.send.mock.calls[0][0])).toBe(
      JSON.stringify(review),
    );
  });

  test('is gone once the price has run out, and a new one is held for again', async () => {
    const second = price({ id: 'second', expiresAt: Date.now() + 5 * MINUTE });
    const prepareSend = jest
      .fn()
      .mockResolvedValueOnce(price())
      .mockResolvedValueOnce(second);
    const { tree, client } = await toReview(clientOf({ prepareSend }));
    await pass(MINUTE);
    expect(labelled(tree, HOLD).length).toBe(0);
    await pass(MINUTE);
    // Nobody asked for another, so there is none.
    expect(prepareSend).toHaveBeenCalledTimes(1);
    await press(tree, words.refreshQuote);
    expect(prepareSend.mock.calls[1]).toStrictEqual([{ request: INVOICE }]);
    expect(client.send).not.toHaveBeenCalled();
    await activate(tree, HOLD);
    expect(client.send.mock.calls).toEqual([[second]]);
  });

  test('that ends after the price has sends nothing', async () => {
    const { tree, client } = await toReview();
    // As of a finger that was down while the app slept: its price has ended by
    // the clock, and nothing has drawn that yet.
    jest.setSystemTime(Date.now() + MINUTE);
    await activate(tree, HOLD);
    expect(client.send).not.toHaveBeenCalled();
    expect(find(tree, words.refreshQuote)).toBeDefined();
  });

  test.each(['QUOTE_EXPIRED', 'QUOTE_CHANGED'])(
    'refused with %s asks for a new price, by a tap',
    async code => {
      const send = jest.fn().mockRejectedValueOnce(refusal(code));
      const { tree, client } = await toReview(clientOf({ send }));
      await activate(tree, HOLD);
      expect(labelled(tree, HOLD).length).toBe(0);
      expect(client.prepareSend).toHaveBeenCalledTimes(1);
      await press(tree, words.refreshQuote);
      expect(holds(tree, HOLD)).toHaveLength(1);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
});

/** The history's row of the payment for that invoice. */
const row = (
  status: Activity['status'],
  over: Partial<Activity> = {},
): Activity =>
  activityOf('sent', status, {
    id: `payment:${hashOf(0)}`,
    reference: hashOf(0),
    paymentHash: hashOf(0),
    amountSats: 5_012,
    feeSats: 0,
    feeKnown: false,
    asset: { ...units('1250'), feeUnits: '2' },
    timestamp: Date.now(),
    ...over,
  });

describe('one payment', () => {
  test('whose end nobody knows holds its invoice, in units, by every way in', async () => {
    const send = jest.fn().mockResolvedValue(unitsSentOf('uncertain'));
    const { tree, client } = await toReview(clientOf({ send }));
    await activate(tree, HOLD);
    await pass(SECOND);
    expect(labelled(tree, words.unknown)).toHaveLength(1);
    expect(hintOf(tree, words.unknown)).toContain(words.checkActivity);
    expect(drawn(tree)).toEqual([units('1250')]);
    expect(labelled(tree, HOLD).length).toBe(0);
    expect(find(tree, words.review)).toBeUndefined();

    for (const way of WAYS) {
      const again = await brought(way, INVOICE, client, {
        activity: [row('uncertain')],
      });
      expect(hintOf(again.tree, words.unknown)).toContain(words.held);
      expect(drawn(again.tree)).toEqual([units('1250')]);
      expect(find(again.tree, words.review)).toBeUndefined();
    }
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('that is out for long shows what it sent until the history does', async () => {
    const send = jest.fn(() => new Promise<SendResult>(() => {}));
    const client = clientOf({ send });
    const { tree } = await brought('linked', OPEN, client);
    client.prepareSend.mockResolvedValue(price({ paymentHash: hashOf(1) }));
    await enterAmount(tree, '12.5', FIELD);
    await press(tree, words.review);
    await activate(tree, HOLD);
    await pass(5 * MINUTE);
    expect(labelled(tree, words.onItsWay)).toHaveLength(1);
    expect(drawn(tree)).toEqual([units('1250')]);
    expect(find(tree, words.review)).toBeUndefined();
  });

  test.each<[string, Activity['status'], string]>([
    ['went through', 'completed', words.sent],
    ['did not go through', 'failed', words.failed],
  ])(
    'whose end was not known says that it %s once the history has it',
    async (_name, status, title) => {
      const send = jest.fn().mockResolvedValue(unitsSentOf('uncertain'));
      const { tree, client } = await toReview(clientOf({ send }));
      await activate(tree, HOLD);
      const activity = [row(status, { timestamp: Date.now() + SECOND })];
      await act(async () =>
        tree.update(
          element(client, { initialRequest: INVOICE, activity, masked: false }),
        ),
      );
      expect(labelled(tree, title)).toHaveLength(1);
      expect(drawn(tree)).toEqual([units('1250')]);
    },
  );

  test.each(['ALREADY_SUBMITTED', 'ALREADY_PAID'])(
    'that the wallet knows of already (%s) is held, and not reviewed',
    async code => {
      const prepareSend = jest.fn().mockRejectedValue(refusal(code));
      const { tree, client } = await toReview(clientOf({ prepareSend }));
      await pass(SECOND);
      expect(hintOf(tree, words.unknown)).toContain(words.held);
      expect(find(tree, words.review)).toBeUndefined();
      expect(client.send).not.toHaveBeenCalled();
    },
  );

  test('that another quote had paid leaves the invoice held, with what the wallet says', async () => {
    const sentence =
      'This payment was started before, and how it ended is not known. Do not pay it again. Check Activity.';
    const send = jest.fn().mockRejectedValue(refusal('ALREADY_PAID', sentence));
    const { tree } = await toReview(clientOf({ send }));
    await activate(tree, HOLD);
    expect(hintOf(tree, words.unknown)).toContain(sentence);
    expect(find(tree, words.review)).toBeUndefined();
  });

  test('that is paid rests on its mark, in units', async () => {
    holdRequest(INVOICE, { status: 'completed', paymentHash: hashOf(0) });
    const { tree } = await brought('scanned', INVOICE, clientOf(), {
      activity: [row('completed')],
    });
    expect(hintOf(tree, words.paidAlready)).toBe(words.paid);
    expect(drawn(tree)).toEqual([units('1250')]);
  });
});

describe('the end', () => {
  /** What the result says of its fee: its label, and its amount. */
  const feeSaid = (tree: ReactTestRenderer) =>
    labelled(tree, /^(Fee paid|Reviewed fee)$/).map(({ props }) => [
      props.accessibilityLabel,
      props.accessibilityValue.text,
    ]);

  test.each<[SendResult['status'], string, string]>([
    ['completed', words.sent, words.feePaid],
    ['pending', words.onItsWay, words.reviewedFee],
    ['uncertain', words.unknown, words.reviewedFee],
    ['failed', words.failed, words.reviewedFee],
  ])('%s says the units and the fee', async (status, title, fee) => {
    const send = jest.fn().mockResolvedValue(unitsSentOf(status));
    const { tree } = await toReview(clientOf({ send }));
    await activate(tree, HOLD);
    expect(labelled(tree, title)).toHaveLength(1);
    expect(drawn(tree)).toEqual([units('1250')]);
    expect(feeSaid(tree)).toEqual([[fee, '0.02 USDT']]);
    expect(allText(tree)).not.toMatch(/₿|\bsats?\b/);
    // One with many decimals fits its row, and is not broken in two.
    const [shown] = tree.root
      .findAllByType(Text)
      .filter(text => drawnIn(text) === '0.02 USDT');
    expect(shown.props.numberOfLines).toBe(1);
    expect(shown.props.adjustsFontSizeToFit).toBe(true);
    expect(StyleSheet.flatten(shown.props.style).flexShrink).toBe(1);
  });

  test('failed says what the wallet says, and goes back to the invoice', async () => {
    const send = jest.fn().mockResolvedValue(unitsSentOf('failed'));
    const { tree, client } = await toReview(clientOf({ send }));
    await activate(tree, HOLD);
    expect(hintOf(tree, words.failed)).toContain(
      'The payment did not go through. Nothing was sent.',
    );
    await press(tree, words.failed);
    await press(tree, words.review);
    // Another price, and another hold.
    expect(client.prepareSend).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(holds(tree, HOLD)).toHaveLength(1);
  });

  test('hides its amounts with the balance, to the eye and to the ear', async () => {
    for (const status of ['completed', 'uncertain'] as const) {
      const send = jest.fn().mockResolvedValue(unitsSentOf(status));
      const { tree } = await toReview(clientOf({ send }), { masked: true });
      await activate(tree, HOLD);
      expect(drawnIn(tree.root)).toContain(MASK);
      expect(allText(tree)).not.toMatch(/\d\.\d\d/);
      expect(feeSaid(tree)[0][1]).toBe(copy.amount.hidden);
      clearHeldRequests();
    }
  });
});

describe('what the wallet refuses', () => {
  /** A sentence of its own, as wallet-core gives the module's. */
  const said = (code: string) => assetMessage(code);

  test.each<[string, 'request' | 'amount' | 'control', string?]>([
    [
      'PAYMENT_UNSUPPORTED',
      'request',
      'This request names its amount beside its invoice, and this wallet cannot pay that. Ask for an invoice with the amount in it.',
    ],
    ['BAD_INVOICE', 'request'],
    ['OWN_INVOICE', 'request'],
    ['RATE_TOO_COARSE', 'amount'],
    ['PRIMARY_LIMIT', 'amount'],
    ['AMOUNT_REQUIRED', 'amount'],
    ['PRIMARY_DAILY_LIMIT', 'control'],
    ['PEER_UNREACHABLE', 'control'],
    ['PEER_GAVE_NO_PRICE', 'control'],
    ['CHANNEL_BITCOIN_SHORT', 'control'],
    ['CHANNEL_PAYMENTS_FULL', 'control'],
    ['NO_ROUTE', 'control'],
    ['QUOTE_CHANGED', 'control'],
    ['SPENDING_LIMIT', 'control'],
    ['A_CODE_OF_TOMORROW', 'control'],
  ])(
    '%s is said, and is drawn beside the %s',
    async (code, target, sentence = said(code)) => {
      const prepareSend = jest.fn().mockRejectedValue(refusal(code, sentence));
      const client = clientOf({ prepareSend });
      const { tree } = await brought('linked', OPEN, client);
      await enterAmount(tree, '12.5', FIELD);
      await press(tree, words.review);
      expect(alerts(tree)).toEqual([sentence]);
      // A refused request goes back into its well. Only what is beside the way
      // on leaves it open, so that a tap asks again.
      expect(labelled(tree, FIELD)).toHaveLength(1);
      expect(!!find(tree, words.review)).toBe(target === 'control');
      if (target === 'amount') expect(hintOf(tree, FIELD)).toBe(sentence);
      expect(holds(tree, HOLD).length).toBe(0);
      expect(prepareSend).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['RATE_TOO_COARSE', 'PRIMARY_LIMIT'])(
    '%s of an amount that an invoice names is the invoice, not the amount',
    async code => {
      const sentence = assetMessage(`${code} invoice`);
      const prepareSend = jest.fn().mockRejectedValue(refusal(code, sentence));
      const { tree } = await toReview(clientOf({ prepareSend }));
      expect(alerts(tree)).toEqual([sentence]);
      expect(field(tree, words.request).props.value).toBe(INVOICE);
      expect(find(tree, words.review)).toBeUndefined();
    },
  );
});

test('Auto-pay pays nothing from a wallet that holds an asset, whatever it is set to', async () => {
  setAutoPayPreference({ on: true, share: 100, tapToPay: true });
  for (const way of ['scanned', 'tapped', 'linked'] as const) {
    for (const source of ['camera', 'tap'] as const) {
      const client = clientOf();
      await brought(way, INVOICE, client, { source });
      await pass(MINUTE);
      expect(client.prepareSend).not.toHaveBeenCalled();
      expect(client.send).not.toHaveBeenCalled();
    }
  }
});

describe('the prices that are asked for', () => {
  type Use = (
    tree: ReactTestRenderer,
    client: ReturnType<typeof clientOf>,
  ) => Promise<unknown>;
  const key = (tree: ReactTestRenderer, amount: string) =>
    enterAmount(tree, amount, FIELD);
  const review = (tree: ReactTestRenderer) => press(tree, words.review);

  /** Ten ordinary uses, with how often each asks for a price. */
  test.each<[string, number, string, Use]>([
    ['looking and leaving', 0, OPEN, async () => pass(MINUTE)],
    [
      'keying an amount and taking it back',
      0,
      OPEN,
      async tree => {
        await key(tree, '12.5');
        await key(tree, '');
      },
    ],
    ['asking what it costs', 1, INVOICE, async tree => review(tree)],
    [
      'paying',
      1,
      INVOICE,
      async tree => {
        await review(tree);
        await activate(tree, HOLD);
        await pass(MINUTE);
      },
    ],
    [
      'tapping Review twice at once',
      1,
      INVOICE,
      async tree => {
        const { onPress } = find(tree, words.review)!.props;
        await act(async () => {
          onPress();
          onPress();
        });
      },
    ],
    [
      'leaving the price for an hour',
      1,
      INVOICE,
      async tree => {
        await review(tree);
        await pass(60 * MINUTE);
      },
    ],
    [
      'leaving the app and coming back',
      1,
      INVOICE,
      async tree => {
        const heard = jest.mocked(AppState.addEventListener).mock.calls;
        await review(tree);
        for (const state of ['background', 'active'] as const) {
          await act(async () => heard.forEach(([, hear]) => hear(state)));
          await pass(5 * MINUTE);
        }
      },
    ],
    [
      'a refresh of the wallet while the price stands',
      1,
      INVOICE,
      async (tree, client) => {
        await review(tree);
        for (let read = 1; read <= 5; read += 1) {
          await act(async () =>
            tree.update(
              element(client, {
                initialRequest: INVOICE,
                quoteRevision: read,
                sendableUnits: String(170_000 + read),
              }),
            ),
          );
        }
      },
    ],
    [
      'changing the amount once',
      2,
      OPEN,
      async tree => {
        await key(tree, '12.5');
        await review(tree);
        await press(tree, words.edit);
        await key(tree, '13');
        await review(tree);
      },
    ],
    [
      'letting the price run out three times, and then paying',
      4,
      INVOICE,
      async tree => {
        await review(tree);
        for (let times = 0; times < 3; times += 1) {
          await pass(MINUTE);
          await press(tree, words.refreshQuote);
        }
        await activate(tree, HOLD);
      },
    ],
  ])('%s asks %d times', async (_name, asks, request, use) => {
    const client = clientOf();
    // With its primary there, which in bitcoin asks for the most as well.
    const there = { primaryConnected: true };
    const { tree } = await brought('linked', request, client, there);
    await use(tree, client);
    expect(client.prepareSend).toHaveBeenCalledTimes(asks);
    expect(client.quoteMax).not.toHaveBeenCalled();
  });

  test('end for a while with the ninth in a minute, and a tap a little later has one again', async () => {
    // A primary holds eight unused prices for a wallet, each until it ends.
    const given: number[] = [];
    const prepareSend = jest.fn(async () => {
      if (given.filter(ends => ends > Date.now()).length >= 8)
        throw refusal('PEER_GAVE_NO_PRICE');
      const next = price();
      given.push(next.expiresAt);
      return next;
    });
    const { tree } = await brought('linked', OPEN, clientOf({ prepareSend }));
    for (let times = 1; times <= 8; times += 1) {
      await key(tree, `12.${times}`);
      await review(tree);
      await press(tree, words.edit);
    }
    await key(tree, '12.9');
    await review(tree);
    const sentence = assetMessage('PEER_GAVE_NO_PRICE');
    expect(alerts(tree)).toEqual([sentence]);
    // What was keyed stays, and so does the way on.
    expect(labelled(tree, FIELD)[0].props.accessibilityValue).toEqual({
      text: '12.9 USDT',
    });
    await review(tree);
    expect(alerts(tree)).toEqual([sentence]);
    await pass(MINUTE);
    await review(tree);
    expect(holds(tree, HOLD)).toHaveLength(1);
  });
});
