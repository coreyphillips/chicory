import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
} from '@beignet/wallet-core';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { mergeSnapshot } from '../src/services/activityMerge';

/**
 * A composite send's record can stay LOCKED after the engine reports its
 * transaction dropped. Activity shows the send under that record in place of
 * the transaction, so the record's stage alone would keep it a completed
 * payment (issue 201).
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const COMPOSITE = 'cc'.repeat(32);
const TXID = 'ef'.repeat(32);
const AMOUNT = 450000;

const channel = (channelId: string, fundingTxid: string) => ({
  channelId,
  peerPubkey: PRIMARY,
  htlcUsable: true,
  state: 'NORMAL',
  localBalanceSats: 200000,
  remoteBalanceSats: 50000,
  fundingTxid,
});

const locked = {
  id: COMPOSITE,
  compositeId: COMPOSITE,
  kind: 'composite',
  stage: 'LOCKED',
  address: ADDRESS,
  amountSats: AMOUNT,
  feeSats: 900,
  startedAt: Date.now(),
  txid: TXID,
};

const unconfirmed = {
  txid: TXID,
  type: 'sent',
  valueSats: -(AMOUNT + 900),
  feeSats: 900,
  confirmed: false,
  timestamp: Math.floor(Date.now() / 1000),
};

/** The engine's runtime, listing `sends` and `transactions`. */
function engine() {
  const state: { sends: unknown[]; transactions: unknown[] } = {
    sends: [locked],
    transactions: [unconfirmed],
  };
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
        case '/info':
          return { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 };
        case '/balance':
          return { onchain: 0, lightning: 400000, splicingSats: 0 };
        case '/liquidity':
          return { sendableSats: 390000 };
        case '/channels':
          // The send's transaction also funds both channels.
          return [channel('channel-1', TXID), channel('channel-2', TXID)];
        case '/utxos':
        case '/payments':
        case '/invoices':
          return [];
        case '/transactions':
          return state.transactions;
        case '/peers':
          return [{ pubkey: PRIMARY, state: 'connected' }];
        case '/receive/requests':
          return { requests: [] };
        case '/channel-send/list':
          return state.sends;
      }
      throw new Error(`Unexpected wallet request: ${path}`);
    },
  };
  // Built as the app builds it, with no store: what a client knew is gone
  // with it, and the app's cached snapshot is all that is left.
  const client = () =>
    new EmbeddedWalletClient({ walletId: 'wallet', runtime });
  return { state, client };
}

/** The rows Activity shows for the send's transaction. */
const shown = (snapshot: WalletSnapshot) =>
  snapshot.activity
    .filter(row => row.txid === TXID)
    .map(row => [row.id, row.status, row.dropped === true]);

test.each([
  ['the client that saw it complete', false],
  ['a client started again', true],
])(
  'a locked composite whose transaction is dropped shows as one failed payment, read by %s',
  async (_, fresh) => {
    const { state, client } = engine();
    const first = client();
    let known = mergeSnapshot(null, await first.snapshot());
    expect(shown(known)).toEqual([
      [`channel-send:${COMPOSITE}`, 'completed', false],
    ]);
    state.transactions = [{ ...unconfirmed, dropped: true }];
    const reader = fresh ? client() : first;
    known = mergeSnapshot(known, await reader.snapshot());
    expect(shown(known)).toEqual([
      [`channel-send:${COMPOSITE}`, 'failed', true],
    ]);
    // The engine stops listing the record before the transaction: still one
    // failed payment, and the completed one does not come back.
    state.sends = [];
    known = mergeSnapshot(known, await reader.snapshot());
    expect(shown(known)).toEqual([[`transaction:${TXID}`, 'failed', true]]);
    state.transactions = [];
    known = mergeSnapshot(known, await reader.snapshot());
    expect(shown(known)).toEqual([]);
  },
);
