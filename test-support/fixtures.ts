/**
 * Shared fixtures for the suites the tracks write: one wallet, its payments
 * in every state, the requests and receipts behind them, and the strings the
 * copy guard should accept as data when a state is drawn from them.
 *
 * Every value is fixed, so a state renders the same on every run. Hashes,
 * txids and addresses are shaped like the real thing but are not valid; they
 * are for drawing, not for paying.
 */
import { assetMessage } from '@beignet/wallet-core';
import type {
  Activity,
  AssetBalance,
  AssetUnit,
  Conversion,
  PaymentStatus,
  PrimariesPolicy,
  PrimaryStatus,
  ReceiveQuote,
  ReceiveRequest,
  ReceiveRequestDetails,
  ReceiveStatus,
  SendResult,
  SendReview,
  WalletRecord,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { btc, compact, dateLabel, dayLabel, number } from '../src/theme';

/** The moment the fixtures are set at. */
export const NOW = Date.parse('2026-06-06T12:00:00Z');

const HOUR = 3_600_000;

/** A run of lowercase hex, `length` long, the same for the same `seed`. */
export function hex(seed: number, length = 64): string {
  // Park and Miller's generator, which stays within exact integers.
  const MODULUS = 2_147_483_647;
  let value = ((seed + 1) * 16_807) % MODULUS;
  let out = '';
  while (out.length < length) {
    value = (value * 48_271) % MODULUS;
    out += value.toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

/** An asset as wallet-core names it: a dollar with cents, unless `over` says. */
export function assetUnitOf(over: Partial<AssetUnit> = {}): AssetUnit {
  const assetId = over.assetId ?? hex(700);
  return {
    assetId,
    shortId: `${assetId.slice(0, 6)}…${assetId.slice(-6)}`,
    name: 'Test Dollar',
    ticker: 'USDT',
    decimals: 2,
    source: null,
    ...over,
  };
}

/** What a wallet holds of that asset: 1,745.80 of it, 45.80 of them set aside. */
export function assetBalanceOf(over: Partial<AssetBalance> = {}): AssetBalance {
  return {
    totalUnits: '174580',
    availableUnits: '170000',
    receivableUnits: '50000',
    sendablePayments: 20,
    onChainUnits: '0',
    ...over,
  };
}

/** A switch of 50,000 sats to that asset, in `phase`. */
export function conversionOf(
  phase: Conversion['phase'],
  over: Partial<Conversion> = {},
): Conversion {
  const confirming = { txid: hex(950), confirmations: 1, needed: 3 };
  return {
    id: hex(940, 32),
    phase,
    message: assetMessage(phase),
    gives: { unit: null, sats: 50_000 },
    gets: { unit: assetUnitOf(), units: '3210' },
    feeSats: 420,
    ...(phase === 'confirming' ? confirming : {}),
    ...over,
  };
}

export type Lfbw = NonNullable<WalletRecord['lfbw']>;

/** A regtest wallet on this device, set up and running. */
export function walletOf(over: Partial<WalletRecord> = {}): WalletRecord {
  return {
    id: 'fixture-wallet',
    name: 'Everyday',
    network: 'regtest',
    status: 'running',
    lfbw: { enabled: true, mode: 'internal', setup: 'ready' },
    ...over,
  };
}

/**
 * A snapshot of the fixture wallet. `balance`, `primary` and `wallet` merge
 * over the defaults, `lfbw` over the wallet's own, and `activity` replaces
 * the empty history.
 */
export function snapshotOf({
  balance,
  activity = [],
  primary,
  wallet,
  lfbw,
  primaries,
  primariesThresholdSat,
  assets,
}: {
  balance?: Partial<WalletSnapshot['balance']>;
  activity?: Activity[];
  primary?: Partial<WalletSnapshot['primary']>;
  wallet?: Partial<WalletRecord>;
  lfbw?: Partial<Lfbw>;
  /** The ranked primaries, when the engine ranks several; absent otherwise. */
  primaries?: PrimaryStatus[];
  primariesThresholdSat?: number | null;
  /** What the snapshot says of assets; absent for a wallet that cannot hold one. */
  assets?: Pick<
    Partial<WalletSnapshot>,
    | 'unit'
    | 'assetBalance'
    | 'assetSend'
    | 'assetReceive'
    | 'assetError'
    | 'assetsOnChain'
    | 'conversion'
  >;
} = {}): WalletSnapshot {
  const record = walletOf(wallet);
  return {
    wallet: lfbw
      ? { ...record, lfbw: { enabled: true, ...record.lfbw, ...lfbw } }
      : record,
    // Spread only when given, so a one-primary snapshot is the same object
    // it always was.
    ...(primaries
      ? {
          primaries,
          primariesThresholdSat: primariesThresholdSat ?? null,
          primariesReceiveTarget:
            primaries.find(entry => entry.isReceiveTarget)?.pubkey ?? null,
        }
      : {}),
    balance: {
      totalSats: 261_500,
      availableSats: 250_000,
      pendingSats: 11_500,
      receivableSats: 100_000,
      offlineReceivableSats: 50_000,
      ...balance,
    },
    activity,
    primary: {
      uri: `02${hex(1, 64)}@127.0.0.1:19846`,
      connected: true,
      setup: 'ready',
      ...primary,
    },
    notes: [],
    updatedAt: NOW,
    demo: false,
    ...assets,
  };
}

/**
 * The sats that lie under a wallet's units. Nothing may read one of them, not
 * even for a render nobody sees, so reading one throws.
 */
const SEALED = new Proxy({} as WalletSnapshot['balance'], {
  get(_balance, key) {
    if (/Sats?$/.test(String(key))) {
      throw new Error(`The sats under the units were read: ${String(key)}`);
    }
    return undefined;
  },
});

/**
 * A wallet that holds 1,745.80 USDT and can receive 500.00 more, or whatever
 * `over.assets` says. Of an asset that nobody names it says what stops it, as
 * wallet-core does.
 */
export function inAssetOf(
  over: Omit<NonNullable<Parameters<typeof snapshotOf>[0]>, 'balance'> = {},
): WalletSnapshot {
  const { unit, assetError } = over.assets ?? {};
  const stopped = unit === 'unknown' && {
    maxUnits: null,
    reason: assetError?.code ?? 'ASSETS_TIMEOUT',
  };
  return {
    ...snapshotOf({
      ...over,
      wallet: { assets: true, ...over.wallet },
      assets: {
        unit: assetUnitOf(),
        assetBalance: assetBalanceOf(),
        assetSend: stopped || { maxUnits: '170000' },
        assetReceive: stopped || { maxUnits: '50000' },
        conversion: null,
        ...over.assets,
      },
    }),
    balance: SEALED,
  };
}

/** What stops one way alone. Anything else stops both. */
const STOPS_SENDING = [
  'INSUFFICIENT_OUTBOUND',
  'CHANNEL_BITCOIN_SHORT',
  'CHANNEL_PAYMENTS_FULL',
];
const STOPS_RECEIVING = ['INSUFFICIENT_INBOUND', 'PEER_CHANNEL_BITCOIN_SHORT'];

/**
 * A wallet in that asset which can send or receive nothing now, or neither, for
 * `reason`. One whose primary node is away says that of the node too.
 */
export const shutFor = (
  reason: string,
  over: Parameters<typeof inAssetOf>[0] = {},
): WalletSnapshot => {
  const stopped = { maxUnits: '0', reason };
  return inAssetOf({
    ...over,
    primary: { connected: reason !== 'PEER_UNREACHABLE', ...over.primary },
    assets: {
      ...(STOPS_RECEIVING.includes(reason) ? {} : { assetSend: stopped }),
      ...(STOPS_SENDING.includes(reason) ? {} : { assetReceive: stopped }),
      ...over.assets,
    },
  });
};

/**
 * One ranked primary, at `rank`, connected and ready with a channel, the
 * first the receive target. `over` sets what a state needs.
 */
export function primaryOf(
  rank: number,
  over: Partial<PrimaryStatus> = {},
): PrimaryStatus {
  const pubkey = `02${hex(rank, 64)}`;
  return {
    pubkey,
    rank,
    uri: `${pubkey}@127.0.0.1:${19846 + rank - 1}`,
    fallbackUri: null,
    connected: true,
    setup: 'ready',
    trusted: true,
    balanceSat: 100_000 * rank,
    channelCount: 1,
    belowThreshold: true,
    isReceiveTarget: rank === 1,
    selectionOrder: rank,
    offlineReceiveAvailable: true,
    offlineReceiveReason: null,
    ...over,
  };
}

/** The ranked primaries as a policy, the first receive target. */
export function policyOf(
  primaries: PrimaryStatus[],
  thresholdSat: number | null = null,
): PrimariesPolicy {
  return {
    thresholdSat,
    receiveTarget:
      primaries.find(entry => entry.isReceiveTarget)?.pubkey ?? null,
    primaries,
  };
}

/** A receive request, for 10,000 sats over Lightning and Bitcoin. */
export function requestOf(
  over: Partial<ReceiveRequestDetails> = {},
  seed = 0,
): ReceiveRequestDetails {
  const paymentHash = over.paymentHash ?? hex(100 + seed);
  const address = over.address ?? `bcrt1q${hex(200 + seed, 38)}`;
  const bolt11 = over.bolt11 ?? `lnbcrt100u1p${hex(300 + seed, 120)}`;
  const amountSats = over.amountSats === undefined ? 10_000 : over.amountSats;
  const amount = amountSats === null ? '' : `amount=${btc(amountSats)}&`;
  return {
    id: `request-${seed}`,
    uri: `bitcoin:${address}?${amount}lightning=${bolt11}`,
    address,
    bolt11,
    paymentHash,
    amountSats,
    description: '',
    feeSats: 0,
    expiresAt: NOW + HOUR,
    createdAt: NOW,
    warnings: [],
    demo: false,
    bitcoinTracking: 'unique',
    ...over,
  };
}

/** What asking for 12.50 USDT costs, as wallet-core gives the price. */
export const unitsQuoteOf = (
  over: Partial<ReceiveQuote> = {},
): ReceiveQuote => ({
  id: 'units-request',
  amountSats: 5_012,
  description: '',
  feeSats: 0,
  netSats: 5_012,
  unit: assetUnitOf(),
  units: '1250',
  openingFeeUnits: '0',
  netUnits: '1250',
  expiresAt: NOW + 60_000,
  warnings: [],
  ...over,
});

/** The request made at that price: a Lightning invoice and nothing else. */
export function unitsRequestOf(
  over: Partial<ReceiveRequest> = {},
): ReceiveRequest {
  const bolt11 = over.bolt11 ?? `lnbcrt50120n1p${hex(310, 120)}`;
  return {
    id: 'units-request',
    uri: bolt11,
    bolt11,
    paymentHash: hex(110),
    amountSats: 5_012,
    description: '',
    feeSats: 0,
    unit: assetUnitOf(),
    units: '1250',
    openingFeeUnits: '0',
    createdAt: NOW,
    expiresAt: NOW + 600_000,
    warnings: [],
    demo: false,
    bitcoinTracking: 'lightning-only',
    ...over,
  };
}

/** What that request brought: all of it, or units that were taken back. */
export const unitsReceiptOf = (
  phase: 'completed' | 'failed',
  asset: Partial<NonNullable<ReceiveStatus['asset']>> = {},
): ReceiveStatus =>
  receiptOf(phase, {
    receivedSats: phase === 'completed' ? 5_012 : 0,
    confirmedSats: phase === 'completed' ? 5_012 : 0,
    asset: {
      unit: assetUnitOf(),
      units: '1250',
      ...(phase === 'failed' ? { lost: true } : {}),
      ...asset,
    },
  });

/**
 * What paying an invoice for 5,012 sats costs that wallet, as wallet-core
 * reviews it: 12.50 USDT, at most 0.02 on top, and 355 of its own sats.
 */
export const unitsReviewOf = (over: Partial<SendReview> = {}): SendReview => ({
  id: 'units-payment',
  destination: `lnbcrt50120n1p${hex(320, 120)}`,
  description: '',
  amountSats: 5_012,
  feeSats: 0,
  feeLabel: 'Maximum fee',
  totalSats: 5_012,
  unit: assetUnitOf(),
  units: '1250',
  feeUnits: '2',
  totalUnits: '1252',
  carrierSats: 355,
  route: 'lightning',
  paymentHash: hex(600),
  expiresAt: NOW + 60_000,
  warnings: [],
  ...over,
});

const SENT: Record<SendResult['status'], string> = {
  completed: 'Payment sent.',
  pending: 'Payment submitted. Follow its progress in Activity.',
  failed: 'The payment did not go through. Nothing was sent.',
  uncertain:
    'The payment result is unknown. Check Activity before sending again.',
};

/** What that payment came to. */
export const unitsSentOf = (
  status: SendResult['status'],
  over: Partial<SendResult> = {},
): SendResult => ({
  id: 'units-payment',
  status,
  amountSats: 5_012,
  feeSats: 0,
  feeKnown: false,
  feeEstimated: false,
  paymentHash: hex(600),
  asset: { unit: assetUnitOf(), units: '1250', feeUnits: '2' },
  message: SENT[status],
  ...over,
});

/**
 * What a request has received: nothing yet, part, some confirming, all, or
 * units that were taken back, which only a request in units knows.
 */
export function receiptOf(
  phase: ReceiveStatus['phase'],
  over: Partial<ReceiveStatus> = {},
): ReceiveStatus {
  const received = { waiting: 0, partial: 4_000, pending: 10_000, failed: 0 };
  const receivedSats = phase === 'completed' ? 10_000 : received[phase];
  const bitcoin = phase === 'partial' || phase === 'pending';
  const txid = bitcoin ? hex(400) : undefined;
  return {
    phase,
    receivedSats,
    confirmedSats: phase === 'completed' ? receivedSats : 0,
    pendingSats: phase === 'pending' ? receivedSats : 0,
    method: bitcoin ? 'bitcoin' : phase === 'waiting' ? undefined : 'lightning',
    txids: txid ? [txid] : [],
    ...(txid
      ? {
          txid,
          transactions: [
            { txid, amountSats: receivedSats, confirmed: phase !== 'pending' },
          ],
        }
      : {}),
    ...over,
  };
}

/**
 * How a payment moved (REDESIGN.md 6, Activity row): over Lightning, on
 * chain, or as direct funding. Each gives the id and references the engine
 * gives it.
 */
export type Rail = 'lightning' | 'chain' | 'fund';

const TITLES: Record<Activity['kind'], string> = {
  sent: 'Payment sent',
  received: 'Payment received',
  request: 'Payment request',
  transfer: 'Wallet transfer',
};

/** The id and references the engine gives a payment on `rail`. */
function railOf(
  rail: Rail,
  seed: number,
): Pick<Activity, 'id' | 'reference'> & Partial<Activity> {
  switch (rail) {
    case 'lightning': {
      const paymentHash = hex(500 + seed);
      return {
        id: `payment:${paymentHash}`,
        reference: paymentHash,
        paymentHash,
      };
    }
    case 'chain': {
      const txid = hex(600 + seed);
      const address = `bcrt1q${hex(700 + seed, 38)}`;
      return { id: `transaction:${txid}`, reference: txid, txid, address };
    }
    case 'fund': {
      const txid = hex(800 + seed);
      return { id: `submission:${hex(900 + seed, 16)}`, reference: txid, txid };
    }
  }
}

/**
 * One payment of 4,200 sats. `seed` keeps its id and references apart from
 * every other fixture's, and sets it `seed` hours before NOW.
 */
export function activityOf(
  kind: Activity['kind'],
  status: PaymentStatus,
  {
    rail = kind === 'transfer' ? 'chain' : 'lightning',
    seed = 0,
    ...over
  }: Partial<Activity> & { rail?: Rail; seed?: number } = {},
): Activity {
  return {
    ...railOf(rail, seed),
    kind,
    status,
    title: rail === 'fund' ? 'Direct funding sent' : TITLES[kind],
    description: '',
    amountSats: 4_200,
    feeSats: kind === 'sent' ? 12 : 0,
    timestamp: NOW - seed * HOUR,
    ...over,
  };
}

const KINDS: Activity['kind'][] = ['sent', 'received', 'request', 'transfer'];
const STATUSES: PaymentStatus[] = [
  'completed',
  'pending',
  'uncertain',
  'failed',
  'expired',
];

/**
 * The payments a history can hold, by name, newest first: every kind in
 * every status, the other rails, and the states a request moves through.
 * Each has its own id and references.
 */
export function everyActivity(): Record<string, Activity> {
  const out: Record<string, Activity> = {};
  let seed = 0;
  const add = (
    name: string,
    kind: Activity['kind'],
    status: PaymentStatus,
    over: Partial<Activity> & { rail?: Rail } = {},
  ) => {
    out[name] = activityOf(kind, status, { seed, ...over });
    seed += 1;
  };
  const request = (over: Partial<ReceiveRequestDetails> = {}) =>
    requestOf(over, seed);
  for (const kind of KINDS) {
    for (const status of STATUSES) {
      add(
        `${kind} ${status}`,
        kind,
        status,
        kind === 'request' ? { receiveRequest: request() } : {},
      );
    }
  }
  add('sent on chain', 'sent', 'completed', { rail: 'chain' });
  add('sent as direct funding', 'sent', 'completed', { rail: 'fund' });
  add('sent with an estimated fee', 'sent', 'completed', {
    feeEstimated: true,
  });
  add('sent with an unknown fee', 'sent', 'completed', { feeKnown: false });
  add('received on chain, confirming', 'received', 'pending', {
    rail: 'chain',
  });
  add('received with a note', 'received', 'completed', {
    description: 'Lunch with Sam',
  });
  add('request for any amount', 'request', 'pending', {
    receiveRequest: request({ amountSats: null }),
  });
  add('request offline', 'request', 'pending', {
    receiveRequest: request({ offlineReceive: true }),
  });
  add('request partly paid', 'request', 'pending', {
    receiveRequest: request(),
    receiveStatus: receiptOf('partial'),
  });
  add('request paid, confirming', 'request', 'pending', {
    receiveRequest: request(),
    receiveStatus: receiptOf('pending'),
  });
  add('request paid', 'received', 'completed', {
    receiveRequest: request(),
    receiveStatus: receiptOf('completed'),
  });
  add('request with a reused address', 'request', 'pending', {
    receiveRequest: request({ bitcoinTracking: 'ambiguous' }),
  });
  add('request whose status is unavailable', 'request', 'pending', {
    receiveRequest: request(),
    receiveStatusUnavailable: true,
  });
  add('legacy invoice, expired', 'request', 'expired', {
    receiveRequest: request({
      legacy: true,
      address: undefined,
      bitcoinTracking: undefined,
    }),
  });
  return out;
}

const groups = (text: string) => text.match(/.{1,4}/g)?.join(' ') ?? '';

/**
 * A reference as a copy chip shows it (REDESIGN.md 5, CopyChip): a URI's
 * scheme and the human-readable part of an address or invoice kept whole,
 * the rest grouped in fours, and shortened in the middle unless `full`, to
 * one group after a prefix, or eight characters without one, and eight at
 * the end. Kept here rather than imported, so the fixtures depend on no
 * track's files; a state that draws a reference some other way passes what
 * it draws in `extra`.
 */
function chipShown(value: string, full = false): string {
  const KEEP = 8;
  const scheme = value.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? '';
  const hrp =
    value
      .slice(scheme.length)
      .match(
        /^(?:bc|tb|bcrt|ln[a-z0-9]*)1(?=[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,}(?:$|[?&#]))/i,
      )?.[0] ?? '';
  const lead = [scheme, hrp].filter(Boolean);
  const rest = value.slice(scheme.length + hrp.length);
  const words = lead.map(word => `${word} `).join('');
  if (full || rest.length <= KEEP * 2 + 4) return words + groups(rest);
  const head = rest.slice(0, lead.length ? 4 : KEEP);
  return `${words}${groups(head)} … ${groups(rest.slice(-KEEP))}`;
}

/** The references a payment can show, as written and as the app shortens them. */
function referencesOf(item: Activity): string[] {
  const request = item.receiveRequest;
  const { gives, gets } = item.conversion ?? {};
  const units = [item.asset?.unit, gives?.unit, gets?.unit];
  return [
    item.reference,
    item.txid,
    item.paymentHash,
    item.address,
    request?.uri,
    request?.bolt11,
    request?.address,
    request?.paymentHash,
    ...(item.receiveStatus?.txids ?? []),
    ...units.map(unit => (unit && unit !== 'unknown' ? unit.assetId : null)),
  ].flatMap(value =>
    value
      ? [value, compact(value), chipShown(value), chipShown(value, true)]
      : [],
  );
}

/**
 * What a state drawn from `snapshot` may show as data, for `copyViolations`
 * (REDESIGN.md rule 1): the wallet's name, each payment's note, its amounts,
 * date and day as the app's own formatters write them, and its references as
 * written and shortened. `extra` adds what a state brings of its own, such as
 * recovery words or a typed request.
 */
export function guardData(
  snapshot: WalletSnapshot,
  extra: string[] = [],
): string[] {
  const amounts = (value: number) => [number(value), btc(value)];
  const { balance } = snapshot;
  const data = [
    snapshot.wallet.name,
    ...[
      balance.totalSats,
      balance.availableSats,
      balance.pendingSats,
      balance.receivableSats,
      balance.offlineReceivableSats ?? 0,
    ].flatMap(amounts),
    ...snapshot.activity.flatMap(item => [
      item.description,
      dateLabel(item.timestamp),
      dayLabel(item.timestamp),
      ...amounts(item.amountSats),
      ...amounts(item.feeSats),
      ...referencesOf(item),
    ]),
    ...extra,
  ];
  return [...new Set(data.filter(Boolean))];
}
