import { createPairedAssets, projectAssetSnapshot } from '@beignet/wallet-core';
import type {
  AssetBalances,
  AssetEntry,
  AssetHistory,
  AssetUnit,
  ReceiveInput,
  ReceiveQuote,
  ReceiveRequest,
  ReceiveStatus,
  SendInput,
  SendResult,
  SendReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import type { ControllerProfile } from './controllerSelection';
import type { ControllerTransport } from './controllerWallet';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Check the selected balance and try again.');
}

/** A quote may arrive late and the phone and host clocks may differ. */
export function validUntil(
  started: number,
  quote: { expiresAt: number; now: number },
) {
  return started + Math.max(0, quote.expiresAt - quote.now);
}

/** Retain only completed pages behind a stable cursor. Always refresh the head. */
function settled(page: AssetHistory) {
  return page.rows.every(
    item =>
      item.kind !== 'swap' &&
      item.kind !== 'receive' &&
      [
        'done',
        'paid',
        'failed',
        'expired',
        'lost',
        'closed',
        'cancelled',
      ].includes(item.phase ?? item.status ?? ''),
  );
}

export function pairedBalances(
  { walletId, network }: ControllerProfile,
  transport: ControllerTransport,
  canSpend: () => boolean,
  enabled: () => boolean,
  historyReady?: (snapshot: WalletSnapshot) => void,
) {
  const api = createPairedAssets({
    walletId,
    network,
    canSpend,
    request: async (payload, signal) => {
      check(enabled());
      const reply = await transport.request(payload, signal);
      if (!enabled())
        throw Object.assign(new Error('Check Activity before trying again.'), {
          code: 'RESULT_UNCERTAIN',
        });
      return reply;
    },
  });
  let state: AssetBalances | undefined;
  let older = new Map<string, { page: AssetHistory; at: number }>();
  let previous: AssetEntry[] = [];
  let price: SendReview | undefined;
  let invoice: ReceiveQuote | undefined;
  let generation = 0;
  function reset() {
    ++generation;
    state = price = invoice = undefined;
    older.clear();
    previous = [];
  }
  function selected(): AssetUnit | undefined {
    check(enabled() && state);
    return state.assets.find(row => row.assetId === state?.selected)?.unit;
  }
  async function project(snapshot: WalletSnapshot, signal?: AbortSignal) {
    const current = ++generation;
    const fresh = await api.state(signal);
    const unit = fresh.selected;
    const entries = new Map<string, AssetEntry>();

    const valid = () => !signal?.aborted && current === generation && enabled();
    const same = state?.selected === unit;
    const head =
      fresh.upgraded && fresh.available
        ? await api.history({ unit, limit: '100' }, signal)
        : undefined;
    check(valid());
    for (const item of head?.rows ?? []) entries.set(item.id, item);
    const draw = (rows: AssetEntry[]) =>
      projectAssetSnapshot(snapshot, fresh, rows);
    if (!same) {
      older.clear();
      previous = [];
      price = invoice = undefined;
    }
    state = fresh;
    if (!head?.next) {
      older.clear();
      previous = [];
      return draw([...entries.values()]);
    }
    // Reads after the head never hold up the visible balance. Reuse stable
    // pages and revisit receipts and swaps, whose outcomes can still change.
    async function expand(start: string) {
      const seen = new Set<string>();
      let before: string | null = start;
      while (before) {
        check(valid());
        seen.add(before);
        const cached = older.get(before);
        const page: AssetHistory =
          cached && (settled(cached.page) || Date.now() - cached.at < 60000)
            ? cached.page
            : await api.history({ unit, limit: '100', before }, signal);
        check(valid() && (!page.next || Number(page.next) < Number(before)));
        if (cached?.page !== page) older.set(before, { page, at: Date.now() });
        for (const item of page.rows)
          if (!entries.has(item.id)) entries.set(item.id, item);
        before = page.next;
      }
      for (const cursor of older.keys())
        if (!seen.has(cursor)) older.delete(cursor);
      previous = [...entries.values()];
      return draw(previous);
    }
    if (!historyReady) return expand(head.next);
    const first = draw([
      ...entries.values(),
      ...previous.filter(row => !entries.has(row.id)),
    ]);
    const start = head.next;
    setTimeout(() => {
      expand(start)
        .then(next => {
          if (valid()) historyReady(next);
        })
        .catch(() => {
          /* The next poll retries older pages. */
        });
    }, 0);
    return first;
  }
  return {
    api,
    project,
    reset,
    selected,
    get state() {
      return state;
    },
    async prepare(input: SendInput, unit: AssetUnit): Promise<SendReview> {
      check(!input.max && input.amountSats == null && !input.feeRate);
      const asked = Date.now();
      const q = await api.sendQuote({
        assetId: unit.assetId,
        request: input.request,
        ...(input.amountUnits && { amountUnits: input.amountUnits }),
      });
      check(q.assetId === selected()?.assetId);
      const review: SendReview = {
        id: q.quoteId,
        unit,
        units: q.amountUnits,
        totalUnits: q.totalUnits,
        feeUnits: q.feeUnits,
        paymentHash: q.paymentHash,
        amountSats: q.sats,
        feeSats: 0,
        totalSats: q.sats,
        destination: input.request,
        description: '',
        route: 'lightning',
        feeLabel: 'Fee',
        carrierSats: q.carrierSats,
        expiresAt: validUntil(asked, q),
        warnings: [],
      };
      price = { ...review };
      return review;
    },
    async pay(review: SendReview): Promise<SendResult> {
      const q = price;
      check(
        q &&
          q.unit &&
          q.unit.assetId === selected()?.assetId &&
          q.unit.assetId === review.unit?.assetId &&
          q.id === review.id &&
          q.paymentHash === review.paymentHash &&
          q.units === review.units &&
          q.totalUnits &&
          q.totalUnits === review.totalUnits &&
          q.expiresAt > Date.now(),
      );
      price = undefined;
      const result: SendResult = {
        id: q.id,
        amountSats: q.amountSats,
        feeSats: 0,
        paymentHash: q.paymentHash,
        asset: { unit: q.unit, units: q.units!, feeUnits: q.feeUnits },
        status: 'uncertain',
        message: 'Check Activity before trying again.',
      };
      try {
        const sent = await api.send({ quoteId: q.id, maxUnits: q.totalUnits });
        if (
          sent.paymentHash !== q.paymentHash ||
          sent.assetId !== q.unit.assetId ||
          sent.amountUnits !== q.units
        )
          return result;
        result.asset!.feeUnits = sent.feeUnits;
        if (sent.phase === 'paid')
          return { ...result, status: 'completed', message: 'Sent' };
        if (sent.phase === 'failed')
          return { ...result, status: 'failed', message: 'Payment failed.' };
        if (sent.phase === 'sending')
          return { ...result, status: 'pending', message: 'Sending…' };
      } catch (error) {
        if (
          !['RESULT_UNCERTAIN', 'UNAVAILABLE', 'NO_ANSWER'].includes(
            (error as { code?: string }).code ?? '',
          )
        )
          throw error;
      }
      return result;
    },
    async quote(
      input: ReceiveInput | undefined,
      unit: AssetUnit,
    ): Promise<ReceiveQuote> {
      check(
        input?.amountUnits &&
          input.amountSats == null &&
          input.mode !== 'offline',
      );
      const asked = Date.now();
      const q = await api.receiveQuote({
        assetId: unit.assetId,
        amountUnits: input.amountUnits,
      });
      check(q.assetId === selected()?.assetId);
      const result: ReceiveQuote = {
        id: q.quoteId,
        unit,
        units: q.amountUnits,
        openingFeeUnits: q.openingFeeUnits,
        netUnits: q.netUnits,
        amountSats: q.invoiceSats,
        netSats: null,
        feeSats: 0,
        description: input.description ?? '',
        expiresAt: validUntil(asked, q),
        warnings: [],
      };
      invoice = { ...result };
      return result;
    },
    async receive(input: ReceiveQuote): Promise<ReceiveRequest> {
      const q = invoice;
      check(
        q &&
          q.unit &&
          q.unit.assetId === selected()?.assetId &&
          input.unit?.assetId === q.unit.assetId &&
          q.id === input.id &&
          q.units === input.units &&
          q.expiresAt > Date.now(),
      );
      invoice = undefined;
      const asked = Date.now();
      const made = await api.receive({
        quoteId: q.id,
        ...(q.description && { description: q.description }),
      });
      check(made.assetId === q.unit.assetId && made.amountUnits === q.units);
      return {
        id: q.id,
        unit: q.unit,
        units: q.units,
        openingFeeUnits: q.openingFeeUnits,
        description: q.description,
        amountSats: q.amountSats,
        feeSats: 0,
        warnings: [],
        demo: false,
        bitcoinTracking: 'lightning-only',
        paymentHash: made.paymentHash,
        bolt11: made.bolt11,
        uri: made.bolt11,
        createdAt: asked,
        expiresAt: validUntil(asked, made),
      };
    },
    async status(request: ReceiveRequest): Promise<ReceiveStatus> {
      const { unit, paymentHash } = request;
      const status = await api.receiveStatus({ paymentHash });
      check(
        unit &&
          status.assetId === unit.assetId &&
          status.amountUnits === request.units,
      );
      const lost = status.phase === 'lost';
      return {
        phase: lost
          ? 'failed'
          : status.phase === 'paid'
          ? 'completed'
          : 'waiting',
        method: 'lightning',
        txids: [],
        receivedSats: 0,
        confirmedSats: 0,
        pendingSats: 0,
        paymentHash,
        asset: {
          unit,
          units: status.receivedUnits,
          ...(lost && { lost: true }),
        },
      };
    },
  };
}
