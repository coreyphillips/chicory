import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
} from '@beignet/wallet-core';
import { isUncertain } from '../src/scenes/send/model';

/**
 * A unified request is paid over Lightning when the wallet can send that
 * much, and by direct funding from a confirmed coin when it cannot. The
 * engine refuses to pay one invoice twice over Lightning, but as pinned it
 * does not weigh a direct funding against an invoice already on its way.
 * Both settling pays the recipient twice, so the installed wallet core reads
 * the payment first and hands the engine the hash to judge at admission.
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

/**
 * An engine holding a confirmed coin that covers the request. `payment` is
 * its record of the invoice's outgoing Lightning payment: a status, null for
 * no record, or an error the read throws. `htlcOut` is an HTLC that can still
 * settle behind a FAILED record, which only the funding route knows about.
 * `afterRead` runs once a record has been read. `funding`, when set, is what
 * the funding route answers with. Tests change these between calls.
 */
function engine(start: {
  payment: string | Error | null;
  sendableSats: number;
  htlcOut?: boolean;
  afterRead?: () => void;
  funding?: Promise<unknown>;
}) {
  const state = { ...start };
  let admitted = 0;
  const client = new EmbeddedWalletClient({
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
          // The HTLC is out and holds the balance it was sent from.
          state.payment = 'PENDING';
          state.sendableSats = 0;
          return { status: 'PENDING', paymentHash: HASH };
        }
        if (route === '/direct-funding/send') {
          // The engine judges the invoice itself as it admits the spend.
          expect((body as { paymentHash?: string }).paymentHash).toBe(HASH);
          if (state.funding) return state.funding;
          if (
            state.htlcOut ||
            (state.payment !== null && state.payment !== 'FAILED')
          )
            throw coded('DUPLICATE_PAYMENT', 'This invoice is paid');
          admitted += 1;
          return {
            offerId: 'dd'.repeat(16),
            status: 'SIGNED_PENDING',
            fundingTxid: 'ef'.repeat(32),
          };
        }
        throw new Error(`Unexpected wallet request: ${method} ${path}`);
      },
    },
  });
  const funded = () => admitted;
  return { client, state, funded };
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

test('a funding that fails leaves the lock of a Lightning payment sent while it was out', async () => {
  const { client, state } = engine({ payment: null, sendableSats: 50000 });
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
  expect(await client.send(lightning)).toMatchObject({ status: 'pending' });
  answer({ offerId: 'dd'.repeat(16), status: 'ABORTED' });
  expect(await funded).toMatchObject({ status: 'failed' });
  // The invoice is still on its way, whatever the wallet can now send.
  state.sendableSats = 50000;
  await expect(client.prepareSend({ request: UNIFIED })).rejects.toMatchObject(
    refused,
  );
});
