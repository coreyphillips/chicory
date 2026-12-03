import { activityOf, hex } from '../../../../test-support/fixtures';
import {
  clearHeldRequests,
  completedHere,
  heldRequest,
  heldVersion,
  holdRequest,
  normalizeRequest,
  paidOnce,
  paymentHashOf,
  submissionId,
  subscribeHeld,
} from '../../../stage/heldRequests';

/**
 * The held set (REDESIGN.md rule 6): a request whose payment is pending or
 * of unknown outcome cannot be paid again. The set lives as long as the
 * process, so each test starts with it empty.
 */
beforeEach(() => clearHeldRequests());
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

/** Bytes as five-bit words, zero padded, as bolt11 writes a field. */
function words(bytes: string): number[] {
  const bits = [...bytes.match(/../g)!]
    .map(byte => parseInt(byte, 16).toString(2).padStart(8, '0'))
    .join('');
  const padded = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0');
  return padded.match(/.{5}/g)!.map(group => parseInt(group, 2));
}

/** A tagged field: its type, its length in two words, then its data. */
const field = (tag: number, data: number[]) => [
  tag,
  Math.floor(data.length / 32),
  data.length % 32,
  ...data,
];

/**
 * An invoice shaped as bolt11 lays one out, carrying `hash` as its payment
 * hash after a payment secret. The signature and checksum are not real.
 */
function invoice(hash: string, seed = 0): string {
  const data = [
    ...Array(7).fill(seed % 32),
    ...field(16, words(hex(seed + 900))),
    ...field(1, words(hash)),
    ...Array(104).fill(0),
    ...Array(6).fill(0),
  ];
  return `lnbcrt10u1${data.map(word => CHARSET[word]).join('')}`;
}

test('a request is one request however it was copied', () => {
  const bare = invoice(hex(1));
  expect(normalizeRequest(`  LIGHTNING:${bare.toUpperCase()} `)).toBe(bare);
  expect(normalizeRequest('bitcoin:BCRT1QXYZ?amount=0.001')).toBe(
    'bcrt1qxyz?amount=0.001',
  );
});

test('reads the payment hash of an invoice, bare or inside a Bitcoin link', () => {
  const hash = hex(2);
  const bare = invoice(hash, 2);
  expect(paymentHashOf(bare)).toBe(hash);
  expect(paymentHashOf(`lightning:${bare.toUpperCase()}`)).toBe(hash);
  expect(paymentHashOf(`bitcoin:bcrt1qaddress?lightning=${bare}`)).toBe(hash);
  // All in capitals, as BIP 321 allows and a till may present it.
  expect(paymentHashOf(`BITCOIN:?LIGHTNING=${bare.toUpperCase()}`)).toBe(hash);
  expect(paymentHashOf('bcrt1qaddress')).toBeNull();
  expect(paymentHashOf('lnbc-request')).toBeNull();
  expect(paymentHashOf('')).toBeNull();
});

// One of the BOLT 11 specification's example invoices, whose payment hash is
// the bytes 00 to 09 over and over, ending 01 02. Its checksum is real, so
// the wallet core reads it.
const SPEC_HASH =
  '0001020304050607080900010203040506070809000102030405060708090102';
const COFFEE =
  'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';

test('an invoice a link carries is the same request in every spelling the wallet core reads', () => {
  const link = (query: string) =>
    `bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.0025&${query}`;
  const plain = link(`lightning=${COFFEE}`);
  for (const request of [
    link(`lightning=lightning:${COFFEE}`),
    link(`LIGHTNING=LIGHTNING:${COFFEE.toUpperCase()}`),
    link(`lightning=%6C${COFFEE.slice(1)}`),
    link(`%6Cightning=${COFFEE}`),
    link(`lightning=${COFFEE.slice(0, 40)}%20${COFFEE.slice(40)}`),
    link(`lightning=${COFFEE}#fragment`),
    // A zero-width space, as copied text carries one, inside the invoice.
    link(`lightning=${COFFEE.slice(0, 40)}\u200b${COFFEE.slice(40)}`),
    // Wrapped as a message wraps a link, with the invoice its last field.
    `<${plain}>`,
  ]) {
    expect(paymentHashOf(request)).toBe(SPEC_HASH);
    expect(paidOnce(request)).toBe(true);
    // A review refused: the engine has a payment of the invoice out.
    holdRequest(request, { status: 'uncertain' });
    expect(heldRequest(plain)).toEqual({ status: 'uncertain' });
    // That payment failing lets the request go, which takes its hash.
    const failed = activityOf('sent', 'failed', {
      paymentHash: SPEC_HASH,
      timestamp: Date.now(),
    });
    expect(heldRequest(request, [failed])).toBeNull();
  }
  // A half-written escape reads as no invoice, and does not throw.
  expect(paymentHashOf(link(`lightning=%6${COFFEE}`))).toBeNull();
});

test('reads the payment hash of a real invoice, as the BOLT 11 examples give it', () => {
  const donation =
    'lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql';
  expect(paymentHashOf(donation)).toBe(SPEC_HASH);
  expect(paymentHashOf(COFFEE)).toBe(SPEC_HASH);
  expect(paymentHashOf(`bitcoin:bc1qaddress?lightning=${COFFEE}`)).toBe(
    SPEC_HASH,
  );
});

test('a payment of unknown outcome holds its request, in every spelling', () => {
  const request = invoice(hex(3), 3);
  holdRequest(request, { status: 'uncertain' });
  for (const spelling of [
    request,
    ` ${request} `,
    request.toUpperCase(),
    `lightning:${request}`,
  ]) {
    expect(heldRequest(spelling)).toEqual({ status: 'uncertain' });
  }
});

test('a pending payment holds too, and an outcome lets a request that may be paid again go', () => {
  for (const status of ['completed', 'failed'] as const) {
    const request = `bitcoin:bcrt1q${status}`;
    holdRequest(request, { status: 'pending', txid: hex(40) });
    expect(heldRequest(request)).toEqual({ status: 'pending' });
    holdRequest(request, { status });
    expect(heldRequest(request)).toBeNull();
  }
});

test('an invoice, or a Bitcoin request that names its amount, is paid once', () => {
  expect(paidOnce(invoice(hex(9), 9))).toBe(true);
  expect(paidOnce(`LIGHTNING:${invoice(hex(9), 9).toUpperCase()}`)).toBe(true);
  expect(paidOnce('bitcoin:bcrt1qonce?amount=0.0001')).toBe(true);
  expect(paidOnce('BITCOIN:BCRT1QONCE?label=x&amount=0.5')).toBe(true);
  expect(paidOnce(`bitcoin:bcrt1qonce?lightning=${invoice(hex(9), 9)}`)).toBe(
    true,
  );
  // An address, or a request that leaves the amount to the payer, may be
  // paid again, and so may an offer.
  expect(paidOnce('bcrt1qagain')).toBe(false);
  expect(paidOnce('bitcoin:bcrt1qagain')).toBe(false);
  expect(paidOnce('bitcoin:bcrt1qagain?label=amount')).toBe(false);
  expect(paidOnce('bitcoin:bcrt1qagain?amount=0')).toBe(false);
  expect(paidOnce('lno1offer')).toBe(false);
});

test('a request paid once is held paid for good as soon as its payment completes, before the history shows it', () => {
  const hash = hex(10);
  const request = invoice(hash, 10);
  holdRequest(request, { status: 'pending', calling: true });
  holdRequest(request, { status: 'completed' });
  // The history has not been read since: nothing shows the payment yet.
  expect(heldRequest(request)).toEqual({ status: 'completed' });
  expect(heldRequest(`lightning:${request}`, [])).toEqual({
    status: 'completed',
  });
  // Or it still shows it going out, from a read made before it landed.
  const going = activityOf('sent', 'pending', { paymentHash: hash });
  expect(heldRequest(request, [going])).toEqual({ status: 'completed' });
  // Once the history shows it done, the request points at that payment.
  const done = { ...going, status: 'completed' as const };
  expect(heldRequest(request, [done])).toEqual({
    status: 'completed',
    item: done,
  });
});

test('a Bitcoin request that names its amount is held paid, and a bare address is let go', () => {
  const priced = 'bitcoin:bcrt1qpriced?amount=0.0001';
  holdRequest(priced, { status: 'completed', txid: hex(11) });
  expect(heldRequest(priced)).toEqual({ status: 'completed' });
  const bare = 'bcrt1qbare';
  holdRequest(bare, { status: 'pending', txid: hex(12) });
  holdRequest(bare, { status: 'completed', txid: hex(12) });
  expect(heldRequest(bare)).toBeNull();
});

test('a request that may be paid again keeps its completion apart until it is paid again', () => {
  // For a screen whose held ring was watching the payment: the held set
  // lets the request go, and the ring resolves rather than drop back.
  const bare = 'bcrt1qkept';
  const txid = hex(17);
  holdRequest(bare, { status: 'pending', calling: true });
  expect(completedHere(bare)).toBeNull();
  holdRequest(bare, { status: 'completed', txid });
  expect(heldRequest(bare)).toBeNull();
  expect(completedHere(bare)).toEqual({ status: 'completed', txid });
  // However it is copied.
  expect(completedHere(`BITCOIN:${bare.toUpperCase()}?label=x`)).toEqual({
    status: 'completed',
    txid,
  });
  // Paid again, it is forgotten, and an attempt that fails keeps nothing.
  holdRequest(bare, { status: 'pending', calling: true });
  expect(completedHere(bare)).toBeNull();
  holdRequest(bare, { status: 'failed' });
  expect(completedHere(bare)).toBeNull();
  // Nor does a test that starts afresh.
  holdRequest(bare, { status: 'completed', txid });
  clearHeldRequests();
  expect(completedHere(bare)).toBeNull();
});

test('a request paid once keeps no completion apart: the held set keeps it paid', () => {
  const request = 'bitcoin:bcrt1qoncekept?amount=0.0001';
  holdRequest(request, { status: 'pending', calling: true });
  holdRequest(request, { status: 'completed', txid: hex(18) });
  expect(heldRequest(request)).toEqual({ status: 'completed' });
  expect(completedHere(request)).toBeNull();
});

test('the history seeing a request that may be paid again complete keeps the completion apart too', () => {
  const bare = 'bcrt1qhistorykept';
  const txid = hex(19);
  holdRequest(bare, { status: 'pending', txid });
  const going = activityOf('sent', 'pending', { rail: 'chain', txid });
  expect(heldRequest(bare, [going])).toEqual({
    status: 'pending',
    item: going,
  });
  expect(completedHere(bare)).toBeNull();
  const done = { ...going, status: 'completed' as const };
  expect(heldRequest(bare, [done])).toBeNull();
  expect(completedHere(bare)).toMatchObject({ status: 'completed', txid });
  // One the history shows failed keeps nothing.
  const other = 'bcrt1qhistoryfailed';
  holdRequest(other, { status: 'pending', txid: hex(20) });
  const failed = activityOf('sent', 'failed', { rail: 'chain', txid: hex(20) });
  expect(heldRequest(other, [failed])).toBeNull();
  expect(completedHere(other)).toBeNull();
});

test('a failed payment moved no money, so its request may be paid again', () => {
  const request = invoice(hex(13), 13);
  holdRequest(request, { status: 'pending', calling: true });
  holdRequest(request, { status: 'failed' });
  expect(heldRequest(request)).toBeNull();
});

test('the history holds a request whose invoice it shows unsettled', () => {
  const hash = hex(5);
  const request = invoice(hash, 5);
  for (const status of ['pending', 'uncertain'] as const) {
    const item = activityOf('sent', status, { paymentHash: hash });
    expect(heldRequest(request, [item])).toEqual({ status, item });
  }
  // Failed, or money that came in rather than went out, holds nothing.
  expect(
    heldRequest(request, [activityOf('sent', 'failed', { paymentHash: hash })]),
  ).toBeNull();
  expect(
    heldRequest(request, [
      activityOf('received', 'pending', { paymentHash: hash }),
    ]),
  ).toBeNull();
});

test('the history lets go of a request once it shows the payment failed', () => {
  const hash = hex(6);
  const request = invoice(hash, 6);
  holdRequest(request, { status: 'uncertain', paymentHash: hash });
  const item = activityOf('sent', 'uncertain', { paymentHash: hash });
  expect(heldRequest(request, [item])).toEqual({ status: 'uncertain', item });
  // The row as it reads once the attempt has failed, which is after it began.
  const failed = { ...item, status: 'failed' as const, timestamp: Date.now() };
  expect(heldRequest(request, [failed])).toBeNull();
  // Settled for good: without the history, it stays let go.
  expect(heldRequest(request)).toBeNull();
});

test('the history alone knows an invoice paid, and holds it paid from then on', () => {
  const hash = hex(14);
  const request = invoice(hash, 14);
  const paid = activityOf('sent', 'completed', { paymentHash: hash });
  // Paid before this process, or from another device: this app saw nothing.
  expect(heldRequest(request, [paid])).toEqual({
    status: 'completed',
    item: paid,
  });
  expect(heldRequest(request)).toEqual({ status: 'completed' });
});

describe('a Bitcoin request that names its amount, after a restart', () => {
  // The address of the BOLT 11 examples' fallback, and a legacy one, whose
  // capitals are part of it.
  const ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const LEGACY = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
  const request = `bitcoin:${ADDRESS}?amount=0.0001`;
  /**
   * The row the engine keeps for a payment to an address: its submission,
   * with the address and the amount paid. A new process knows neither its
   * id nor its transaction, so nothing here is held by `holdRequest`.
   */
  const row = (
    status: 'pending' | 'uncertain' | 'completed' | 'failed',
    over: Parameters<typeof activityOf>[2] = {},
  ) =>
    activityOf('sent', status, {
      rail: 'chain',
      id: submissionId('review-before-restart'),
      address: ADDRESS,
      amountSats: 10_000,
      ...over,
    });

  test('is held paid by the payment the history shows to its address', () => {
    const paid = row('completed');
    expect(heldRequest(request, [paid])).toEqual({
      status: 'completed',
      item: paid,
    });
    // However it is copied.
    clearHeldRequests();
    for (const spelling of [
      `BITCOIN:${ADDRESS.toUpperCase()}?amount=0.0001`,
      `bitcoin:${ADDRESS}?label=coffee&amount=0.00010000&message=hi`,
      // As the wallet core reads it: a question mark in a label is the
      // label's, and an escaped amount is still the amount.
      `bitcoin:${ADDRESS}?label=Coffee?&amount=0.0001`,
      `bitcoin:${ADDRESS}?amount=0%2E0001`,
    ]) {
      expect(paidOnce(spelling)).toBe(true);
      expect(heldRequest(spelling, [paid])).toEqual({
        status: 'completed',
        item: paid,
      });
    }
    // And kept paid once the history moves on.
    expect(heldRequest(request)).toEqual({ status: 'completed' });
  });

  test('is held while that payment may still land', () => {
    for (const status of ['pending', 'uncertain'] as const) {
      const item = row(status);
      expect(heldRequest(request, [item])).toEqual({ status, item });
    }
    // Nothing is kept of it: the history alone holds it, and lets it go.
    expect(heldRequest(request)).toBeNull();
  });

  test('is held though its label spells a Lightning field, or the one it carries cannot be read', () => {
    // The wallet core reads no invoice in either, and pays the address.
    const paid = row('completed');
    for (const spelling of [
      `bitcoin:${ADDRESS}?amount=0.0001&label=Coffee?lightning=counter`,
      `bitcoin:${ADDRESS}?amount=0.0001&lightning=broken`,
    ]) {
      clearHeldRequests();
      expect(paymentHashOf(spelling)).toBeNull();
      expect(heldRequest(spelling, [paid])).toEqual({
        status: 'completed',
        item: paid,
      });
      // The same request as the one without the field.
      expect(heldRequest(request)).toEqual({ status: 'completed' });
    }
  });

  test('may be paid again when that payment failed', () => {
    expect(heldRequest(request, [row('failed')])).toBeNull();
    // A later attempt that landed holds it, whatever failed before.
    const paid = row('completed', { id: submissionId('review-retried') });
    expect(heldRequest(request, [row('failed'), paid])).toEqual({
      status: 'completed',
      item: paid,
    });
  });

  test('is not held by a payment of another amount, to another address, or received', () => {
    for (const other of [
      row('completed', { amountSats: 10_001 }),
      row('completed', { address: LEGACY }),
      row('completed', { address: undefined }),
      activityOf('received', 'completed', {
        rail: 'chain',
        address: ADDRESS,
        amountSats: 10_000,
      }),
    ]) {
      expect(heldRequest(request, [other])).toBeNull();
    }
  });

  test('a legacy address is found by its own capitals alone', () => {
    const paid = row('completed', { address: LEGACY });
    const other = LEGACY.replace('W', 'w');
    expect(heldRequest(`bitcoin:${other}?amount=0.0001`, [paid])).toBeNull();
    expect(heldRequest(`bitcoin:${LEGACY}?amount=0.0001`, [paid])).toEqual({
      status: 'completed',
      item: paid,
    });
  });

  test('a bare address, or a request that names no amount, may still be paid again', () => {
    const history = [row('completed'), row('pending', { seed: 1 })];
    for (const again of [
      ADDRESS,
      `bitcoin:${ADDRESS}`,
      `bitcoin:${ADDRESS}?label=tips`,
    ]) {
      expect(heldRequest(again, history)).toBeNull();
      expect(completedHere(again)).toBeNull();
    }
  });

  test('an older attempt that failed does not let go of the one going out', () => {
    const earlier = row('failed', { timestamp: Date.now() - 60_000 });
    holdRequest(request, { status: 'pending', calling: true, id: 'review-2' });
    expect(heldRequest(request, [earlier])).toEqual({ status: 'pending' });
    // Answered, and its own row not yet in the history.
    holdRequest(request, { status: 'pending', id: 'review-2' });
    expect(heldRequest(request, [earlier])).toEqual({ status: 'pending' });
    // Its own row failing lets it go.
    const own = row('failed', { id: submissionId('review-2') });
    expect(heldRequest(request, [own, earlier])).toBeNull();
  });

  test('another attempt that failed does not let go of one whose outcome is unknown, though the clock went back between them', () => {
    // The first attempt's row carries a later time than the retry began at.
    const first = row('failed', {
      id: submissionId('review-1'),
      timestamp: Date.now() + 15_000,
    });
    holdRequest(request, { status: 'pending', calling: true, id: 'review-2' });
    holdRequest(request, { status: 'uncertain', id: 'review-2' });
    expect(heldRequest(request, [first])).toEqual({ status: 'uncertain' });
    // Its own row is the one that speaks for it.
    const own = row('uncertain', { id: submissionId('review-2') });
    expect(heldRequest(request, [own, first])).toEqual({
      status: 'uncertain',
      item: own,
    });
    expect(
      heldRequest(request, [{ ...own, status: 'failed' }, first]),
    ).toBeNull();
  });

  test('a funding envelope does not name the amount, live or run out', () => {
    // A direct-funding offer for 10,000 sats, valid until 2100.
    const envelope =
      'AwswVXqfxOkOM1h9osfsETZv4owKtvGzcsGmokauY_dPkx6DZeFaCJxo1hkAAAAAAAJVAfVrcue5mUQ7g2rhv_TG__UUlD0_ZncwKpGJlJvZnAO7LMPYAAEAAAAAAAAnEAc8cabbEEV6r-QZToO47SJXjMH2K2CVyv80aZ7TCD1yAiA9WneUsc7rCCVCX3yZttPwDSpHZIGeu9j1Ei9MaYajAAESIzRFVmd4iZqrvM3e7wARIjNEVWZ3iJmqu8zd7v8QITJDVGV2h5ipusvc7f4PIDFCU2R1hpeoucrb7P0OHzBB';
    const funded = `bitcoin:${ADDRESS}?bgnq=${envelope}`;
    expect(paidOnce(funded)).toBe(false);
    // Held under its address, so the hold does not move when the offer ends.
    holdRequest(funded, { status: 'pending' });
    expect(heldRequest(ADDRESS)).toEqual({ status: 'pending' });
  });

  test('an attempt this app has no submission for is still let go by a later failure', () => {
    holdRequest(request, { status: 'uncertain' });
    const later = row('failed', { timestamp: Date.now() + 1_000 });
    expect(heldRequest(request, [later])).toBeNull();
  });
});

test('an on-chain payment is found in the history by its transaction', () => {
  const txid = hex(7);
  const request = 'bitcoin:bcrt1qonchain?amount=0.0001';
  holdRequest(request, { status: 'pending', txid });
  const item = activityOf('sent', 'pending', { rail: 'chain', txid });
  expect(heldRequest(request, [item])).toEqual({ status: 'pending', item });
  // It names its amount, so once confirmed it is paid.
  const done = { ...item, status: 'completed' as const };
  expect(heldRequest(request, [done])).toEqual({
    status: 'completed',
    item: done,
  });
  // A bare address is let go once its payment completes.
  const bare = 'bcrt1qonchainbare';
  holdRequest(bare, { status: 'pending', txid: hex(15) });
  const sent = activityOf('sent', 'completed', {
    rail: 'chain',
    txid: hex(15),
  });
  expect(heldRequest(bare, [sent])).toBeNull();
});

test('an address payment answered without its transaction is found in the history by its submission', () => {
  // The engine answers a splice-out as the splice starts, before its
  // transaction exists, and the history names it once it is broadcast.
  const bare = 'bcrt1qsubmittedbare';
  holdRequest(bare, { status: 'pending', calling: true, id: 'review-1' });
  // The answer comes under the payment's own id, which wins.
  holdRequest(bare, { status: 'pending', id: 'p-1' });
  const going = activityOf('sent', 'pending', {
    rail: 'chain',
    id: submissionId('p-1'),
    timestamp: Date.now() - 60_000,
  });
  expect(heldRequest(bare, [going])).toEqual({
    status: 'pending',
    item: going,
  });
  // Broadcast, and still pending: held, so it is not paid twice.
  const broadcast = { ...going, txid: hex(21) };
  expect(heldRequest(bare, [broadcast])).toEqual({
    status: 'pending',
    item: broadcast,
  });
  // Confirmed: an address that may be paid again is let go, and its
  // completion kept apart for a screen that watched it, though the row is
  // older than the attempt, since it is the attempt's own.
  const done = { ...broadcast, status: 'completed' as const };
  expect(heldRequest(bare, [done])).toBeNull();
  expect(completedHere(bare)).toMatchObject({
    status: 'completed',
    txid: hex(21),
  });
  // Another submission says nothing about this one.
  const other = 'bcrt1qsubmittedother';
  holdRequest(other, { status: 'pending', id: 'p-2' });
  const stranger = activityOf('sent', 'failed', {
    rail: 'chain',
    id: submissionId('p-3'),
    timestamp: Date.now() - 60_000,
  });
  expect(heldRequest(other, [stranger])).toEqual({ status: 'pending' });
  // Its own failing lets it go.
  const failed = { ...stranger, id: submissionId('p-2') };
  expect(heldRequest(other, [failed])).toBeNull();
  expect(completedHere(other)).toBeNull();
});

test('an answer without an id keeps the one its payment went out under', () => {
  const bare = 'bcrt1qsubmittedkept';
  holdRequest(bare, { status: 'pending', calling: true, id: 'review-4' });
  holdRequest(bare, { status: 'uncertain' });
  const row = activityOf('sent', 'uncertain', {
    rail: 'chain',
    id: submissionId('review-4'),
  });
  expect(heldRequest(bare, [row])).toEqual({ status: 'uncertain', item: row });
});

test('a payment going out is held against an earlier attempt the history shows settled', () => {
  const hash = hex(8);
  const request = invoice(hash, 8);
  const earlier = activityOf('sent', 'failed', { paymentHash: hash });
  holdRequest(request, { status: 'pending', calling: true });
  // The call has not answered: the failed attempt is an older one.
  expect(heldRequest(request, [earlier])).toEqual({ status: 'pending' });
  expect(heldRequest(request)).toEqual({ status: 'pending' });
  // Its answer is what lets it go.
  holdRequest(request, { status: 'failed' });
  expect(heldRequest(request, [earlier])).toBeNull();
});

test('an answered attempt is held against an older failed attempt the history still shows', () => {
  for (const status of ['pending', 'uncertain'] as const) {
    clearHeldRequests();
    const hash = hex(16);
    const request = invoice(hash, 16);
    // The usual retry: the history shows the attempt that failed before.
    const earlier = activityOf('sent', 'failed', {
      paymentHash: hash,
      timestamp: Date.now() - 60_000,
    });
    holdRequest(request, { status: 'pending', calling: true });
    holdRequest(request, { status });
    expect(heldRequest(request, [earlier])).toEqual({ status });
    expect(heldRequest(request, [])).toEqual({ status });
    // A row as new as this attempt speaks for it.
    const now = { ...earlier, timestamp: Date.now() };
    expect(heldRequest(request, [now])).toBeNull();
  }
});

test('an invoice is one request bare, with its scheme, or inside a Bitcoin link', () => {
  const hash = hex(17);
  const bare = invoice(hash, 17);
  const unified = `bitcoin:bcrt1qunified?amount=0.00001&lightning=${bare}`;
  holdRequest(unified, { status: 'pending', calling: true });
  expect(heldRequest(bare)).toEqual({ status: 'pending' });
  expect(heldRequest(`LIGHTNING:${bare.toUpperCase()}`)).toEqual({
    status: 'pending',
  });
  holdRequest(unified, { status: 'completed' });
  expect(heldRequest(bare)).toEqual({ status: 'completed' });
  clearHeldRequests();
  holdRequest(bare, { status: 'completed' });
  expect(heldRequest(unified)).toEqual({ status: 'completed' });
  // A Lightning-only link whose field name is in capitals carries it too.
  expect(heldRequest(`bitcoin:?LIGHTNING=${bare.toUpperCase()}`)).toEqual({
    status: 'completed',
  });
  expect(heldRequest(`BITCOIN:?LIGHTNING=${bare.toUpperCase()}`)).toEqual({
    status: 'completed',
  });
});

test('a Bitcoin request is its address and amount, whatever its label or order', () => {
  const priced = 'bitcoin:bcrt1qpricedkey?amount=0.0001';
  holdRequest(priced, { status: 'uncertain' });
  for (const spelling of [
    'bitcoin:bcrt1qpricedkey?label=coffee&amount=0.0001',
    'BITCOIN:BCRT1QPRICEDKEY?amount=0.00010000&message=hi',
    'bcrt1qpricedkey?amount=.0001',
  ]) {
    expect(heldRequest(spelling)).toEqual({ status: 'uncertain' });
  }
  // Another amount, or the bare address, is another request.
  expect(heldRequest('bitcoin:bcrt1qpricedkey?amount=0.0002')).toBeNull();
  expect(heldRequest('bcrt1qpricedkey')).toBeNull();
});

test('a screen is told each time this app holds or lets go of a request', () => {
  const heard = jest.fn();
  const stop = subscribeHeld(heard);
  const before = heldVersion();
  holdRequest('lnbc-told', { status: 'pending', calling: true });
  holdRequest('lnbc-told', { status: 'failed' });
  clearHeldRequests();
  expect(heard).toHaveBeenCalledTimes(3);
  expect(heldVersion()).toBe(before + 3);
  stop();
  holdRequest('lnbc-told', { status: 'uncertain' });
  expect(heard).toHaveBeenCalledTimes(3);
});

test('nothing holds an empty request', () => {
  holdRequest('  ', { status: 'uncertain' });
  expect(heldRequest('  ')).toBeNull();
});
