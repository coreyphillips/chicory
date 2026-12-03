import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
} from '@beignet/wallet-core';
import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../src/stage/heldRequests';

/**
 * An address no single channel covers is paid out of several channels in
 * one transaction. The engine answers that send under the quote it ran,
 * and names the composite record it started beside it. The quote lives
 * only as long as that runtime: one started again, as switching networks
 * does, lists the send under its record alone. Send holds the request by
 * the id in the answer, so the id has to be the record's for an abort read
 * after a restart to let the request go (issue 195).
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const QUOTE = 'aa'.repeat(32);
const COMPOSITE = 'cc'.repeat(32);
const OTHER = 'dd'.repeat(32);
const AMOUNT = 450000;

const channel = (channelId: string, localBalanceSats: number) => ({
  channelId,
  peerPubkey: PRIMARY,
  htlcUsable: true,
  state: 'NORMAL',
  localBalanceSats,
  remoteBalanceSats: 50000,
});

/**
 * A composite as the engine lists it: under its quote while the runtime
 * that ran it lives, and under its record after a restart.
 */
const send = (id: string, stage: string, quote?: string) => ({
  id: quote ?? id,
  compositeId: id,
  kind: 'composite',
  stage,
  address: ADDRESS,
  amountSats: AMOUNT,
  feeSats: 900,
  startedAt: Date.now(),
  ...(stage === 'ABORTED' ? { reason: 'a peer disconnected' } : {}),
});

/** The engine's runtime, with `sends` as its list of channel sends. */
function engine() {
  const state: { sends: unknown[] } = { sends: [] };
  const runtime = {
    request: async ({ path }: { method: string; path: string }) => {
      if (path === '/api/wallets/wallet') {
        return {
          id: 'wallet',
          network: 'mainnet',
          lfbw: { enabled: true, primaryPubkey: PRIMARY, setup: 'ready' },
        };
      }
      if (path === '/api/wallets/wallet/activity') return [];
      const route = path.replace('/wallets/wallet/api', '').split('?')[0];
      switch (route) {
        case '/api/config':
          return { lfbwAvailable: true, channelSendAvailable: true };
        case '/wallet/refresh':
          return { refreshed: true };
        case '/info':
          return { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 };
        case '/balance':
          return { onchain: 0, lightning: 500000, splicingSats: 0 };
        case '/liquidity':
          return { sendableSats: 490000 };
        case '/channels':
          return [channel('channel-1', 200000), channel('channel-2', 300000)];
        case '/utxos':
        case '/payments':
        case '/invoices':
        case '/transactions':
          return [];
        case '/peers':
          return [{ pubkey: PRIMARY, state: 'connected' }];
        case '/receive/requests':
          return { requests: [] };
        case '/receive/onchain':
          return {
            address: ADDRESS,
            receivedSats: 0,
            confirmedSats: 0,
            transactions: [],
          };
        case '/fees/estimates':
          return { normal: 2 };
        case '/channel/splice-quote':
          return { feeSats: 225, maxAmountSats: 280000 };
        case '/channel-send/quote':
          return {
            quoteId: QUOTE,
            kind: 'composite',
            address: ADDRESS,
            amountSats: AMOUNT,
            feeSats: 900,
            totalSats: AMOUNT + 900,
            feeratePerkw: 500,
            channels: [{ channelId: 'channel-1' }, { channelId: 'channel-2' }],
            skipped: [],
            expiresAt: Date.now() + 120000,
          };
        case '/channel-send/execute':
          // Its channels have started to negotiate; nothing is broadcast.
          return send(COMPOSITE, 'NEGOTIATING', QUOTE);
        case '/channel-send/list':
          return state.sends;
      }
      throw new Error(`Unexpected wallet request: ${path}`);
    },
  };
  const client = () =>
    new EmbeddedWalletClient({ walletId: 'wallet', runtime });
  return { state, client };
}

/** Sends the address as Send does, holding it around the call. */
async function pay(client: EmbeddedWalletClient) {
  const review = await client.prepareSend({
    request: ADDRESS,
    amountSats: AMOUNT,
  });
  expect(review.channelSend).toEqual({ kind: 'composite', channels: 2 });
  holdRequest(ADDRESS, { status: 'pending', calling: true, id: review.id });
  const result = await client.send(review);
  holdRequest(ADDRESS, result);
  return result;
}

beforeEach(() => clearHeldRequests());

test('the answer to a composite send names its record, as the engine lists it before and after a restart', async () => {
  const { state, client } = engine();
  const wallet = client();
  const result = await pay(wallet);
  expect(result).toMatchObject({
    status: 'pending',
    channelSend: { kind: 'composite', channels: 2, id: COMPOSITE },
  });
  state.sends = [send(COMPOSITE, 'NEGOTIATING', QUOTE)];
  const live = (await wallet.snapshot()).activity;
  expect(live.map(row => [row.id, row.status])).toEqual([
    [`channel-send:${COMPOSITE}`, 'pending'],
  ]);
  expect(heldRequest(ADDRESS, live)).toMatchObject({ status: 'pending' });
  // Restarted, the engine knows the send by its record only.
  state.sends = [send(COMPOSITE, 'NEGOTIATING')];
  const recovered = (await wallet.snapshot()).activity;
  expect(recovered.map(row => [row.id, row.status])).toEqual([
    [`channel-send:${COMPOSITE}`, 'pending'],
  ]);
  expect(heldRequest(ADDRESS, recovered)).toEqual({
    status: 'pending',
    item: recovered[0],
  });
});

test.each([
  ['the client that sent it', false],
  ['a client started again', true],
])(
  'a recovered abort of the held composite lets the request go, read by %s',
  async (_, fresh) => {
    const { state, client } = engine();
    const sender = client();
    await pay(sender);
    const reader = fresh ? client() : sender;
    // Another composite's abort says nothing about this one.
    state.sends = [send(OTHER, 'ABORTED'), send(COMPOSITE, 'NEGOTIATING')];
    let activity = (await reader.snapshot()).activity;
    expect(heldRequest(ADDRESS, activity)).toMatchObject({ status: 'pending' });
    state.sends = [send(OTHER, 'ABORTED')];
    activity = (await reader.snapshot()).activity;
    expect(heldRequest(ADDRESS, activity)).toMatchObject({ status: 'pending' });
    // Its own abort, after the restart, moved no money and lets it go. The
    // sender's own record of submitting it is the same payment, not one
    // still pending.
    state.sends = [send(OTHER, 'ABORTED'), send(COMPOSITE, 'ABORTED')];
    activity = (await reader.snapshot()).activity;
    expect(activity.map(row => [row.id, row.status])).toEqual([
      [`channel-send:${OTHER}`, 'failed'],
      [`channel-send:${COMPOSITE}`, 'failed'],
    ]);
    expect(heldRequest(ADDRESS, activity)).toBeNull();
  },
);
