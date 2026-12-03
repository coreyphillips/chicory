import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
} from '@beignet/wallet-core';
import { isUncertain } from '../src/scenes/send/model';

/**
 * A unified request is paid over Lightning when the wallet can send that
 * much, and by direct funding from a confirmed coin when it cannot. The
 * engine refuses to pay one invoice twice over Lightning, but as pinned it
 * does not weigh a direct funding against the invoice, in either order.
 * Both settling pays the recipient twice. So the installed wallet core reads
 * the Lightning payment before a funding, and the engine's journal of
 * fundings before a Lightning payment, and the engine judges the invoice's
 * hash at admission both ways.
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
// 10,000 sats. The fake engine below decodes it, so only its shape matters.
const INVOICE =
  'lnbc100u1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5px80g';
const HASH = 'ab'.repeat(32);
// A direct-funding offer for 10,000 sats, valid until 2100.
const ENVELOPE =
  'AwswVXqfxOkOM1h9osfsETZv4owKtvGzcsGmokauY_dPkx6DZeFaCJxo1hkAAAAAAAJVAfVrcue5mUQ7g2rhv_TG__UUlD0_ZncwKpGJlJvZnAO7LMPYAAEAAAAAAAAnEAc8cabbEEV6r-QZToO47SJXjMH2K2CVyv80aZ7TCD1yAiA9WneUsc7rCCVCX3yZttPwDSpHZIGeu9j1Ei9MaYajAAESIzRFVmd4iZqrvM3e7wARIjNEVWZ3iJmqu8zd7v8QITJDVGV2h5ipusvc7f4PIDFCU2R1hpeoucrb7P0OHzBB';
const UNIFIED = `bitcoin:${ADDRESS}?amount=0.0001&lightning=${INVOICE}&bgnq=${ENVELOPE}`;

const coded = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

type Row = {
  method: string;
  envelope: string;
  requestId?: string;
  invoiceHash?: string;
  receiptHash?: string;
  status: string;
};

/** The engine's reading of a funding's state, as its runtime journals it. */
const journaled = (status: string) =>
  status === 'CONFIRMED'
    ? 'completed'
    : status === 'SIGNED_PENDING' || status === 'MEMPOOL_SEEN'
    ? 'pending'
    : 'failed';

/**
 * An engine holding a confirmed coin that covers the request. `payment` is
 * its record of the invoice's outgoing Lightning payment: a status, null for
 * no record, or an error the read throws. `htlcOut` is an HTLC that can still
 * settle behind a FAILED record, which only the funding route knows about.
 * `afterRead` runs once a record has been read. `funding`, when set, is what
 * the funding route answers with. `rows` is the runtime's journal of
 * fundings, which outlives a client. Tests change these between calls.
 */
function engine(start: {
  payment: string | Error | null;
  sendableSats: number;
  htlcOut?: boolean;
  afterRead?: () => void;
  funding?: Promise<unknown>;
  rows?: Row[];
}) {
  const state = { rows: [] as Row[], ...start };
  let admitted = 0;
  let paid = 0;
  const options = {
    walletId: 'wallet',
    runtime: {
      request: async ({ method, path, body }) => {
        const route = path.replace('/wallets/wallet/api', '');
        if (path === '/api/wallets/wallet') {
          return {
            id: 'wallet',
            network: 'mainnet',
            lfbw: { enabled: true, primaryPubkey: PRIMARY, setup: 'ready' },
          };
        }
        if (path === '/api/wallets/wallet/activity') return state.rows;
        if (route === '/utxos') return [{ height: 800000, valueSats: 30000 }];
        if (route === '/liquidity') return { sendableSats: state.sendableSats };
        if (route === '/peers')
          return [{ pubkey: PRIMARY, state: 'connected' }];
        if (route === '/channels') return [];
        if (route === '/fees/estimates') return { normal: 2 };
        if (route === '/invoice/decode') {
          return {
            paymentHash: HASH,
            amountSats: 10000,
            timestamp: Math.floor(Date.now() / 1000),
            expiry: 3600,
          };
        }
        if (route === `/payment?paymentHash=${HASH}`) {
          const { payment } = state;
          state.afterRead?.();
          if (payment instanceof Error) throw payment;
          if (payment === null) throw coded('NOT_FOUND', 'Payment not found');
          return { paymentHash: HASH, status: payment };
        }
        if (route === '/payment/estimate') return { estimatedFeeSats: 1 };
        if (route === '/invoice/pay-safe') {
          // The engine judges the invoice against its fundings as it admits
          // the payment.
          if (
            state.rows.some(
              row => row.invoiceHash === HASH && row.status !== 'failed',
            )
          )
            throw coded('DUPLICATE_PAYMENT', 'This invoice is paid');
          paid += 1;
          // The HTLC is out and holds the balance it was sent from.
          state.payment = 'PENDING';
          state.sendableSats = 0;
          return { status: 'PENDING', paymentHash: HASH };
        }
        if (route === '/direct-funding/send') {
          const { request, requestId, paymentHash, receiptHash } = body as {
            request: string;
            requestId: string;
            paymentHash?: string;
            receiptHash?: string;
          };
          // The engine judges the invoice itself as it admits the spend.
          expect(paymentHash).toBe(HASH);
          if (
            state.htlcOut ||
            (state.payment !== null && state.payment !== 'FAILED')
          )
            throw coded('DUPLICATE_PAYMENT', 'This invoice is paid');
          // Journaled before the spend, as the runtime does.
          const row: Row = {
            method: 'direct-funding',
            envelope: request,
            requestId,
            invoiceHash: paymentHash,
            receiptHash,
            status: 'uncertain',
          };
          state.rows.push(row);
          const answer = (await (state.funding ?? {
            offerId: 'dd'.repeat(16),
            status: 'SIGNED_PENDING',
            fundingTxid: 'ef'.repeat(32),
          })) as { status: string };
          row.status = journaled(answer.status);
          if (row.status !== 'failed') admitted += 1;
          return answer;
        }
        throw new Error(`Unexpected wallet request: ${method} ${path}`);
      },
    },
  } satisfies ConstructorParameters<typeof EmbeddedWalletClient>[0];
  // A client reopened over the same engine knows only what it journaled.
  const reopen = () => new EmbeddedWalletClient(options);
  const funded = () => admitted;
  const overLightning = () => paid;
  return { client: reopen(), reopen, state, funded, overLightning };
}

const refused = { code: 'ALREADY_SUBMITTED' };
// A funding refused at the send never went out, and says so with its own
// code: Send holds a request on ALREADY_SUBMITTED until a row of that
// submission settles, and this one has no row.
const unsent = { code: 'DUPLICATE_PAYMENT' };

test.each(['PENDING', 'COMPLETED', 'UNKNOWN'])(
  'a fresh client refuses direct funding for an invoice the engine holds as %s over Lightning',
  async payment => {
    const { client, funded } = engine({ payment, sendableSats: 0 });
    await expect(
      client.prepareSend({ request: UNIFIED }),
    ).rejects.toMatchObject(refused);
    expect(funded()).toBe(0);
  },
);

test.each([null, 'FAILED'])(
  'direct funding goes ahead when the Lightning payment is absent or has failed (%s)',
  async payment => {
    const { client, funded } = engine({ payment, sendableSats: 0 });
    const review = await client.prepareSend({ request: UNIFIED });
    expect(review).toMatchObject({
      route: 'bitcoin',
      method: 'direct-funding',
    });
    expect(await client.send(review)).toMatchObject({ status: 'pending' });
    expect(funded()).toBe(1);
  },
);

test('a Lightning payment that another client started after the review stops the send', async () => {
  const { client, state, funded } = engine({ payment: null, sendableSats: 0 });
  const review = await client.prepareSend({ request: UNIFIED });
  state.payment = 'PENDING';
  await expect(client.send(review)).rejects.toMatchObject(unsent);
  expect(funded()).toBe(0);
  // Once that payment has failed, the same review can still be sent.
  state.payment = 'FAILED';
  expect(await client.send(review)).toMatchObject({ status: 'pending' });
  expect(funded()).toBe(1);
});

test('a failed Lightning payment whose HTLC is still out stops the send', async () => {
  const { client, state, funded } = engine({
    payment: 'FAILED',
    sendableSats: 0,
    htlcOut: true,
  });
  const review = await client.prepareSend({ request: UNIFIED });
  const refusal = await client.send(review).catch(error => error);
  expect(refusal).toMatchObject(unsent);
  expect(isUncertain(refusal)).toBe(false);
  expect(funded()).toBe(0);
  // The refusal does not turn the next review into a payment of the address.
  const again = await client.prepareSend({ request: UNIFIED });
  expect(again.method).toBe('direct-funding');
  state.htlcOut = false;
  expect(await client.send(again)).toMatchObject({ status: 'pending' });
  expect(funded()).toBe(1);
});

test('a Lightning payment that starts after the last read is stopped by the engine', async () => {
  const { client, state, funded } = engine({ payment: null, sendableSats: 0 });
  const review = await client.prepareSend({ request: UNIFIED });
  state.afterRead = () => {
    state.payment = 'PENDING';
  };
  await expect(client.send(review)).rejects.toMatchObject(unsent);
  expect(funded()).toBe(0);
});

test('a payment record that cannot be read is not taken for no payment', async () => {
  const { client, funded } = engine({
    payment: coded('STORAGE_ERROR', 'The payment row could not be read.'),
    sendableSats: 0,
  });
  await expect(client.prepareSend({ request: UNIFIED })).rejects.toMatchObject({
    code: 'STORAGE_ERROR',
  });
  expect(funded()).toBe(0);
});

test('the client that sent the invoice over Lightning does not fund it directly while that is pending', async () => {
  const { client, state, funded } = engine({
    payment: null,
    sendableSats: 50000,
  });
  const lightning = await client.prepareSend({ request: UNIFIED });
  expect(lightning.route).toBe('lightning');
  expect(await client.send(lightning)).toMatchObject({ status: 'pending' });
  // The balance is held by the payment in flight, so the request would now
  // fall through to the coin.
  expect(state.sendableSats).toBe(0);
  await expect(client.prepareSend({ request: UNIFIED })).rejects.toMatchObject(
    refused,
  );
  expect(funded()).toBe(0);
});

test('a Lightning payment waits for a funding of the same request that is out, and goes once it has failed', async () => {
  const { client, state, overLightning } = engine({
    payment: null,
    sendableSats: 50000,
  });
  const lightning = await client.prepareSend({ request: UNIFIED });
  state.sendableSats = 0;
  const funding = await client.prepareSend({ request: UNIFIED });
  expect(funding.method).toBe('direct-funding');
  let answer = (_: unknown) => {};
  state.funding = new Promise(resolve => {
    answer = resolve;
  });
  const funded = client.send(funding);
  // The funding is with the engine, unanswered, as the Lightning review goes.
  await new Promise(setImmediate);
  await expect(client.send(lightning)).rejects.toMatchObject(unsent);
  answer({ offerId: 'dd'.repeat(16), status: 'ABORTED' });
  expect(await funded).toMatchObject({ status: 'failed' });
  // Nothing of the funding can settle now, so the invoice is free.
  state.sendableSats = 50000;
  const again = await client.prepareSend({ request: UNIFIED });
  expect(again.route).toBe('lightning');
  expect(await client.send(again)).toMatchObject({ status: 'pending' });
  expect(overLightning()).toBe(1);
});

test.each(['SIGNED_PENDING', 'MEMPOOL_SEEN', 'CONFIRMED'])(
  'a reopened wallet does not pay a request over Lightning that it funded directly (%s)',
  async status => {
    const { client, reopen, state, funded, overLightning } = engine({
      payment: null,
      sendableSats: 0,
      funding: Promise.resolve({ offerId: 'dd'.repeat(16), status }),
    });
    const funding = await client.prepareSend({ request: UNIFIED });
    expect(funding.method).toBe('direct-funding');
    await client.send(funding);
    expect(funded()).toBe(1);
    // Journaled so the engine's record is found without the reply.
    expect(state.rows[0].receiptHash).toMatch(/^[0-9a-f]{64}$/);
    // Reopened with room to send the invoice over Lightning. The refusal
    // names the funding, so a held request can follow its row.
    state.sendableSats = 50000;
    await expect(
      reopen().prepareSend({ request: UNIFIED }),
    ).rejects.toMatchObject({ ...refused, requestId: state.rows[0].requestId });
    expect(state.rows[0].requestId).toBeTruthy();
    expect(overLightning()).toBe(0);
  },
);

test('a funding journaled without the invoice hash is matched by its envelope', async () => {
  const { client, overLightning } = engine({
    payment: null,
    sendableSats: 50000,
    rows: [{ method: 'direct-funding', envelope: ENVELOPE, status: 'pending' }],
  });
  await expect(client.prepareSend({ request: UNIFIED })).rejects.toMatchObject(
    refused,
  );
  expect(overLightning()).toBe(0);
});

test('a funding that failed does not hold the request back from Lightning', async () => {
  const { client, overLightning } = engine({
    payment: null,
    sendableSats: 50000,
    rows: [
      {
        method: 'direct-funding',
        envelope: ENVELOPE,
        invoiceHash: HASH,
        status: 'failed',
      },
    ],
  });
  const review = await client.prepareSend({ request: UNIFIED });
  expect(review.route).toBe('lightning');
  expect(await client.send(review)).toMatchObject({ status: 'pending' });
  expect(overLightning()).toBe(1);
});

test('a funding that another client sent after the Lightning review stops the send', async () => {
  const { client, reopen, state, overLightning } = engine({
    payment: null,
    sendableSats: 50000,
  });
  const lightning = await client.prepareSend({ request: UNIFIED });
  expect(lightning.route).toBe('lightning');
  state.sendableSats = 0;
  const other = reopen();
  await other.send(await other.prepareSend({ request: UNIFIED }));
  const refusal = await client.send(lightning).catch(error => error);
  expect(refusal).toMatchObject(unsent);
  expect(isUncertain(refusal)).toBe(false);
  expect(overLightning()).toBe(0);
});

test('the engine refuses the bare invoice of a funded request, and nothing is held as sent', async () => {
  const { client, state, overLightning } = engine({
    payment: null,
    sendableSats: 0,
  });
  await client.send(await client.prepareSend({ request: UNIFIED }));
  state.sendableSats = 50000;
  // Only the invoice: no envelope to match, so the engine has the word.
  const review = await client.prepareSend({ request: INVOICE });
  const refusal = await client.send(review).catch(error => error);
  expect(refusal).toMatchObject(unsent);
  expect(isUncertain(refusal)).toBe(false);
  expect(overLightning()).toBe(0);
});
