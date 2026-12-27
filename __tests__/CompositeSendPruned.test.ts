import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
  type WalletSnapshot,
} from '@beignet/wallet-core';
import { ALL, activitySections } from '../src/scenes/activity/model';
import { mergeSnapshot } from '../src/services/activityMerge';
import { canAnnotate, paymentNoteKeys } from '../src/services/paymentNotes';
import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../src/stage/heldRequests';

/**
 * The engine forgets a settled composite send after seven days, while the
 * transaction it made still funds the channels it was paid from. Read on its
 * own, that transaction is a transfer between the wallet's own channels. The
 * payment, and the private note saved under its id, must outlive the record
 * (issue 197).
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const QUOTE = 'aa'.repeat(32);
const COMPOSITE = 'cc'.repeat(32);
const TXID = 'ef'.repeat(32);
const AMOUNT = 450000;
const FEE = 900;
const NOTE = 'March rent';

const channel = (channelId: string, localBalanceSats: number) => ({
  channelId,
  peerPubkey: PRIMARY,
  htlcUsable: true,
  state: 'NORMAL',
  localBalanceSats,
  remoteBalanceSats: 50000,
  fundingTxid: TXID,
});

/** The composite as the engine lists it, at `stage`. */
const composite = (stage: string) => ({
  id: COMPOSITE,
  compositeId: COMPOSITE,
  kind: 'composite',
  stage,
  address: ADDRESS,
  amountSats: AMOUNT,
  feeSats: FEE,
  startedAt: Date.now() - 5000,
  ...(stage === 'LOCKED' ? { txid: TXID } : {}),
});

/** The engine's runtime, with `sends` as its list of channel sends. */
function engine() {
  const state: { sends: unknown[] } = { sends: [composite('LOCKED')] };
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
        case '/transactions':
          return [
            {
              txid: TXID,
              type: 'sent',
              valueSats: -(AMOUNT + FEE),
              feeSats: FEE,
              confirmed: true,
              height: 800000,
              timestamp: Date.now() / 1000,
            },
          ];
        case '/utxos':
        case '/payments':
        case '/invoices':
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
            feeSats: FEE,
            totalSats: AMOUNT + FEE,
            feeratePerkw: 500,
            channels: [{ channelId: 'channel-1' }, { channelId: 'channel-2' }],
            skipped: [],
            expiresAt: Date.now() + 120000,
          };
        case '/channel-send/execute':
          return { ...composite('NEGOTIATING'), id: QUOTE };
        case '/channel-send/list':
          return state.sends;
      }
      throw new Error(`Unexpected wallet request: ${path}`);
    },
  };
  // As the app opens it: with no store, so a client started again knows only
  // what the engine lists, and the app's own cache is what remembers.
  const client = () =>
    new EmbeddedWalletClient({ walletId: 'wallet', runtime });
  return { state, client };
}

const paidBy = (snapshot: WalletSnapshot) =>
  snapshot.activity.filter(row => row.txid === TXID);

test('a pruned composite send stays one outgoing payment with its private note after a restart', async () => {
  const { state, client } = engine();
  let shown = mergeSnapshot(null, await client().snapshot());
  const [paid] = paidBy(shown);
  expect(paid).toMatchObject({
    id: `channel-send:${COMPOSITE}`,
    kind: 'sent',
    amountSats: AMOUNT,
  });
  expect(canAnnotate(paid)).toBe(true);
  const key = paymentNoteKeys(shown.activity).get(paid.id)!;
  const notes = new Map([[key, { text: NOTE }]]);

  // A week later the engine lists no send, and the wallet starts again from
  // its cached snapshot.
  state.sends = [];
  const read = await client().snapshot();
  expect(paidBy(read).map(row => [row.id, row.kind])).toEqual([
    [`transaction:${TXID}`, 'transfer'],
  ]);
  shown = mergeSnapshot(shown, read);
  expect(
    paidBy(shown).map(row => [
      row.id,
      row.kind,
      row.status,
      row.amountSats,
      row.feeSats,
    ]),
  ).toEqual([[`channel-send:${COMPOSITE}`, 'sent', 'completed', AMOUNT, FEE]]);
  const [kept] = paidBy(shown);
  expect(canAnnotate(kept)).toBe(true);
  expect(paymentNoteKeys(shown.activity).get(kept.id)).toBe(key);
  const found = activitySections(shown.activity, ALL, 'march', notes).filter(
    section => section.kind === 'item',
  );
  expect(found).toEqual([
    expect.objectContaining({ id: kept.id, privateNote: NOTE }),
  ]);
});

test('a pruned composite send read by the client that sent it shows once, settled, and lets the address go', async () => {
  clearHeldRequests();
  const { state, client } = engine();
  const wallet = client();
  state.sends = [];
  const review = await wallet.prepareSend({
    request: ADDRESS,
    amountSats: AMOUNT,
  });
  holdRequest(ADDRESS, { status: 'pending', calling: true, id: review.id });
  holdRequest(ADDRESS, await wallet.send(review));
  state.sends = [composite('LOCKED')];
  let shown = mergeSnapshot(null, await wallet.snapshot());
  expect(paidBy(shown).map(row => [row.id, row.status])).toEqual([
    [`channel-send:${COMPOSITE}`, 'completed'],
  ]);

  // The engine forgets the send while the client that sent it still runs,
  // and so still holds its own record of submitting it.
  state.sends = [];
  shown = mergeSnapshot(shown, await wallet.snapshot());
  const sent = shown.activity.filter(row => row.kind === 'sent');
  expect(sent.map(row => [row.id, row.status])).toEqual([
    [`channel-send:${COMPOSITE}`, 'completed'],
  ]);
  expect(heldRequest(ADDRESS, shown.activity)).toBeNull();
});
