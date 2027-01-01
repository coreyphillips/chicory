import React from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import {
  DemoWalletClient,
  assetMessage,
  refusalMessage,
} from '@beignet/wallet-core';
import type {
  Activity,
  Conversion,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { copy } from '../../src/design/copy';
import { timeLabel } from '../../src/scenes/activity/model';
import { ActivityScreen } from '../../src/screens/wallet/Activity';
import { DetailScreen } from '../../src/screens/wallet/Detail';
import { Canvas, useCanvasView } from '../../src/stage/Canvas';
import { StageProvider, useStageStore } from '../../src/stage/StageContext';
import type { StageStore } from '../../src/stage/StageContext';
import {
  activityOf,
  assetBalanceOf,
  assetUnitOf,
  conversionOf,
  guardData,
  inAssetOf,
  requestOf,
  shutFor,
  snapshotOf,
} from '../../test-support/fixtures';
import { guard, mount } from '../../test-support/guard';
import type { GuardedState } from '../../test-support/guard';
import { Paired, feeHigh, priceOf } from '../../test-support/paired';
import type { PairedUmbrel } from '../../test-support/paired';
import { activate, press } from '../../test-support/query';

/**
 * A wallet that holds an asset, and one that switches between units, under the
 * copy guard (REDESIGN.md rule 1) and the accessibility check (section 9): the
 * whole canvas with its balance and its rows, a row and a detail of every kind
 * in units and of a switch in every phase, the row in Settings that says what the
 * wallet holds, and on a paired phone all that makes a switch from there.
 */
const usdt = assetUnitOf();
const plain = assetUnitOf({ name: null, ticker: null });
const TICKERS = ['USDT'];

const PHASES = {
  starting: 'pending',
  agreeing: 'pending',
  confirming: 'pending',
  cancelling: 'pending',
  stuck: 'pending',
  done: 'completed',
  returned: 'failed',
  closed: 'failed',
  uncertain: 'uncertain',
} as const;
const switchRow = (phase: Conversion['phase']): Activity => {
  const conversion = conversionOf(phase);
  return activityOf('transfer', PHASES[phase], {
    seed: Object.keys(PHASES).indexOf(phase),
    id: `switch:${phase}`,
    reference: `switch:${conversion.id}`,
    title: 'Switching to an asset',
    amountSats: 50_000,
    feeSats: 420,
    feeEstimated: phase !== 'done',
    txid: conversion.txid,
    conversion,
  });
};
const inUnits = { feeSats: 0, feeKnown: false };

/** A payment of every kind in units, and a switch in every phase. */
const EVERY: Record<string, Activity> = {
  received: activityOf('received', 'completed', {
    ...inUnits,
    asset: { unit: usdt, units: '125050' },
    description: 'Lunch with Sam',
  }),
  sent: activityOf('sent', 'completed', {
    ...inUnits,
    seed: 1,
    asset: { unit: usdt, units: '900', feeUnits: '5' },
  }),
  'sent, its fee not known': activityOf('sent', 'pending', {
    ...inUnits,
    seed: 2,
    asset: { unit: usdt, units: '900' },
  }),
  'taken back on chain': activityOf('received', 'failed', {
    ...inUnits,
    seed: 3,
    asset: { unit: usdt, units: '700', lost: true },
  }),
  request: activityOf('request', 'pending', {
    ...inUnits,
    seed: 4,
    asset: { unit: usdt, units: '4200' },
    receiveRequest: requestOf({
      unit: usdt,
      units: '4200',
      bitcoinTracking: 'lightning-only',
    }),
  }),
  'an amount nobody knows': activityOf('received', 'completed', {
    ...inUnits,
    seed: 5,
    asset: { unit: 'unknown', units: null },
  }),
  ...Object.fromEntries(
    (Object.keys(PHASES) as Conversion['phase'][]).map(phase => [
      `a switch: ${phase}`,
      switchRow(phase),
    ]),
  ),
};
const ROWS = Object.values(EVERY);

/**
 * What a state may show beside amounts. `rows` go into a wallet of bitcoin
 * here, since nothing may read the sats that lie under a wallet's units.
 */
const dataOf = (rows: Activity[]) =>
  guardData(
    snapshotOf({ activity: rows }),
    rows.flatMap(row => {
      const { confirmations, needed } = row.conversion ?? {};
      return [
        timeLabel(row.timestamp),
        ...(needed ? [`${confirmations}/${needed}`] : []),
      ];
    }),
  );

const row = (name: string, items: Activity[], props = {}): GuardedState => ({
  name: `row: ${name}`,
  render: () =>
    mount(
      <GestureHandlerRootView>
        <ActivityScreen
          snapshot={snapshotOf({ activity: items })}
          onDetail={() => {}}
          filter="All"
          onFilter={() => {}}
          {...props}
        />
      </GestureHandlerRootView>,
    ),
  data: dataOf(items),
  tickers: TICKERS,
});

const detail = (name: string, item: Activity, props = {}): GuardedState => ({
  name: `detail: ${name}`,
  render: () => mount(<DetailScreen item={item} {...props} />),
  data: dataOf([item]),
  tickers: TICKERS,
});

const client = new DemoWalletClient();
const session: React.ComponentProps<typeof Canvas>['session'] = {
  error: '',
  switchError: '',
  refreshing: false,
  connecting: false,
  refresh: jest.fn(),
  manualRefresh: jest.fn(),
  disconnect: jest.fn(),
  switchNetwork: jest.fn(),
  eraseDevice: jest.fn(),
};
let stage!: StageStore;

interface Drawn {
  hidden?: boolean;
  stale?: boolean;
}

function OnCanvas({
  read,
  hidden = false,
  stale = false,
}: Drawn & { read: WalletSnapshot }) {
  stage = useStageStore();
  const view = { ...useCanvasView(), hidden };
  return (
    <GestureHandlerRootView>
      <StageProvider value={stage}>
        <Canvas
          scene={stage.state.scene}
          overlay={stage.state.overlay}
          client={client}
          snapshot={read}
          session={session}
          stale={stale}
          backup={null}
          view={view}
        />
      </StageProvider>
    </GestureHandlerRootView>
  );
}

/** The canvas over `read`, at home, or in Settings on the row that says why. */
const canvas = (
  name: string,
  read: WalletSnapshot,
  {
    settings = false,
    receive = false,
    send = false,
    tickers = TICKERS,
    ...drawn
  }: Drawn & {
    settings?: boolean;
    receive?: boolean;
    send?: boolean;
    tickers?: string[];
  } = {},
): GuardedState => ({
  name: `${
    settings ? 'settings' : receive ? 'receive' : send ? 'send' : 'home'
  }: ${name}`,
  render: async () => {
    const tree = await mount(<OnCanvas read={read} {...drawn} />);
    if (settings) await act(async () => stage.actions.openUnit());
    if (receive) await act(async () => stage.actions.openReceive());
    if (send) await act(async () => stage.actions.openSend());
    return tree;
  },
  data: dataOf([...read.activity]),
  tickers,
});

const MAINNET = { network: 'mainnet' as const };
const holding = (over: Parameters<typeof inAssetOf>[0] = {}) =>
  inAssetOf({ wallet: MAINNET, activity: ROWS.slice(0, 4), ...over });
const switching = (
  phase: Conversion['phase'],
  over: Partial<Conversion> = {},
) =>
  snapshotOf({
    wallet: MAINNET,
    activity: [switchRow(phase)],
    assets: { conversion: conversionOf(phase, over) },
  });
const notReady = { code: 'NOT_READY', message: 'Not ready yet.' };
const primaryAway = shutFor('PEER_UNREACHABLE', { wallet: MAINNET });

const words = copy.settings.switching;
const OFFERS = [
  usdt,
  assetUnitOf({
    assetId: 'e5'.repeat(32),
    name: 'Euro Test',
    ticker: 'EURX',
  }),
  assetUnitOf({ assetId: 'e6'.repeat(32), name: null, ticker: null }),
];
const refusal = (
  code: string,
  details?: Parameters<typeof refusalMessage>[1],
) => Object.assign(new Error(refusalMessage(code, details)), { code });
const inBitcoin = (over: Parameters<typeof snapshotOf>[0] = {}) =>
  snapshotOf({ ...over, wallet: { ...MAINNET, assets: true } });
/** A price back to bitcoin that the asset does not cover, with all it can say. */
const back = priceOf({
  to: null,
  gives: { unit: usdt, units: '174580' },
  getsAbout: { unit: null, sats: 0 },
  feeFromBalanceSats: 300,
  warnings: [
    { code: 'UNPAID_INVOICES', message: assetMessage('UNPAID_INVOICES') },
  ],
});

/**
 * Settings of a paired wallet on the row that switches it, `asked` for the
 * price of a unit there, `again` with the fee it was refused for, and `held` to
 * agree to that.
 */
const paired = (
  name: string,
  read: WalletSnapshot,
  {
    asked,
    again,
    held,
    hidden,
    ...umbrel
  }: PairedUmbrel & {
    asked?: string;
    again?: boolean;
    held?: boolean;
    hidden?: boolean;
  } = {},
): GuardedState => ({
  name: `paired: ${name}`,
  render: async () => {
    const tree = await mount(
      <Paired read={read} hidden={hidden} offers={OFFERS} {...umbrel}>
        <OnCanvas read={read} hidden={hidden} />
      </Paired>,
    );
    await act(async () => stage.actions.openUnit());
    if (asked) await press(tree, words.see(asked));
    if (again) await press(tree, words.askWithFee);
    if (asked && held) await activate(tree, words.hold(asked));
    return tree;
  },
  // What the status row calls the wallet.
  data: [...dataOf([...read.activity]), 'Umbrel'],
  tickers: TICKERS,
});

const GUARDED: GuardedState[] = [
  canvas('an asset', holding()),
  canvas('an asset, hidden', holding(), { hidden: true }),
  canvas('an asset, stale', holding(), { stale: true }),
  canvas(
    'an asset, its balance not known',
    holding({ assets: { assetBalance: null, assetError: notReady } }),
  ),
  canvas(
    'an asset nobody has given a ticker',
    holding({ activity: [], assets: { unit: plain } }),
    { tickers: [`#${plain.shortId}`] },
  ),
  canvas(
    'an asset nobody names yet',
    holding({ assets: { unit: 'unknown', assetBalance: null } }),
  ),
  canvas('an asset whose primary is away', primaryAway),
  canvas('an asset', holding(), { receive: true }),
  canvas('an asset', holding(), { send: true }),
  canvas('a switch under way', switching('confirming')),
  canvas('a switch under way, hidden', switching('confirming'), {
    hidden: true,
  }),
  canvas('a switch that waits for somebody', switching('stuck')),
  canvas(
    'a switch over a channel on hold',
    switching('confirming', { held: true }),
  ),
  canvas('a switch whose result is not known', switching('uncertain')),
  canvas(
    'a switch back to bitcoin',
    holding({
      assets: {
        conversion: conversionOf('agreeing', {
          gives: { unit: usdt, units: '174580' },
          gets: { unit: null, sats: 49_000 },
        }),
      },
    }),
  ),
  canvas('an asset', holding(), { settings: true }),
  canvas('an asset, hidden', holding(), { settings: true, hidden: true }),
  canvas('an asset whose primary is away', primaryAway, { settings: true }),
  canvas(
    'an asset without the bitcoin that a payment takes along',
    shutFor('CHANNEL_BITCOIN_SHORT', {
      wallet: MAINNET,
      assets: { assetBalance: assetBalanceOf({ sendablePayments: 0 }) },
    }),
    { settings: true },
  ),
  canvas('a switch under way', switching('confirming'), { settings: true }),
  canvas('a switch that waits for somebody', switching('stuck'), {
    settings: true,
  }),
  canvas(
    'units outside the channel',
    snapshotOf({
      wallet: MAINNET,
      assets: { assetsOnChain: [{ unit: usdt, units: '7' }] },
    }),
    { settings: true },
  ),
  paired('what a wallet in bitcoin can switch to', inBitcoin()),
  paired('what a wallet in an asset can switch to', holding()),
  paired('asking what is offered', inBitcoin(), { offers: undefined }),
  paired('nothing is offered', inBitcoin(), { offers: [] }),
  paired('nobody can say what is offered', inBitcoin(), {
    offers: refusal('PEER_UNREACHABLE'),
  }),
  paired('the asset is not offered any more', holding(), { offers: [] }),
  paired('a phone that may not spend', inBitcoin(), { spend: false }),
  paired('the Umbrel does not answer', holding(), { live: false }),
  paired('asking for a price', inBitcoin(), { asked: 'USDT' }),
  paired('no price', inBitcoin(), {
    asked: 'USDT',
    price: refusal('SWITCH_BUSY'),
  }),
  paired('less than a switch takes', inBitcoin(), {
    asked: 'USDT',
    price: refusal('SWITCH_BELOW_LIMIT', {
      limits: { leastSats: 100_000, mostSats: 1_000_000 },
      givesAbout: { sats: 98_300 },
    }),
  }),
  paired('no price, its fee is high', inBitcoin(), {
    asked: 'USDT',
    price: feeHigh(22_500),
  }),
  paired('no price back to bitcoin, its fee is high', holding(), {
    asked: 'Bitcoin',
    price: feeHigh(22_500),
  }),
  paired('asking for a price with a fee that is high', inBitcoin(), {
    asked: 'USDT',
    price: feeHigh(22_500),
    again: true,
  }),
  paired('no price, its fee has gone up', inBitcoin(), {
    asked: 'USDT',
    price: feeHigh(22_500),
    again: true,
    priceAtFee: feeHigh(31_000),
  }),
  paired('a price', inBitcoin(), { asked: 'USDT', price: priceOf() }),
  paired('a price, hidden', inBitcoin(), {
    asked: 'USDT',
    price: priceOf(),
    hidden: true,
  }),
  paired('a price back to bitcoin', holding(), {
    asked: 'Bitcoin',
    price: back,
  }),
  paired('a price that has run out', inBitcoin(), {
    asked: 'USDT',
    price: priceOf({ expiresAt: 1 }),
  }),
  paired('a hold nobody has answered yet', inBitcoin(), {
    asked: 'USDT',
    held: true,
    price: priceOf(),
  }),
  paired('a hold that began nothing', inBitcoin(), {
    asked: 'USDT',
    held: true,
    price: priceOf(),
    start: refusal('SWITCH_CHANGED'),
  }),
  ...(['done', 'returned', 'closed', 'uncertain'] as const).map(phase =>
    paired(`a hold that ended: ${phase}`, inBitcoin(), {
      asked: 'USDT',
      held: true,
      price: priceOf(),
      start: conversionOf(phase),
      after: phase === 'done' ? holding() : undefined,
    }),
  ),
  ...(['confirming', 'stuck'] as const).map(phase =>
    paired(
      `a switch: ${phase}`,
      inBitcoin({ assets: { conversion: conversionOf(phase) } }),
    ),
  ),
  ...['CHAIN_NO_ANSWER', 'CHAIN_SILENT'].map(reason =>
    paired(
      `a switch that waits for its server: ${reason}`,
      inBitcoin({
        assets: {
          conversion: conversionOf('confirming', {
            reason,
            since: Date.now() - 1_500_000,
          }),
        },
      }),
    ),
  ),
  ...Object.entries(EVERY).flatMap(([name, item]) => [
    row(name, [item]),
    row(`${name}, hidden`, [item], { hidden: true }),
    detail(name, item),
    detail(`${name}, hidden`, item, { hidden: true }),
    detail(`${name}, sats as ₿`, item, { symbol: true }),
    detail(`${name}, in BTC`, item, { unit: 'btc' }),
  ]),
  row('all of them, those that need attention first', ROWS),
  row('all of them, searched', ROWS, { query: 'usdt' }),
  detail('a request that can no longer be paid here', EVERY.request, {
    record: true,
  }),
];

guard('asset', GUARDED);
