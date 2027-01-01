/**
 * A wallet in an asset, and one that switches between units (REDESIGN.md 5 and
 * 6). First the screens as the app's own stage draws them, over the shared
 * fixtures, with Send and Receive in units, and all that makes a switch from
 * Settings on a phone that is paired with such a wallet. Then the parts at their
 * extremes, over what wallet-core's demo client holds of an asset: the balance
 * over its split, the keypad that enters an amount, and Activity's rows, one of
 * them a switch from bitcoin, each put together here as its screen puts it
 * together.
 */
import React, { useEffect, useState } from 'react';
import type { ComponentProps, ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  DEMO_ASSETS,
  DemoWalletClient,
  assetMessage,
  refusalMessage,
} from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  Conversion,
  ReceiveQuote,
  SendResult,
  SendReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import type { Amount, AssetAmount } from '../../src/amount';
import { copy } from '../../src/design/copy';
import { Odometer } from '../../src/glyphs/Odometer';
import type { OdometerVariant } from '../../src/glyphs/Odometer';
import { Vessel } from '../../src/glyphs/Vessel';
import { ActivityRow } from '../../src/scenes/activity/ActivityRow';
import { amountsOf } from '../../src/scenes/activity/visual';
import { AmountReadout } from '../../src/scenes/keypad/AmountReadout';
import type { WalletAdapter } from '../../src/services/wallet';
import { HOME } from '../../src/stage/layout';
import { space } from '../../src/theme';
import {
  activityOf,
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  inAssetOf,
  receiptOf,
  requestOf,
  shutFor,
  unitsQuoteOf,
  unitsReceiptOf,
  unitsRequestOf,
  unitsReviewOf,
  unitsSentOf,
} from '../../test-support/fixtures';
import { invoiceOf } from '../../test-support/invoice';
import { Paired, feeHigh, priceOf } from '../../test-support/paired';
import type { PairedUmbrel } from '../../test-support/paired';
import { ADDRESS, MAINNET, never, onMainnet, present } from './fakes';
import { changing, glyph, touched } from './glyphs';
import { press } from './shots';
import type { Shot, Step } from './shots';
import { hideBalance, open, wallet } from './staged';
import type { OnWallet } from './staged';

const [DOLLAR] = DEMO_ASSETS;
/** As many decimals and as long a name as the figures have to share a line with. */
const EIGHT: AssetUnit = { ...DOLLAR, decimals: 8 };
const LONG: AssetUnit = { ...DOLLAR, ticker: 'WMWMWMWMWMWMWMWM' };
const LONG_EIGHT: AssetUnit = { ...LONG, decimals: 8 };
/** All that is known of an asset until a module says what it is called. */
const NAMELESS: AssetUnit = {
  ...DOLLAR,
  name: null,
  ticker: null,
  decimals: null,
  source: null,
};
/** The most units an asset can have, 20 digits of them. */
const MOST = '18446744073709551615';

const of = (
  units: string | null,
  unit: AssetAmount['unit'] = DOLLAR,
): AssetAmount => ({ unit, units });

// The screens.

const USDT = assetUnitOf();
const UNNAMED = assetUnitOf({ name: null, ticker: null });

/** A switch of `phase` as Activity has it. */
const switchRow = (
  phase: Conversion['phase'],
  status: Activity['status'],
  over: Parameters<typeof activityOf>[2] = {},
): Activity =>
  activityOf('transfer', status, {
    title: 'Switching to an asset',
    amountSats: 50_000,
    feeSats: 420,
    feeEstimated: status !== 'completed',
    reference: 'switch:1',
    conversion: conversionOf(phase),
    ...over,
  });
const inUsdt = (count: string, over: Partial<Activity['asset']> = {}) => ({
  asset: { unit: USDT, units: count, ...over },
  feeKnown: false,
});
const ROWS = {
  received: activityOf('received', 'completed', {
    ...inUsdt('125050'),
    description: 'Lunch with Sam',
  }),
  sent: activityOf('sent', 'completed', {
    ...inUsdt('900', { feeUnits: '5' }),
    seed: 1,
  }),
  back: activityOf('received', 'failed', {
    ...inUsdt('700', { lost: true }),
    seed: 2,
  }),
  request: activityOf('request', 'pending', {
    ...inUsdt('4200'),
    seed: 3,
    receiveRequest: requestOf({
      unit: USDT,
      units: '4200',
      bitcoinTracking: 'lightning-only',
    }),
  }),
  done: switchRow('done', 'completed', { seed: 4 }),
  not: switchRow('returned', 'failed', { seed: 5 }),
  bitcoin: activityOf('received', 'completed', { seed: 6 }),
};
const STORY = Object.values(ROWS);

/** The wallet that holds 1,745.80 USDT, read just now. */
const holding =
  (assets: Partial<WalletSnapshot> = {}, activity = STORY) =>
  () =>
    present(inAssetOf({ wallet: MAINNET, activity, assets }));
/** The same while its primary node is away. */
const away = () => present(shutFor('PEER_UNREACHABLE', { wallet: MAINNET }));
/** A bitcoin wallet in a switch of `phase` to that asset. */
const switching =
  (phase: Conversion['phase'], over: Partial<Conversion> = {}) =>
  () =>
    onMainnet({
      wallet: { assets: true },
      assets: { conversion: conversionOf(phase, over) },
      activity: [
        switchRow(phase, phase === 'uncertain' ? 'uncertain' : 'pending'),
        ROWS.bitcoin,
      ],
    });

/** That wallet in bitcoin, with coins on chain that its channel never takes. */
const beside = () => {
  const [availableSats, pendingSats] = [267_421, 25_000];
  return onMainnet({
    wallet: { assets: true },
    balance: {
      totalSats: availableSats + pendingSats,
      availableSats,
      pendingSats,
      pending: {
        unconfirmedSats: 0,
        confirmedSats: pendingSats,
        openingSats: 0,
        splicingSats: 0,
        closingSats: 0,
        erroredSats: 0,
      },
    },
    activity: [ROWS.bitcoin],
  });
};

/** A whole screen over the wallet that `read` answers, made as it comes up. */
const screen = (
  name: string,
  read: () => WalletSnapshot,
  over: () => OnWallet = () => ({}),
) => wallet(name, () => ({ snapshot: read(), ...over() }));
const detail = (name: string, item: Activity, steps?: Step[]) =>
  screen(name, holding(), () => ({
    open: [open.detail(present(item))],
    steps,
  }));
const activity = () => ({ open: [open.activity()] });
/** Settings on the row that says what the wallet holds. */
const row = (): OnWallet => ({
  open: [{ type: 'open', scene: { name: 'settings', row: 'unit' } }],
});

const screens: Shot[] = [
  screen('home in an asset', holding()),
  screen('home in an asset, hidden', holding(), () => ({
    steps: [hideBalance],
  })),
  screen(
    'home in an asset, not known',
    holding({
      assetBalance: null,
      assetError: { code: 'NOT_READY', message: 'Not ready yet.' },
    }),
  ),
  screen(
    'home in an asset without a name',
    holding({ unit: UNNAMED }, [ROWS.bitcoin]),
  ),
  screen('home in an asset, its primary away', away),
  screen('home, coins on chain beside the channel', beside),
  screen('home, switching', switching('confirming')),
  screen('home, a switch that waits for somebody', switching('stuck')),
  screen('home, a switch nobody knows the end of', switching('uncertain')),
  screen('home, switched', switching('confirming'), () => ({
    later: [holding()()],
  })),
  screen('activity of a wallet that has switched', holding(), activity),
  screen('activity of a wallet that has switched, hidden', holding(), () => ({
    ...activity(),
    steps: [hideBalance],
  })),
  screen(
    'activity, a switch that waits for somebody',
    switching('stuck'),
    activity,
  ),
  detail('detail in an asset, received', ROWS.received),
  detail('detail in an asset, sent', ROWS.sent),
  detail('detail in an asset, taken back', ROWS.back),
  detail('detail in an asset, a request', ROWS.request),
  detail('detail in an asset, hidden', ROWS.sent, [hideBalance]),
  detail('detail of a switch', ROWS.done),
  detail('detail of a switch under way', switchRow('confirming', 'pending')),
  detail('detail of a switch that waits', switchRow('stuck', 'pending')),
  detail('detail of a switch that was not made', ROWS.not),
  screen('settings, what a wallet in an asset holds', holding(), row),
  screen('settings, what cannot be done while the primary is away', away, row),
  screen(
    'settings, no bitcoin left for a payment to take along',
    () =>
      present(
        shutFor('CHANNEL_BITCOIN_SHORT', {
          wallet: MAINNET,
          assets: { assetBalance: assetBalanceOf({ sendablePayments: 0 }) },
        }),
      ),
    row,
  ),
  screen('settings, a switch', switching('confirming'), row),
  screen('settings, a switch that waits', switching('stuck'), row),
  // The stage leads whoever asks to pay to the row that says why not.
  screen('settings, in place of a payment', away, () => ({
    open: [open.send()],
  })),
  screen('settings, an asset wallet that is to be emptied', holding(), () => ({
    open: [open.settings()],
    steps: [press(copy.settings.empty.link)],
  })),
];

const refusal = (
  code: string,
  details?: Parameters<typeof refusalMessage>[1],
) => Object.assign(new Error(refusalMessage(code, details)), { code });

// Receive in the asset.

/** Keys `text` in, one key a step. */
const keyed = (text: string): Step[] =>
  [...text].map(key =>
    press(key === '.' ? copy.amount.point : copy.keypad.digits[Number(key)]),
  );
const toPrice = [...keyed('12.5'), press(copy.receive.continue)];
const toRequest = [...toPrice, press(copy.receive.create)];

/** Receive after `steps`, over a wallet that answers as `client` has it. */
const receiving = (
  name: string,
  steps: Step[] = [],
  client: () => Partial<WalletAdapter> = () => ({}),
  read = holding(),
) =>
  screen(`receive in an asset, ${name}`, read, () => ({
    open: [open.receive()],
    steps,
    client: {
      quoteReceive: async () => present(unitsQuoteOf()),
      receive: async () => present(unitsRequestOf()),
      getReceiveStatus: async () => receiptOf('waiting'),
      ...client(),
    },
  }));
const priced = (over: Partial<ReceiveQuote>) => () => ({
  quoteReceive: async () => present(unitsQuoteOf(over)),
});
const unpriced = (code: string) => () => ({
  quoteReceive: async () => {
    throw refusal(code);
  },
});
/** The most units there can be, of an asset with a long name. */
const LONGEST = { unit: LONG_EIGHT, units: MOST };
const longest = () =>
  holding({
    unit: LONG_EIGHT,
    assetSend: { maxUnits: MOST },
    assetReceive: { maxUnits: MOST },
  });
const receives: Shot[] = [
  receiving('an amount required'),
  receiving('an amount', keyed('12.5')),
  receiving('more than can arrive', keyed('500.01')),
  receiving('an amount refused', toPrice, unpriced('PRIMARY_LIMIT')),
  receiving('the primary away', toPrice, unpriced('PEER_UNREACHABLE')),
  receiving('no price', toPrice, unpriced('PEER_GAVE_NO_PRICE')),
  receiving('a price', toPrice),
  receiving(
    'a price with a fee',
    toPrice,
    priced({ openingFeeUnits: '30', netUnits: '1220' }),
  ),
  receiving('a price that has run out', toPrice, priced({ expiresAt: 1 })),
  receiving('the request', toRequest),
  receiving('the request, run out', toRequest, () => ({
    receive: async () => present(unitsRequestOf({ expiresAt: 1 })),
  })),
  ...(['completed', 'failed'] as const).flatMap(phase => {
    const name = phase === 'failed' ? 'taken back on chain' : 'received';
    const came = () => ({
      getReceiveStatus: async () => unitsReceiptOf(phase),
    });
    return [
      receiving(name, toRequest, came),
      receiving(`${name}, hidden`, [hideBalance, ...toRequest], came),
    ];
  }),
  ...(['a price', 'the request', 'received'] as const).map(name =>
    receiving(
      `${name}, the longest amount and a long ticker`,
      [
        ...keyed('1'),
        press(copy.receive.continue),
        ...(name === 'a price' ? [] : [press(copy.receive.create)]),
      ],
      () => ({
        ...priced({ ...LONGEST, openingFeeUnits: MOST, netUnits: MOST })(),
        receive: async () => present(unitsRequestOf(LONGEST)),
        ...(name === 'received'
          ? {
              getReceiveStatus: async () =>
                unitsReceiptOf('completed', LONGEST),
            }
          : {}),
      }),
      longest(),
    ),
  ),
];

// Send in the asset.

/** An invoice for 5,012 sats, and one for as much as its payer likes. */
const NAMED = invoiceOf({ sats: 5_012, network: 'mainnet' });
const OPEN = invoiceOf({ seed: 1, network: 'mainnet' });
const review = press(copy.send.review);
const hold =
  (amount: Amount = of('1250', USDT)): Step =>
  drive =>
    drive.activate(copy.send.sendSats(amount));

/** Send with `request` in it, over a wallet that answers as `client` has it. */
const sending = (
  name: string,
  request: string,
  steps: Step[] = [],
  client: () => Partial<WalletAdapter> = () => ({}),
  read = holding(),
) =>
  screen(`send in an asset, ${name}`, read, () => ({
    open: [open.send(request)],
    steps,
    client: { prepareSend: async () => present(unitsReviewOf()), ...client() },
  }));
const reviewed = (over: Partial<SendReview>) => () => ({
  prepareSend: async () => present(unitsReviewOf(over)),
});
const unreviewed = (code: string) => () => ({
  prepareSend: async () => {
    throw refusal(code);
  },
});
const ended = (status: SendResult['status']) => () => ({
  send: async () => unitsSentOf(status),
});
const sends: Shot[] = [
  sending('a request it cannot pay', ADDRESS),
  sending('an amount the invoice names', NAMED),
  sending('an amount required', OPEN),
  sending('an amount', OPEN, keyed('12.5')),
  sending('more than there is', OPEN, keyed('1700.01')),
  sending(
    'an amount its fee does not fit on',
    OPEN,
    [...keyed('1700'), review],
    unreviewed('INSUFFICIENT_OUTBOUND'),
  ),
  sending(
    'an invoice for too much',
    NAMED,
    [review],
    unreviewed('INSUFFICIENT_OUTBOUND'),
  ),
  sending(
    'an invoice the primary does not pay',
    NAMED,
    [review],
    unreviewed('PRIMARY_LIMIT'),
  ),
  sending('the primary away', NAMED, [review], unreviewed('PEER_UNREACHABLE')),
  sending('no price', NAMED, [review], unreviewed('PEER_GAVE_NO_PRICE')),
  sending('a review', NAMED, [review]),
  sending(
    'a review whose price has run out',
    NAMED,
    [review],
    reviewed({ expiresAt: 1 }),
  ),
  sending('on its way', NAMED, [review, hold()], () => ({ send: never })),
  sending('sent', NAMED, [review, hold()], ended('completed')),
  sending(
    'sent, hidden',
    NAMED,
    [hideBalance, review, hold()],
    ended('completed'),
  ),
  sending('not sent', NAMED, [review, hold()], ended('failed')),
  sending('its end not known', NAMED, [review, hold()], ended('uncertain')),
  sending(
    'its end not known, hidden',
    NAMED,
    [hideBalance, review, hold()],
    ended('uncertain'),
  ),
  ...(['a review', 'sent'] as const).map(name =>
    sending(
      `${name}, the longest amount and a long ticker`,
      NAMED,
      name === 'sent' ? [review, hold(LONGEST)] : [review],
      () => ({
        ...reviewed({ ...LONGEST, feeUnits: MOST, totalUnits: MOST })(),
        send: async () =>
          unitsSentOf('completed', { asset: { ...LONGEST, feeUnits: MOST } }),
      }),
      longest(),
    ),
  ),
];

// The switch, on a phone that is paired with the wallet.

const words = copy.settings.switching;
const EURO = assetUnitOf({
  assetId: 'e5'.repeat(32),
  name: 'Euro Test',
  ticker: 'EURX',
});
const OFFERS = [
  USDT,
  EURO,
  assetUnitOf({ assetId: 'e6'.repeat(32), name: null, ticker: null }),
];

/** A wallet of bitcoin that can hold an asset. */
const inBitcoin = () => onMainnet({ wallet: { assets: true }, activity: [] });

/** Settings on the row that switches the wallet, after `steps` in it. */
const switcher = (
  name: string,
  read: () => WalletSnapshot,
  umbrel: () => PairedUmbrel = () => ({}),
  steps: Step[] = [],
): Shot => {
  const shot = screen(`switch, ${name}`, read, () => ({ ...row(), steps }));
  return {
    ...shot,
    make: () => {
      const { view, ...take } = shot.make();
      return {
        ...take,
        view: (
          <Paired read={read()} offers={OFFERS} {...umbrel()}>
            {view}
          </Paired>
        ),
      };
    },
  };
};
const tapped = [press(words.see('USDT'))];
const withFee = [...tapped, press(words.askWithFee)];
const agree: Step[] = (['down', 'complete'] as const).map(
  step => drive => drive.hold(words.hold('USDT'), step),
);
/** A hold on the price of that asset, and what the Umbrel answers. */
const agreed = (
  name: string,
  start?: Conversion | Error,
  after?: () => WalletSnapshot,
) =>
  switcher(
    name,
    inBitcoin,
    () => ({ price: priceOf(), start, after: after?.() }),
    [...tapped, ...agree],
  );

const switches: Shot[] = [
  switcher('what is offered', inBitcoin),
  switcher('from an asset', holding()),
  switcher('nothing is offered', inBitcoin, () => ({ offers: [] })),
  switcher('nobody can say what is offered', inBitcoin, () => ({
    offers: refusal('PEER_UNREACHABLE'),
  })),
  switcher('the asset is not offered any more', holding(), () => ({
    offers: [EURO],
  })),
  switcher('on a phone that may not spend', inBitcoin, () => ({
    spend: false,
  })),
  switcher('no answer from the Umbrel', holding(), () => ({ live: false })),
  switcher('asking for a price', inBitcoin, undefined, tapped),
  switcher(
    'no price',
    inBitcoin,
    () => ({ price: refusal('SWITCH_BUSY') }),
    tapped,
  ),
  switcher(
    'less than it takes',
    inBitcoin,
    () => ({
      price: refusal('SWITCH_BELOW_LIMIT', {
        limits: { leastSats: 100_000, mostSats: 1_000_000 },
        givesAbout: { sats: 98_300 },
      }),
    }),
    tapped,
  ),
  switcher(
    'no price, its fee is high',
    inBitcoin,
    () => ({ price: feeHigh(22_500) }),
    tapped,
  ),
  switcher(
    'asking for a price with that fee',
    inBitcoin,
    () => ({ price: feeHigh(22_500) }),
    withFee,
  ),
  switcher(
    'no price, its fee has gone up',
    inBitcoin,
    () => ({ price: feeHigh(22_500), priceAtFee: feeHigh(31_000) }),
    withFee,
  ),
  switcher('a price', inBitcoin, () => ({ price: priceOf() }), tapped),
  switcher(
    'a price back to bitcoin',
    holding(),
    () => ({
      price: priceOf({
        to: null,
        gives: { unit: USDT, units: '174580' },
        getsAbout: { unit: null, sats: 0 },
        feeFromBalanceSats: 300,
        warnings: [
          {
            code: 'UNPAID_INVOICES',
            message: assetMessage('UNPAID_INVOICES'),
          },
        ],
      }),
    }),
    [press(words.see(words.bitcoin))],
  ),
  switcher(
    'a price that has run out',
    inBitcoin,
    () => ({ price: priceOf({ expiresAt: 1 }) }),
    tapped,
  ),
  agreed('no answer to the hold yet'),
  agreed('that did not begin', refusal('SWITCH_CHANGED')),
  switcher('under way', switching('confirming')),
  agreed('done', conversionOf('done'), holding()),
  agreed('not made', conversionOf('returned')),
  agreed('its result not known', conversionOf('uncertain')),
  switcher('that waits for somebody', switching('stuck')),
  switcher(
    'that waits for its server',
    switching('confirming', {
      reason: 'CHAIN_NO_ANSWER',
      since: Date.now() - 1_500_000,
    }),
  ),
];

type Draw = (read: WalletSnapshot) => ReactElement;

/** What `draw` makes of the demo wallet, once that has answered. */
function Demo({ draw }: { draw: Draw }) {
  const [read, setRead] = useState<WalletSnapshot | null>(null);
  useEffect(() => {
    let live = true;
    new DemoWalletClient({ unit: DOLLAR.assetId }).snapshot().then(snapshot => {
      if (live) setRead(snapshot);
    });
    return () => {
      live = false;
    };
  }, []);
  return read && draw(read);
}

const demo = (name: string, draw: Draw) =>
  glyph(name, () => <Demo draw={draw} />);

/** What the demo wallet holds of its asset. */
const held = ({ assetBalance }: WalletSnapshot) =>
  of(assetBalance?.totalUnits ?? null);

/** `total` over how much of it can be sent, stacked as Home stacks them. */
function Balance({
  total,
  available = total,
  masked,
  stale,
}: {
  total: Amount;
  available?: Amount;
  masked?: boolean;
  stale?: boolean;
}) {
  const look = { unit: 'sats', symbol: true, masked, stale } as const;
  return (
    <View style={styles.balance}>
      <Odometer sats={total} variant="hero" {...look} />
      <View style={styles.vessel}>
        <Vessel
          availableSats={available}
          pendingSats={0}
          totalSats={total}
          {...look}
        />
      </View>
    </View>
  );
}

/** The balance as `looks` have it, in turn. */
const balances = (
  name: string,
  ...looks: Array<(read: WalletSnapshot) => ComponentProps<typeof Balance>>
) =>
  changing(name, () =>
    looks.map(look => <Demo draw={read => <Balance {...look(read)} />} />),
  );

const VARIANTS: OdometerVariant[] = ['amount', 'amountDetail', 'line', 'row'];
const TOUCH = { nativeEvent: { pageX: 0, pageY: 0 } };

const wallets: Shot[] = [
  balances('asset wallet', read => ({ total: held(read) })),
  balances('asset wallet, hidden', read => ({
    total: held(read),
    masked: true,
  })),
  balances('asset wallet, stale', read => ({ total: held(read), stale: true })),
  balances('asset wallet, the longest amount', () => ({
    total: of(MOST, EIGHT),
  })),
  balances('asset wallet, a long ticker', read => ({
    total: { ...held(read), unit: LONG },
  })),
  balances('asset wallet, the longest amount and a long ticker', () => ({
    total: of(MOST, LONG_EIGHT),
  })),
  balances('asset wallet, an asset without a name', read => ({
    total: { ...held(read), unit: NAMELESS },
  })),
  balances('asset wallet, the longest amount without a name', () => ({
    total: of(MOST, NAMELESS),
  })),
  balances('asset wallet, part of it held back', read => ({
    total: held(read),
    available: of('45000'),
  })),
  balances('asset wallet, not known yet', () => ({ total: of(null) })),
  balances(
    'asset wallet, hiding and showing',
    read => ({ total: held(read) }),
    read => ({ total: held(read), masked: true }),
    read => ({ total: held(read) }),
  ),
  // Through both halves of a roll, a small change of a long amount, and away.
  balances(
    'asset wallet, rolling',
    ...['174580', MOST, '18446744073709551516', '9999999999', '0'].map(
      units => () => ({ total: of(units, EIGHT) }),
    ),
  ),
  balances(
    'asset wallet, switching from bitcoin and back',
    () => ({ total: 250_000 }),
    read => ({ total: held(read) }),
    () => ({ total: 250_000 }),
  ),
  ...VARIANTS.map(variant =>
    demo(`odometer in an asset, ${variant}`, read => (
      <Odometer sats={held(read)} unit="sats" variant={variant} sign="+" />
    )),
  ),
  ...VARIANTS.map(variant =>
    glyph(`odometer in an asset, ${variant}, the longest amount`, () => (
      <Odometer
        sats={of(MOST, LONG_EIGHT)}
        unit="sats"
        variant={variant}
        sign="+"
      />
    )),
  ),
  touched('vessel in an asset, opened by a tap', () => {
    const [available, pending, total] = ['45000', '4580', '174580'].map(units =>
      of(units),
    );
    const label = copy.home.split(available, pending, of('125000'));
    return {
      view: (
        <View style={styles.vessel}>
          <Vessel
            availableSats={available}
            pendingSats={pending}
            totalSats={total}
            unit="sats"
          />
        </View>
      ),
      steps: [
        drive => drive.fire(label, 'onResponderGrant', TOUCH),
        drive => drive.fire(label, 'onResponderRelease', TOUCH),
      ],
    };
  }),
];

// The keypad.

/** An amount of `asset`, entered from `start` on. */
function Entry({ asset, start = '' }: { asset: AssetUnit; start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <View style={styles.entry}>
      <AmountReadout
        accessibilityLabel={copy.amount.fieldIn(asset)}
        value={value}
        onChangeText={setValue}
        asset={asset}
      />
    </View>
  );
}

const keypads: Shot[] = [
  // Its point can be pressed until there is one.
  touched('keypad for an asset, before its point', () => ({
    view: <Entry asset={DOLLAR} />,
    steps: keyed('12'),
  })),
  touched('keypad for an asset, with a point', () => ({
    view: <Entry asset={DOLLAR} />,
    steps: keyed('12.5'),
  })),
  // The third decimal is one too many.
  touched('keypad for an asset, a key refused', () => ({
    view: <Entry asset={DOLLAR} start="1234.56" />,
    steps: keyed('7'),
  })),
  touched('keypad for an asset, the longest amount', () => ({
    view: <Entry asset={LONG_EIGHT} start="184467440737.0955161" />,
    steps: keyed('5'),
  })),
  glyph('keypad for an asset in whole units', () => (
    <Entry asset={DEMO_ASSETS[1]} start="1708" />
  )),
];

// Activity.

/** The three rows that say how the demo wallet came by what it holds. */
function Rows({
  read,
  hidden = false,
  unit = DOLLAR,
  units,
}: {
  read: WalletSnapshot;
  hidden?: boolean;
  /** What the rows are in, and how much each moved, in place of its own. */
  unit?: AssetUnit;
  units?: string;
}) {
  const own = read.activity.slice(0, 3).map(item => ({
    item,
    amounts: amountsOf(item),
  }));
  return (
    <View style={styles.rows}>
      {own.map(({ item, amounts }) => (
        <ActivityRow
          key={item.id}
          item={item}
          {...amounts}
          {...(units ? { amount: of(units, unit) } : null)}
          onPress={() => {}}
          hidden={hidden}
          symbol
        />
      ))}
    </View>
  );
}

const activities: Shot[] = [
  demo('activity in an asset, with a switch', read => <Rows read={read} />),
  demo('activity in an asset, hidden', read => <Rows read={read} hidden />),
  demo('activity in an asset, the longest amounts', read => (
    <Rows read={read} unit={LONG_EIGHT} units={MOST} />
  )),
];

export const ASSETS: Shot[] = [
  ...screens,
  ...receives,
  ...sends,
  ...switches,
  ...wallets,
  ...keypads,
  ...activities,
];

const styles = StyleSheet.create({
  balance: { alignSelf: 'stretch', alignItems: 'center', gap: HOME.gap },
  vessel: { alignSelf: 'stretch', paddingHorizontal: HOME.vesselInset },
  entry: { alignSelf: 'stretch', height: 440, paddingBottom: space.lg },
  rows: { alignSelf: 'stretch' },
});
