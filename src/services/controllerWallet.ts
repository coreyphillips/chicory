import { assetMessage } from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  Conversion,
  ConversionCheck,
  ConversionReview,
  ReceiveQuote,
  ReceiveRequest,
  SendResult,
  SendReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { pairedBalances } from './pairedBalances';
import { costOf } from '../amount';
import { waitOf } from '../holding';
import type { WalletAdapter } from './wallet';
import type { ControllerProfile } from './controllerSelection';
import type { createControllerTransport } from './controllerTransport';

export type ControllerTransport = ReturnType<typeof createControllerTransport>;
export interface ControllerStatus {
  state: 'pending' | 'approved';
  code?: string;
  walletId: string;
  network: string;
  name: string;
  assetBalances?: true;
  permissions?: { spend: boolean };
  notifications?: {
    apns: boolean;
    unifiedpush: boolean;
    vapidPublicKey?: string;
    receiptDetails?: boolean;
  };
}

export async function controllerStatus(
  profile: ControllerProfile,
  transport: ControllerTransport,
  signal?: AbortSignal,
) {
  const status = await transport.request<ControllerStatus>(
    {
      op: 'status',
      walletId: profile.walletId,
      network: profile.network,
    },
    signal,
  );
  if (
    !status ||
    status.walletId !== profile.walletId ||
    status.network !== profile.network ||
    typeof status.name !== 'string' ||
    (status.state !== 'approved' && status.state !== 'pending') ||
    (status.state === 'approved' &&
      typeof status.permissions?.spend !== 'boolean')
  ) {
    throw Object.assign(
      new Error('Umbrel did not confirm this wallet and its permissions.'),
      { code: 'SCOPE_MISMATCH' },
    );
  }
  return status;
}

export const controllerScope = (p: ControllerProfile) =>
  [p.host, p.network, p.walletId].join(':');

const hostOnly = async (): Promise<never> => {
  throw new Error('Open Chicory on Umbrel to manage this setting.');
};

/**
 * What stands for a reply when nobody can say whether a switch, or a payment in
 * units, began.
 */
const NO_WORD = new Set(['RESULT_UNCERTAIN', 'UNAVAILABLE']);
/**
 * How long a switch may still begin once its price has run out, as wallet-core
 * has it: clocks differ, and a request can be long on its way. This phone's
 * clock may be ahead by more, so it is never less than this from the moment
 * the reply was given up.
 */
export const MAY_BEGIN_MS = 60_000;

const MAY_HAVE_SENT =
  'Umbrel may have sent this payment. Check Activity before trying again.';

/** What the wallet says of a payment that never began, and cannot any more. */
const NEVER_BEGAN = new Set(['QUOTE_EXPIRED', 'INVALID_REVIEW']);
/** How often it is asked for one payment. */
const ASK_EVERY_MS = 60_000;
/** By less this phone's clock is not called behind: a read takes its time. */
const CLOCK_SLACK_MS = 10_000;

/** A payment in units that went out, or may have, from this phone. */
interface Sent {
  /** Its review as the Umbrel gave it, which is how it went back. */
  review: SendReview;
  /** When it went out, by this phone's clock, as its request was held. */
  at: number;
  /** The Umbrel's clock before that. What is older is of an earlier try. */
  since: number;
  /** When it was answered, or given up, by this phone's clock. */
  heard: number;
  /** The payment as it was last told of. */
  row: Activity;
  /** When it was last asked for, by the Umbrel's clock. */
  asked?: number;
}

/**
 * The payments in units that went out from this phone, by wallet and payment
 * hash, for as long as the app runs, as the requests they hold
 * (stage/heldRequests).
 */
const sends = new Map<string, Sent>();

/** `sent` as wallet-core's history would have it. */
const rowOf = (
  { review, at }: Pick<Sent, 'review' | 'at'>,
  { status, asset }: Pick<SendResult, 'status' | 'asset'>,
): Activity => ({
  id: `payment:${review.paymentHash}`,
  kind: 'sent',
  title: 'Payment sent',
  description: review.description,
  amountSats: review.amountSats,
  feeSats: 0,
  feeKnown: false,
  feeEstimated: false,
  status,
  timestamp: at,
  reference: review.paymentHash!,
  paymentHash: review.paymentHash,
  asset: asset ?? costOf(review),
});

const isOver = ({ status }: Pick<Activity, 'status'>) =>
  status === 'completed' || status === 'failed';

/** `rows`, newest first, with `row` in place of any other of its payment. */
function withRow(rows: Activity[], row: Activity): Activity[] {
  const others = rows.filter(({ id }) => id !== row.id);
  const older = others.findIndex(({ timestamp }) => timestamp < row.timestamp);
  others.splice(older === -1 ? others.length : older, 0, row);
  return others;
}

/** A switch that nobody has heard of, and that is too late to begin now. */
export const neverBegan = (conversion: Conversion): Conversion => ({
  ...conversion,
  phase: 'returned',
  reason: 'QUOTE_EXPIRED',
  message: assetMessage('returned') + ' ' + assetMessage('QUOTE_EXPIRED'),
});

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

export function controllerWallet(
  profile: ControllerProfile,
  transport: ControllerTransport,
  canSpend: () => boolean,
  enabled: () => boolean = () => false,
  historyReady?: (snapshot: WalletSnapshot) => void,
): WalletAdapter & { snapshot(signal?: AbortSignal): Promise<WalletSnapshot> } {
  const balances = pairedBalances(
    profile,
    transport,
    canSpend,
    enabled,
    historyReady,
  );
  function checkUnit(unit: unknown) {
    if (unit) throw new Error('Check the selected balance and try again.');
  }
  function action<T>(name: string, args: unknown[], signal?: AbortSignal) {
    return transport.request<T>(
      {
        op: 'wallet',
        walletId: profile.walletId,
        network: profile.network,
        action: name,
        args,
      },
      signal,
    );
  }
  function spend() {
    if (!canSpend())
      throw new Error('This phone needs spending permission on Umbrel.');
  }
  // By how much at least this phone's clock is ahead of the Umbrel's, as of the
  // last read, and what that one said. A price ends here by it, and never later
  // than there.
  let ahead = 0;
  let readAt = 0;
  // When each price ends by the Umbrel's clock, which takes it back only as it
  // gave it.
  const ends = new Map<string, number>();
  type Price = ReceiveQuote | ConversionReview | SendReview;
  /** A price with its end by this phone's clock, and the same as it was given. */
  function byThisClock<T extends Price>(price: T): T {
    ends.set(price.id, price.expiresAt);
    return { ...price, expiresAt: price.expiresAt + ahead };
  }
  function asGiven<T extends Price>(price: T): T {
    const expiresAt = ends.get(price.id);
    return expiresAt === undefined ? price : { ...price, expiresAt };
  }
  // Switches started here whose start got no answer, and until when each may
  // still begin.
  const starts = new Map<string, { review: ConversionReview; until: number }>();
  /**
   * A switch with its time by this phone's clock. Its words say how far it is,
   * and are said wherever it is named. That it waits for its Bitcoin server is
   * taken out of them, for its own page to say (`waitOf`).
   */
  function asSaidHere(conversion: Conversion): Conversion {
    const { phase, message, since } = conversion;
    const waits = waitOf(conversion) !== null;
    if (!waits && since === undefined) return conversion;
    return {
      ...conversion,
      message: waits ? assetMessage(phase) : message,
      ...(since === undefined ? {} : { since: since + ahead }),
    };
  }
  /** The wallet with each switch in it said so, or itself where none changes. */
  function withSwitches(snapshot: WalletSnapshot): WalletSnapshot {
    const { conversion } = snapshot;
    const here = conversion && asSaidHere(conversion);
    const activity = snapshot.activity.map(row => {
      const said = row.conversion && asSaidHere(row.conversion);
      return said === row.conversion ? row : { ...row, conversion: said };
    });
    return here === conversion &&
      activity.every((row, at) => row === snapshot.activity[at])
      ? snapshot
      : { ...snapshot, conversion: here, activity };
  }
  /** The Umbrel's word on a switch, which counts alone once it knows of it. */
  function told(id: string, conversion: Conversion) {
    if (conversion.phase !== 'uncertain') starts.delete(id);
    return asSaidHere(conversion);
  }
  /** A switch that may have begun, as wallet-core tells it. */
  const unsure = (review: ConversionReview): Conversion => ({
    id: review.id,
    gives: review.gives,
    gets: review.getsAbout,
    feeSats: review.feeSats,
    feeFromBalanceSats: review.feeFromBalanceSats,
    phase: 'uncertain',
    message: assetMessage('uncertain'),
  });
  /**
   * A switch whose start got no answer and that the Umbrel does not know: not
   * known yet, or one that never began and cannot any more.
   */
  function unheard(id: string): Conversion | undefined {
    const start = starts.get(id);
    if (!start) return undefined;
    const conversion = unsure(start.review);
    return Date.now() < start.until ? conversion : neverBegan(conversion);
  }
  const scope = controllerScope(profile) + ':';
  /**
   * Pays a review in units, once for each hold. Where nobody can say whether it
   * went out the answer is that, and an error says that it did not.
   */
  async function sendUnits(review: SendReview): Promise<SendResult> {
    // A try before it from here began before that one was heard of, also where
    // the wallet has not been read since.
    const heard = sends.get(scope + review.paymentHash)?.heard;
    const since = Math.max(readAt, heard === undefined ? 0 : heard - ahead);
    const sent = { review, at: Date.now(), since };
    let result: SendResult;
    try {
      result = await action('send', [review]);
    } catch (error) {
      if (!NO_WORD.has(codeOf(error) ?? '')) throw error;
      result = {
        id: review.id,
        status: 'uncertain',
        amountSats: review.amountSats,
        feeSats: 0,
        feeKnown: false,
        paymentHash: review.paymentHash,
        asset: costOf(review),
        message: MAY_HAVE_SENT,
      };
    }
    const row = rowOf(sent, result);
    sends.set(scope + review.paymentHash, { ...sent, heard: Date.now(), row });
    return result;
  }
  let asking = false;
  /**
   * Asks the wallet how `sent` stands, by handing it the same review again, to
   * the byte. It has no question of its own for that.
   *
   * This cannot pay. The wallet begins no payment once its price has ended, and
   * this waits until `now`, the wallet's own clock, is a minute past the end
   * that the wallet gave the price. Without both times it never asks. Only the
   * two refusals that say it never began make it failed, and all else that is
   * not an end leaves it as it is.
   */
  async function askAfterEnd(sent: Sent, now: number) {
    const { review, row } = sent;
    const { expiresAt: end } = review;
    if (![now, end].every(Number.isFinite) || now <= end + MAY_BEGIN_MS) return;
    if (isOver(row) || asking || !canSpend()) return;
    if (sent.asked !== undefined && now < sent.asked + ASK_EVERY_MS) return;
    sent.asked = now;
    asking = true;
    let said: Pick<SendResult, 'status' | 'asset'> | null = null;
    try {
      said = await action<SendResult>('send', [review]);
    } catch (error) {
      if (NEVER_BEGAN.has(codeOf(error) ?? '')) said = { status: 'failed' };
    } finally {
      asking = false;
    }
    // What the history has said meanwhile counts before it.
    if (said && isOver(said) && sent.row === row) sent.row = rowOf(sent, said);
  }
  /**
   * The history with what this phone knows of the payments it sent in units:
   * the history's own word on one, or the last there was. One that failed is
   * dated as it went out from here, by this phone's clock, so that it lets the
   * request go of its own try, and of no later one. So is any other that failed
   * where this clock is behind: by the Umbrel's it would look like a later one.
   */
  function withSent({ activity, updatedAt, unit }: WalletSnapshot) {
    let rows =
      unit && ahead < -CLOCK_SLACK_MS
        ? activity.map(row =>
            row.kind === 'sent' && row.status === 'failed'
              ? { ...row, timestamp: row.timestamp + ahead }
              : row,
          )
        : activity;
    for (const [key, sent] of sends) {
      if (!key.startsWith(scope)) continue;
      const { at, since, review } = sent;
      const named = activity.find(
        ({ kind, paymentHash, status, timestamp }) =>
          kind === 'sent' &&
          paymentHash === review.paymentHash &&
          (status !== 'failed' || timestamp >= since),
      );
      if (named) {
        sent.row =
          named.status === 'failed' ? { ...named, timestamp: at } : named;
      } else askAfterEnd(sent, updatedAt);
      if (sent.row !== named) rows = withRow(rows, sent.row);
    }
    return rows;
  }
  return {
    demo: false,
    get pairedAssets() {
      return enabled() ? balances.api : undefined;
    },
    get assetState() {
      return enabled() ? balances.state : undefined;
    },
    controllerScope: controllerScope(profile),
    // This descriptive address is never fetched. The authenticated transport owns all I/O.
    connection: {
      url: 'iroh://' + profile.host,
      token: '',
      walletId: profile.walletId,
    },
    selectWallet() {
      throw new Error('Pair the wallet you want to open on Umbrel.');
    },
    async snapshot(signal?: AbortSignal) {
      const asked = Date.now();
      const snapshot = await action<WalletSnapshot>('snapshot', [], signal);
      if (
        snapshot?.wallet?.id !== profile.walletId ||
        snapshot.wallet.network !== profile.network
      ) {
        throw Object.assign(
          new Error(
            'Umbrel returned a different wallet. Reconnect to continue.',
          ),
          { code: 'SCOPE_MISMATCH' },
        );
      }
      if (
        !Number.isFinite(snapshot.balance?.availableSats) ||
        !Number.isFinite(snapshot.balance?.totalSats) ||
        !Array.isArray(snapshot.activity) ||
        !Number.isFinite(snapshot.updatedAt)
      ) {
        throw new Error('Umbrel returned an incomplete balance or history.');
      }
      ahead = asked - snapshot.updatedAt;
      readAt = snapshot.updatedAt;
      if (enabled()) return balances.project(snapshot, signal);
      balances.reset();
      const { conversion } = snapshot;
      if (conversion?.id) told(conversion.id, conversion);
      const read = withSwitches(snapshot);
      const activity = withSent(read);
      return activity === read.activity ? read : { ...read, activity };
    },
    async quoteMax(input) {
      spend();
      if (enabled()) checkUnit(balances.selected());
      return action('quoteMax', [input]);
    },
    async prepareSend(input) {
      spend();
      if (enabled()) {
        const unit = balances.selected();
        if (unit) return balances.prepare(input, unit);
        checkUnit(input.amountUnits);
      }
      const review = await action<SendReview>('prepareSend', [input]);
      return review.unit ? byThisClock(review) : review;
    },
    async send(review) {
      spend();
      if (enabled()) {
        if (review.unit) return balances.pay(review);
        checkUnit(balances.selected());
      }
      if (review.unit) return sendUnits(asGiven(review));
      try {
        return await action<SendResult>('send', [review]);
      } catch (error) {
        if ((error as { code?: string })?.code !== 'RESULT_UNCERTAIN')
          throw error;
        return {
          id: review.id,
          status: 'uncertain',
          amountSats: review.amountSats,
          feeSats: review.feeSats,
          feeEstimated: true,
          message: MAY_HAVE_SENT,
        };
      }
    },
    // In an asset the price is good for a minute, and the request made at it for
    // a few, so both end by this phone's clock.
    async quoteReceive(input) {
      if (enabled()) {
        const unit = balances.selected();
        if (unit) return balances.quote(input, unit);
        checkUnit(input?.amountUnits);
      }
      const quote = await action<ReceiveQuote>('quoteReceive', [input ?? {}]);
      return quote.unit ? byThisClock(quote) : quote;
    },
    async receive(quote) {
      if (enabled()) {
        if (quote.unit) return balances.receive(quote);
        checkUnit(balances.selected());
      }
      const made = await action<ReceiveRequest>('receive', [asGiven(quote)]);
      if (!made.unit) return made;
      const { createdAt, expiresAt } = made;
      return {
        ...made,
        createdAt: createdAt && createdAt + ahead,
        expiresAt: expiresAt + ahead,
      };
    },
    getReceiveStatus(request) {
      if (enabled() && request.unit) return balances.status(request);
      return action('getReceiveStatus', [request]);
    },
    importReceiveRequest(uri, hash) {
      return action('importReceiveRequest', hash ? [uri, hash] : [uri]);
    },
    listAssets() {
      return action<AssetUnit[]>('listAssets', []);
    },
    canConvert(to) {
      return action<ConversionCheck>('canConvert', [to]);
    },
    async quoteConversion(input) {
      spend();
      return byThisClock(
        await action<ConversionReview>('quoteConversion', [input]),
      );
    },
    // An error says that no switch of this review began, or still can, but for
    // one that the Umbrel has told of before.
    async convert(review) {
      const { id, expiresAt } = review;
      const mayBegin = () => {
        const until = Math.max(expiresAt, Date.now()) + MAY_BEGIN_MS;
        starts.set(id, { review, until });
      };
      try {
        spend();
        const started = told(id, await action('convert', [asGiven(review)]));
        // The Umbrel cannot tell either, and forgets that when it restarts.
        if (started.phase === 'uncertain') mayBegin();
        return started;
      } catch (error) {
        if (NO_WORD.has(codeOf(error) ?? '')) mayBegin();
        // Refused now, it may still have begun when it was asked for before.
        // That it never did is for `getConversion` to say, which asks.
        if (!starts.has(id)) throw error;
        return unsure(review);
      }
    },
    async getConversion(id) {
      try {
        return told(id, await action('getConversion', [id]));
      } catch (error) {
        const start = codeOf(error) === 'NOT_FOUND' ? unheard(id) : undefined;
        if (!start) throw error;
        return start;
      }
    },
    getConfig: hostOnly,
    getRecoveryPhrase: hostOnly,
    getRecoveryStatus: hostOnly,
    listWallets: hostOnly,
    createWallet: hostOnly,
    prepareDrain: hostOnly,
    getDrain: hostOnly,
    cancelDrain: hostOnly,
    updatePrimary: hostOnly,
    listPrimaries: hostOnly,
    addPrimary: hostOnly,
    removePrimary: hostOnly,
    reorderPrimaries: hostOnly,
    setPrimariesThreshold: hostOnly,
    startWallet: hostOnly,
    refreshWallet: hostOnly,
    retrySetup: hostOnly,
    diagnostics: hostOnly,
  };
}
