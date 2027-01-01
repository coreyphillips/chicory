import {
  MAX_FEE_RATE,
  assetMessage,
  parsePayment,
} from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  FeeRates,
  FundingHold,
  ParsedPayment,
  SendResult,
  SendReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import type { Amount } from '../../amount';
import { copy } from '../../design/copy';
import { chipText } from '../../glyphs/chipText';
import type { GlyphName } from '../../design/glyphs';
import { coinsOf } from '../../holding';
import type { Held } from '../../stage/heldRequests';
import { onHoldSats } from '../home/visual';
import type { AmountTone } from '../keypad/keys';
import { pubkyOf } from './pubky';

/**
 * Send's states as data (REDESIGN.md 6, Send and Engine errors): what a
 * request, an amount, an engine error and a result each look like. Pure, so
 * the state-to-visual map is a table test and the screen only draws it.
 */

type Balance = WalletSnapshot['balance'];

function parsed(request: string, network?: string) {
  try {
    return parsePayment(request.trim(), { network });
  } catch {
    return null;
  }
}

/**
 * The amount a payment request fixes, or null when it leaves it to the payer.
 * The same precedence prepareSend applies: the request's own amount, else the
 * amount of the Lightning invoice a Bitcoin link carries.
 */
export function fixedAmount(request: string, network?: string): number | null {
  const payment = parsed(request, network);
  if (!payment) return null;
  const sats =
    payment.kind === 'bolt11' || payment.kind === 'bolt12'
      ? payment.amountSats
      : payment.kind === 'onchain'
      ? payment.amountSats ??
        (payment.lightning && 'amountSats' in payment.lightning
          ? payment.lightning.amountSats
          : null)
      : null;
  return typeof sats === 'number' && sats > 0 ? sats : null;
}

/**
 * The rail a request will most likely go over, as its glyph: Lightning
 * first, as prepareSend tries it, direct funding for a request that carries
 * an envelope and nothing else, and on chain otherwise. A request that does
 * not read as one has no rail yet; the engine has the last word either way.
 */
export function requestRail(
  request: string,
  network?: string,
): GlyphName | null {
  const payment = parsed(request, network);
  if (payment?.kind === 'bolt11' || payment?.kind === 'bolt12') return 'bolt';
  if (payment?.kind !== 'onchain') return null;
  if (payment.lightning) return 'bolt';
  return payment.funding ? 'fund' : 'chain';
}

/** The rail a review settled on, as its glyph and its name. */
export function reviewRail(review: SendReview): {
  glyph: GlyphName;
  label: string;
} {
  if (review.method === 'direct-funding') {
    return { glyph: 'fund', label: copy.send.directFunding };
  }
  return review.route === 'lightning'
    ? { glyph: 'bolt', label: copy.send.lightning }
    : { glyph: 'chain', label: copy.send.bitcoin };
}

/** One line of a review's sum: its signs, its amount, and its words. */
export interface ReviewFigure {
  key: 'fee' | 'expected' | 'total';
  signs: string;
  sats: Amount;
  /**
   * The rate the fee was priced at, whole sats per virtual byte, on a rated
   * review's fee line; drawn beside the fee as `rateText` says it.
   */
  rate?: number;
  /**
   * The sats of the wallet's own bitcoin that a payment in units takes along
   * for good, on its fee line: they come on top as the fee does, and are drawn
   * beside it.
   */
  along?: number;
  /** What a screen reader calls the line, as the engine and old screen did. */
  label: string;
  /** How its amount is read out. */
  value: string;
}

/** What a review pays: sats, or units of the asset it is paid with. */
export const paysIn = ({ unit, units, amountSats }: SendReview): Amount =>
  unit ? { unit, units: units ?? null } : amountSats;

export function isPayAllReview(review: SendReview): review is SendReview & {
  minRecipientSats: number;
  maxFeeSats: number;
  debitSats: number;
  debitMsat: string;
} {
  return (
    review.max === true &&
    review.route === 'lightning' &&
    typeof review.minRecipientSats === 'number' &&
    typeof review.maxFeeSats === 'number' &&
    typeof review.debitSats === 'number' &&
    typeof review.debitMsat === 'string'
  );
}

/**
 * A review whose rate can move: a payment to a Bitcoin address by splice,
 * which the engine prices at a rate it reports (`feeRate`, whole sats per
 * virtual byte) with the estimates it had (`feeRates`). Lightning, direct
 * funding and a drain price themselves and carry neither.
 */
export type RatedReview = SendReview & { feeRate: number; feeRates: FeeRates };

export function isRatedReview(review: SendReview): review is RatedReview {
  return (
    review.route === 'bitcoin' &&
    review.method === undefined &&
    typeof review.feeRate === 'number' &&
    review.feeRate > 0 &&
    review.feeRates != null
  );
}

/**
 * The fee at `rate` from a review priced at `review.feeRate`. The engine's
 * fee is ceil(weight * rate * 250 / 1000) for a weight the rate does not
 * change, so scaling the reviewed fee by the ratio of the rates is exact to
 * within the engine's rounding; the quote on release settles the sat. At 1
 * sat per virtual byte the engine floors the rate at 253 sat/kw, so the
 * preview there runs about one percent low.
 */
export function previewFee(review: RatedReview, rate: number): number {
  return Math.max(1, Math.ceil((review.feeSats * rate) / review.feeRate));
}

/**
 * The review as it would read at `rate`: a max review's amount gives way to
 * the fee and its total holds; otherwise the total follows the fee.
 */
export function previewReview(review: RatedReview, rate: number): RatedReview {
  const feeSats = previewFee(review, rate);
  return review.max
    ? {
        ...review,
        feeRate: rate,
        feeSats,
        amountSats: Math.max(0, review.amountSats + review.feeSats - feeSats),
      }
    : { ...review, feeRate: rate, feeSats, totalSats: review.amountSats + feeSats };
}

/**
 * A fee rate as the fee line draws it, `3 sat/vB`: one string, the one
 * shape of a rate the copy guard admits as data (REDESIGN.md rule 1). A
 * screen reader hears it as `copy.send` says it, in sats per virtual byte.
 */
export const rateText = (rate: number) => `${rate} sat/vB`;

/** The least a rate can be: nothing below one sat per virtual byte relays. */
export const MIN_FEE_RATE = 1;

/**
 * The slider's reach: from the engine's minimum estimate to twice its fast
 * one, or ten above it in a quiet mempool so the track is never a few sats
 * wide, within the engine's ceiling; and always wide enough to hold `rate`,
 * the rate the review stands at, since the estimates move between quotes.
 */
export function feeRange(
  rates: FeeRates,
  rate: number,
): { min: number; max: number } {
  const min = Math.min(rate, Math.max(MIN_FEE_RATE, rates.minimum));
  const max = Math.max(
    rate,
    min + 1,
    Math.min(MAX_FEE_RATE, Math.max(rates.fast * 2, rates.fast + 10)),
  );
  return { min, max };
}

/**
 * How long the slider's quote may take before the hold shows it: a quote
 * back within a crossfade shows no change, and a slower one runs the hold's
 * orbit until it lands.
 */
export const REQUOTE_BEAT_MS = 160;

/**
 * The sum of a payment in units. The bitcoin that goes along stands on the
 * fee's line and not in the total, since two units have no sum.
 */
function unitsFigures(review: SendReview, unit: AssetUnit): ReviewFigure[] {
  const { feeUnits, totalUnits, carrierSats: along } = review;
  const fee = { unit, units: feeUnits ?? null };
  const total = { unit, units: totalUnits ?? null };
  return [
    {
      key: 'fee',
      signs: '+ ≤',
      sats: fee,
      ...(along ? { along } : {}),
      label: review.feeLabel || copy.send.fee,
      value: along
        ? copy.send.feeAndBitcoin(fee, along)
        : copy.amount.spoken(fee),
    },
    {
      key: 'total',
      signs: '=',
      sats: total,
      label: copy.send.totalWithFee,
      value: copy.amount.spoken(total),
    },
  ];
}

/**
 * What a payment will cost, as the review lays it out (REDESIGN.md 6,
 * Send): `+ ≤` the most the fee can be, `≈` what the route priced should
 * cost when there is an estimate, and `=` the most it all comes to.
 */
export function reviewFigures(review: SendReview): ReviewFigure[] {
  if (review.unit) return unitsFigures(review, review.unit);
  if (isPayAllReview(review))
    return [
      {
        key: 'fee',
        signs: '≤',
        sats: review.maxFeeSats,
        label: copy.send.routingFeeAtMost,
        value: copy.amount.spoken(review.maxFeeSats),
      },
      {
        key: 'total',
        signs: '',
        sats: review.debitSats,
        label: copy.send.totalDebit,
        value: copy.amount.spoken(review.debitSats),
      },
    ];
  const estimate = review.estimatedFeeSats;
  const figures: ReviewFigure[] = [
    {
      key: 'fee',
      signs: '+ ≤',
      sats: review.feeSats,
      ...(isRatedReview(review) ? { rate: review.feeRate } : {}),
      label: review.feeLabel || copy.send.fee,
      value: copy.amount.spoken(review.feeSats),
    },
  ];
  if (estimate != null) {
    figures.push({
      key: 'expected',
      signs: '≈',
      sats: estimate,
      label: copy.send.expectedFee,
      value: copy.send.about(estimate),
    });
  }
  figures.push({
    key: 'total',
    signs: '=',
    sats: review.totalSats,
    label: estimate != null ? copy.send.totalAtMost : copy.send.totalWithFee,
    value: copy.amount.spoken(review.totalSats),
  });
  return figures;
}

const sentence = (text: string) =>
  /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

/**
 * The review as the hold says it to a screen reader: the total first, then
 * the most the fee can be, what it should cost, and every warning the
 * engine gave. The hold commits on one action, so whatever the lines above
 * it show is said with it too, and nothing a sighted payer is shown before
 * holding is left for a screen reader to find on its own.
 */
export function reviewWords(review: SendReview): string {
  if (isPayAllReview(review))
    return [
      copy.send.payAllFacts(
        review.minRecipientSats,
        review.maxFeeSats,
        review.debitSats,
      ),
      ...review.warnings.map(sentence),
    ].join(' ');
  const figures = reviewFigures(review);
  const total = figures.filter(figure => figure.key === 'total');
  const rest = figures.filter(figure => figure.key !== 'total');
  return [...total, ...rest]
    .map(figure => `${figure.label} ${figure.value}`)
    .concat(review.unit ? copy.send.recipientGets(review.amountSats) : [])
    .concat(review.warnings)
    .map(sentence)
    .join(' ');
}

/**
 * Where a request pays, as the chip shows it: the address or the invoice,
 * without its scheme, as every chip draws a value (`chipText`): its prefix
 * whole, the rest in groups of four, shortened in the middle.
 */
export function shortRequest(request: string): string {
  const payment = parsed(request);
  const destination =
    payment?.kind === 'onchain'
      ? payment.address
      : payment?.kind === 'bolt11'
      ? payment.invoice
      : payment?.kind === 'bolt12'
      ? payment.offer
      : pubkyOf(request) ??
        request.trim().replace(/^(lightning|bitcoin):/i, '');
  return chipText(destination);
}

/**
 * What of the money that is pending can be sent once it lands. Where coins stay
 * on chain (`coinsStay`) that is only what goes into the channel now: what a
 * channel gives back as it closes stays there with them.
 */
const landing = (
  { pendingSats, pending }: Balance,
  coinsStay: boolean,
): number =>
  coinsStay && pending
    ? pending.openingSats + pending.splicingSats
    : pendingSats;

/**
 * Whether money on its way would let `sats` go, once it lands, or anything at
 * all where no amount is known. Only then does waiting help: the gap between
 * what can be sent and the total may be money that never becomes spendable,
 * such as the channel's reserve, and neither what a channel on hold (`hold`)
 * keeps on chain nor coins that stay there (`coinsStay`) are on their way.
 */
export function arrivalCovers(
  sats: number | null,
  balance: Balance,
  hold?: FundingHold,
  coinsStay = false,
): boolean {
  const lands = landing(balance, coinsStay);
  if (!(lands > 0) || hold?.staysOnChain) return false;
  return (
    sats === null ||
    (sats <= balance.totalSats && sats <= balance.availableSats + lands)
  );
}

/**
 * How an amount sits against the balance (REDESIGN.md 5, Keypad): honey,
 * with its clock, only while what is arriving would cover it, or with the
 * vessel's own glyph while what a channel on hold keeps (`hold`) would, on
 * chain too, and radish past what can be sent when neither does.
 */
export function amountTone(
  sats: number,
  balance?: Balance,
  hold?: FundingHold,
  coinsStay = false,
): AmountTone {
  if (!balance || !(sats > 0) || sats <= balance.availableSats) return 'plain';
  if (arrivalCovers(sats, balance, hold, coinsStay)) return 'over-spendable';
  const onHold = onHoldSats({ balance, fundingHold: hold });
  return (onHold > 0 || hold?.staysOnChain) &&
    sats <= balance.availableSats + landing(balance, coinsStay) + onHold
    ? heldTone(hold)
    : 'over-total';
}

const heldTone = (hold?: FundingHold): AmountTone =>
  hold?.state === 'checking' ? 'being-checked' : 'on-hold';

/** The look a refusal of the amount puts on it. */
export function failureTone(failure: Failure): AmountTone {
  const [glyph] = failure.glyphs;
  if (glyph === 'onHold') return 'on-hold';
  if (glyph === 'checking') return 'being-checked';
  return failure.tone === 'honey' ? 'over-spendable' : 'over-total';
}

/**
 * What a screen reader hears about an amount held against the balance, for
 * `tone`: that the rest is on its way only while it is, that the wallet holds
 * less only past its total, and otherwise how much can be sent now, which is
 * the limit the amount went past, with what a channel on hold keeps back
 * (`hold`) and the coins that stay on chain. Null while the amount is fine.
 */
export function amountWords(
  tone: AmountTone,
  sats: number,
  balance?: Balance,
  hold?: FundingHold,
  coinsStay = false,
): string | null {
  if (tone === 'over-spendable') return copy.amount.overSpendable;
  if (tone === 'plain' || tone === 'under') return null;
  if (!balance || sats > balance.totalSats) return copy.amount.overTotal;
  const onChain = hold?.staysOnChain
    ? balance.pendingSats
    : coinsStay
    ? coinsOf(balance)
    : 0;
  return `${copy.home.split(
    balance.availableSats,
    balance.pendingSats - onChain,
    0,
    onHoldSats({ balance, fundingHold: hold }),
    hold?.state === 'checking',
    onChain,
  )}.`;
}

/**
 * Where an engine error shows, and how (REDESIGN.md 6, Engine errors):
 *
 * - request: the chip dissolves back into the well, and a cross draws;
 * - amount: the amount takes the tone, as it does against the balance;
 * - control: a mark beside the control that asked.
 *
 * Each carries the engine's message and code for announcements and
 * diagnostics. The mark's accessible label and Whisper share its explanation.
 */
export interface Failure {
  code: string;
  message: string;
  target: 'request' | 'amount' | 'control';
  tone: 'honey' | 'radish';
  glyphs: GlyphName[];
  shake: boolean;
  haptic: 'warning' | 'error';
}

/** Preserve the engine's detail for shortfalls, including the available
 * amount and when more funds are expected. Diagnostics keep the raw message. */
export function failureExplanation(failure: Failure): string {
  switch (failure.code) {
    case 'INVOICE_EXPIRED':
      return copy.send.invoiceExpired;
    case 'QUOTE_EXPIRED':
      return copy.send.quoteExpired;
    case 'WRONG_NETWORK':
      return copy.send.wrongNetwork;
    default:
      return failure.message;
  }
}

/** Codes for a request the engine will not pay, whatever the amount. */
const REFUSED = new Set([
  'INVALID_REQUEST',
  'OFFER_NOT_QUOTABLE',
  'INVOICE_EXPIRED',
  'INVALID_NETWORK',
  'WRONG_NETWORK',
  'AMOUNT_CONFLICT',
  'INPUT_TOO_LONG',
  'BIDI_CONTROL',
  'DUPLICATE_AMOUNT',
  'MALFORMED_PERCENT_ENCODING',
  'NOT_PAYABLE',
  'NON_ASCII',
  'LNURL_UNSUPPORTED',
  'BOLT12_REQUEST_UNSUPPORTED',
  'LIGHTNING_ADDRESS_UNSUPPORTED',
]);
/** The parser's families of refusals: bech32, addresses, invoices, BIP21. */
const REFUSED_FAMILY =
  /^(B32|ADDR|BOLT11|BASE58|BIP21)_|^AMOUNT_(EMPTY|NOT_DECIMAL|SUB_SATOSHI|OVER_MAX_MONEY)$/;

/** Codes for an amount the engine will not take. */
const AMOUNT_REFUSED = new Set(['AMOUNT_REQUIRED', 'INVALID_AMOUNT']);

/**
 * Codes that mean the payment may have gone out. They are never an error to
 * retry: the request is held and the result is unknown.
 */
const UNCERTAIN = new Set([
  'RESULT_UNCERTAIN',
  'UNCERTAIN',
  'ALREADY_SUBMITTED',
  // What the asset module says of an invoice that was paid, or may have been.
  'ALREADY_PAID',
]);

export const errorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
};

export const isUncertain = (error: unknown) => UNCERTAIN.has(errorCode(error));

/**
 * Preparing pays nothing, so a prepare that fails, even for want of an
 * answer, leaves the request free. The one exception is the engine saying a
 * payment for it is already out: that request is held.
 */
export const alreadySubmitted = (error: unknown) =>
  ['ALREADY_SUBMITTED', 'ALREADY_PAID'].includes(errorCode(error));

/** A failure of `code` with the engine's `message`, drawn as the rest say. */
function failureOf(
  code: string,
  message: string,
  target: Failure['target'],
  tone: Failure['tone'],
  glyphs: GlyphName[],
): Failure {
  return {
    code,
    message,
    target,
    tone,
    glyphs,
    shake: tone === 'radish',
    haptic: tone === 'radish' ? 'error' : 'warning',
  };
}

/** The parser's codes for a request that is whole, and is no invoice. */
const OTHER_WAYS = new Set([
  'LNURL_UNSUPPORTED',
  'LIGHTNING_ADDRESS_UNSUPPORTED',
  'SILENT_PAYMENT_UNSUPPORTED',
  'BOLT12_REQUEST_UNSUPPORTED',
]);

/**
 * Why a wallet that holds an asset cannot pay what `request` asks for, in
 * wallet-core's words, or null. It pays Lightning invoices only, bare or in a
 * link, and wallet-core refuses all else by its text alone. This is the same
 * rule, so nobody keys an amount for an address, and no pubky is looked up.
 */
function noInvoice(
  request: string,
  payment: ParsedPayment | null,
): string | null {
  const asked =
    payment?.kind === 'onchain' ? payment.lightning ?? payment : payment;
  const otherWay =
    asked?.kind === 'onchain' ||
    asked?.kind === 'bolt12' ||
    (asked?.kind === 'invalid' && OTHER_WAYS.has(asked.code)) ||
    pubkyOf(request) !== null;
  if (!otherWay) return null;
  // A link can have an invoice in it that the parser leaves out.
  const leftOut =
    payment?.kind === 'onchain' &&
    payment.warnings.some(({ code }) => code === 'LN_PAYLOAD_UNPARSEABLE');
  return assetMessage(`PAYMENT_UNSUPPORTED${leftOut ? ' link' : ''}`);
}

/**
 * Why a request cannot be paid, read as it is entered (pasted, scanned,
 * brought by a link, or typed and left) by the parser the engine reads it
 * with, or null when it reads as a payment or is empty. A refused request
 * never takes the accepted look: it stays in the well with a cross
 * (REDESIGN.md 6, Engine errors). When the wallet's network is known, it
 * also rejects requests for a different network at entry. A pubky
 * is not refused: it is taken, and looked up (`lookupFailure`). A wallet that
 * holds an asset (`inAsset`) refuses all but invoices (`noInvoice`).
 */
export function requestRefusal(
  request: string,
  network?: string,
  inAsset = false,
): Failure | null {
  const payment = parsed(request, network);
  const why = inAsset ? noInvoice(request, payment) : null;
  if (why) {
    return failureOf('PAYMENT_UNSUPPORTED', why, 'request', 'radish', [
      'cross',
    ]);
  }
  if (payment?.kind !== 'invalid' || pubkyOf(request)) return null;
  return failureOf(payment.code, payment.message, 'request', 'radish', [
    'cross',
  ]);
}

/**
 * How a pubky's lookup ended without anything to review (REDESIGN.md 6,
 * Send). Each is its own mark beside the key, so none reads as another, and
 * an outage, which trying again may mend, is honey and never the radish of a
 * pubky that publishes nothing.
 */
export type LookupEnd =
  | 'PUBKY_NO_ENDPOINTS'
  | 'PUBKY_NOT_PAYABLE'
  | 'PUBKY_LOOKUP_FAILED';

export function lookupFailure(end: LookupEnd): Failure {
  switch (end) {
    case 'PUBKY_NO_ENDPOINTS':
      return failureOf(end, copy.send.pubkyEmpty, 'request', 'radish', [
        'key',
        'question',
      ]);
    case 'PUBKY_NOT_PAYABLE':
      return failureOf(end, copy.send.pubkyNotPayable, 'request', 'radish', [
        'key',
        'cross',
      ]);
    case 'PUBKY_LOOKUP_FAILED':
      return failureOf(end, copy.send.pubkyLookupFailed, 'request', 'honey', [
        'key',
        'unplug',
      ]);
  }
}

/**
 * What the review waits for, as its hint, or null when it is live: a
 * request, one that can be paid (`refused` is whether it was refused), and
 * an amount above zero. Until then it is drawn and told as disabled.
 */
export function reviewWaiting(
  request: string,
  refused: boolean,
  amountSats: number,
): string | null {
  if (!request.trim()) return copy.send.reviewWaits;
  if (refused) return copy.send.reviewRefused;
  return amountSats > 0 ? null : copy.send.amountWaits;
}

/**
 * Whether the review is live as Send opens on `request`, before anything is
 * typed: the amount starts empty, so only a request that names its own
 * amount has one. Home draws the circle that lands on the review in this
 * look (`launchLook` in stage/layout), so the two agree.
 */
export function reviewOpensLive(
  request: string,
  network?: string,
  inAsset = false,
): boolean {
  return (
    reviewWaiting(
      request,
      requestRefusal(request, network, inAsset) !== null,
      fixedAmount(request, network) ?? 0,
    ) === null
  );
}

/** Codes for an invoice that a wallet with an asset cannot pay. */
const UNITS_REQUEST_REFUSED = new Set([
  'PAYMENT_UNSUPPORTED',
  'BAD_INVOICE',
  'OWN_INVOICE',
]);
/** Codes for an amount it cannot price, which an invoice may have named. */
const UNITS_AMOUNT_REFUSED = new Set(['RATE_TOO_COARSE', 'PRIMARY_LIMIT']);

/** How an amount of an asset stands as it is refused. */
export interface UnitsAsked {
  /** The invoice names its amount, so no other can be keyed. */
  named: boolean;
  /** Without a fee the wallet could send it. */
  fits: boolean;
}

export function sendFailure(
  error: unknown,
  context: {
    message: string;
    amountSats: number | null;
    balance?: Balance;
    hold?: FundingHold;
    /** Whether coins on chain stay there for good (`coinsStay` in holding). */
    coinsStay?: boolean;
    addressMax?: boolean;
    /** Set in a wallet that holds an asset, whose refusals are its own. */
    units?: UnitsAsked;
  },
): Failure {
  const code = errorCode(error);
  // A max request supplies no amount. The core rejects a zero splice
  // maximum as INVALID_AMOUNT, even if a valid amount is on the keypad.
  if (context.addressMax && code === 'INVALID_AMOUNT') {
    return failureOf(code, copy.send.noAddressMaximum, 'control', 'radish', [
      'bang',
    ]);
  }
  const failure = (
    target: Failure['target'],
    tone: Failure['tone'],
    glyphs: GlyphName[],
  ): Failure =>
    failureOf(
      code,
      context.message,
      context.addressMax && target === 'amount' ? 'control' : target,
      tone,
      glyphs,
    );
  if (REFUSED.has(code) || REFUSED_FAMILY.test(code)) {
    return failure('request', 'radish', ['cross']);
  }
  const { units } = context;
  if (units) {
    const amount = UNITS_AMOUNT_REFUSED.has(code);
    if (UNITS_REQUEST_REFUSED.has(code) || (amount && units.named))
      return failure('request', 'radish', ['cross']);
    if (amount) return failure('amount', 'radish', ['bang']);
    if (code === 'INSUFFICIENT_OUTBOUND') {
      const said = failure('amount', 'radish', ['bang']);
      return units.fits
        ? { ...said, message: `${said.message} ${copy.send.feeOnTop}` }
        : said;
    }
    if (code === 'PEER_UNREACHABLE')
      return failure('control', 'honey', ['unplug']);
    if (code === 'QUOTE_CHANGED')
      return failure('control', 'honey', ['refresh']);
  }
  if (code === 'INSUFFICIENT_FUNDS') {
    // Honey and a clock say waiting will help, so only while money on its
    // way would cover the amount; otherwise it is past what can be sent.
    const { amountSats, balance, hold, coinsStay } = context;
    return !balance || arrivalCovers(amountSats, balance, hold, coinsStay)
      ? failure('amount', 'honey', ['clock'])
      : failure('amount', 'radish', ['bang']);
  }
  if (AMOUNT_REFUSED.has(code)) return failure('amount', 'radish', ['bang']);
  switch (code) {
    // The money is the wallet's own, in a channel on hold or being checked:
    // honey, and the glyph Home shows it with.
    case 'FUNDS_HELD':
      return failure('amount', 'honey', [
        context.hold?.state === 'checking' ? 'checking' : 'onHold',
      ]);
    case 'PRIMARY_DOWN':
      return failure('control', 'honey', ['unplug']);
    case 'NO_ROUTE':
      return failure('control', 'radish', ['bolt', 'cross']);
    case 'FUNDING_UNCONFIRMED':
      return failure('control', 'honey', ['chain', 'clock']);
    case 'QUOTE_EXPIRED':
      return failure('control', 'honey', ['refresh']);
    default:
      return failure('control', 'radish', ['bang']);
  }
}

/**
 * A refusal of a rate the slider chose: drawn beside the hold whatever its
 * code, since the review it came from stays, so the chip never reopens and
 * no amount on the review is shaken. Its tone and glyphs are the engine
 * error table's.
 */
export const rateRefusal = (failure: Failure): Failure => ({
  ...failure,
  target: 'control',
  shake: false,
});

/**
 * Where a payment over a Bitcoin `rail` (on chain or direct funding) stands
 * once the engine has answered it pending, or null for any other result.
 *
 * - broadcast: the transaction that carries it is out, so nothing more is
 *   asked of the payer and the history follows it to its confirmation, which
 *   takes blocks. The engine's answer may name the transaction, or the
 *   payment's row in the history (`item`) names it later, or has completed.
 * - broadcasting: the engine took the payment but has not named its
 *   transaction yet. A splice-out is answered this way as the splice starts,
 *   and is negotiated, signed and broadcast a few seconds later; the history
 *   names the transaction once the chain has it.
 *
 * A Lightning payment pending with only its hash can still settle within
 * seconds, so it has neither.
 */
export type ChainStage = 'broadcasting' | 'broadcast';

export function chainStage(
  result: SendResult,
  rail: GlyphName,
  item?: Pick<Activity, 'txid' | 'status'> | null,
): ChainStage | null {
  if (result.status !== 'pending' || rail === 'bolt') return null;
  return result.txid || item?.txid || item?.status === 'completed'
    ? 'broadcast'
    : 'broadcasting';
}

/**
 * How often Send asks for a fresh read of the history while a payment is
 * broadcasting, counted from the end of the read before, and for how long
 * after the payment's answer it keeps asking. After that the wallet's own
 * poll carries it.
 */
export const BROADCAST_POLL_MS = 3_000;
export const BROADCAST_WATCH_MS = 60_000;

/**
 * A result's mark (REDESIGN.md 6, Send). Each outcome has its own shape as
 * well as its own colour, so none can be mistaken for another without
 * colour: a filled disc is done, an orbit is moving, a steady ring with a
 * halo is held, and an open outline with a bang has failed. A payment
 * broadcast on chain is done as far as the payer goes, so it is the disc
 * too, with a clock in the check's place.
 */
export interface ResultVisual {
  shape: 'disc' | 'orbit' | 'held' | 'broken';
  tone: 'cream' | 'bloom' | 'honey' | 'radish';
  glyph: GlyphName;
  title: string;
  /** Home follows on its own a moment later, unless the screen is touched. */
  returnsHome: boolean;
  /** An orbit runs round the held ring: the payment is still under way. */
  orbit?: boolean;
  /** Drawn as it stands, for a payment seen before: no pop, no draw-in. */
  resting?: boolean;
  /**
   * Grown out of the held ring or the orbit it replaces, for a payment seen
   * to complete, or to be broadcast, while that was on screen: the ring
   * gives way to the disc and its glyph draws.
   */
  resolves?: boolean;
}

/**
 * The mark for a result of `status`. A pending one is the orbit of a
 * payment still in flight, round the send arrow for Lightning. Over a
 * Bitcoin `rail` it follows its `stage` (`chainStage` above): while it is
 * broadcasting the orbit runs round the rail's own glyph, so it never reads
 * as a Lightning payment in flight; once broadcast it rests on the done disc
 * with a clock, since nothing more happens on this screen, and goes home on
 * its own as a completed payment does. The clock, not the check, says it is
 * not settled yet without relying on colour (REDESIGN.md 9, Shape as well as
 * color).
 */
export function resultVisual(
  status: SendResult['status'],
  stage: ChainStage | null = null,
  rail: GlyphName = 'chain',
): ResultVisual {
  switch (status) {
    case 'completed':
      return {
        shape: 'disc',
        tone: 'cream',
        glyph: 'check',
        title: copy.send.sent,
        returnsHome: true,
      };
    case 'pending':
      if (stage === 'broadcast')
        return {
          shape: 'disc',
          tone: 'cream',
          glyph: 'clock',
          title: copy.send.confirming,
          returnsHome: true,
        };
      return stage === 'broadcasting'
        ? {
            shape: 'orbit',
            tone: 'bloom',
            glyph: rail,
            title: copy.send.broadcasting,
            returnsHome: false,
          }
        : {
            shape: 'orbit',
            tone: 'bloom',
            glyph: 'send',
            title: copy.send.onItsWay,
            returnsHome: false,
          };
    case 'uncertain':
      return {
        shape: 'held',
        tone: 'honey',
        glyph: 'pause',
        title: copy.send.unknown,
        returnsHome: false,
      };
    case 'failed':
      return {
        shape: 'broken',
        tone: 'radish',
        glyph: 'bang',
        title: copy.send.failed,
        returnsHome: false,
      };
  }
}

/**
 * The mark of a request that cannot be paid now (REDESIGN.md rule 6): the
 * held ring, with an orbit inside it while its payment is still under way,
 * and the done disc once the request is paid. A request paid before rests
 * on its disc, with nothing played for a payment that was seen before and
 * no way home on its own. One whose held ring was `watched` on screen as
 * its payment completed resolves into the disc instead, and is the payment
 * it saw go, as a completed result is: worded as sent, not already paid,
 * and home on its own a moment later.
 */
export function heldVisual(
  status: Held['status'],
  watched = false,
): ResultVisual {
  if (status === 'completed') {
    const done = resultVisual('completed');
    return watched
      ? { ...done, resolves: true }
      : {
          ...done,
          title: copy.send.paidAlready,
          resting: true,
          returnsHome: false,
        };
  }
  const held = resultVisual('uncertain');
  return status === 'pending'
    ? { ...held, title: copy.send.onItsWay, orbit: true }
    : held;
}

/** How long a result that returns home stays on screen before it does. */
export const HOME_AFTER_MS = 2200;

/**
 * How long a call to the engine keeps the stage busy. One that has not
 * answered by then lets the stage go, so Close works and Send is never a
 * dead end while a payment hangs; the call goes on, and its answer is
 * recorded whenever it comes.
 */
export const SEND_GRACE_MS = 8_000;

/**
 * How long a payment is shown going out before its screen moves to the held
 * ring, which is honey and says to wait. It is longer than the stage is held:
 * a payment that crosses several nodes can take more than eight seconds with
 * nothing wrong, and most of those still answer inside this, so they show
 * their result where they were sent and never a warning first.
 */
export const SEND_HELD_MS = 15_000;

/**
 * How long a primary that is away is given to come back. The wallet
 * reconnects by itself as it opens or returns to the front, and a review
 * asked for in those seconds waits for it, busy, rather than be refused: a
 * payer at a till should not be told to try again for a wait that short. It
 * is longer than a reconnect that is going well. Past it the review is
 * refused for the primary being away, as it was at once before.
 */
export const PRIMARY_WAIT_MS = 20_000;

/** How often a review that waits for the primary is asked for again. */
export const PRIMARY_RETRY_MS = 2_000;

/** Whether the engine refused because no primary is connected. */
export const primaryAway = (error: unknown) =>
  errorCode(error) === 'PRIMARY_DOWN';

/**
 * Whether the wallet holds channel funds that are not spendable yet: the
 * total exceeds pending and held funds while nothing can be sent yet, as
 * while the primary is connecting or channels are still reestablishing.
 */
export function channelsWaiting(
  balance?: Balance,
  hold?: FundingHold,
): boolean {
  if (!balance) return false;
  const onHold = onHoldSats({ balance, fundingHold: hold });
  return (
    balance.availableSats === 0 &&
    !hold?.staysOnChain &&
    balance.totalSats > balance.pendingSats + onHold
  );
}

/**
 * Whether the engine refused a review because the primary or its channels
 * are still coming back after a start or reconnect: no primary connected, or
 * zero spendable balance while the wallet holds channel funds that could
 * cover the request.
 */
export function awaitingChannels(
  error: unknown,
  requestedSats: number | null,
  balance?: Balance,
  hold?: FundingHold,
): boolean {
  if (primaryAway(error)) return true;
  if (!balance || hold?.staysOnChain) return false;
  const onHold = onHoldSats({ balance, fundingHold: hold });
  if (!(balance.totalSats > balance.pendingSats + onHold)) return false;
  if (requestedSats !== null && requestedSats > balance.totalSats) return false;
  const code = errorCode(error);
  if (code === 'NO_CHANNEL') return channelsWaiting(balance, hold);
  if (code !== 'INSUFFICIENT_FUNDS') return false;
  if (channelsWaiting(balance, hold)) return true;
  const message = error instanceof Error ? error.message : '';
  return /\bup to 0 sats\b|\bno available balance\b/i.test(message);
}
