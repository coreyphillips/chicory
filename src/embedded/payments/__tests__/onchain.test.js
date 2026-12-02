const { Buffer } = require('buffer');
const bitcoin = require('bitcoinjs-lib');
const { randomFillSync } = require('crypto');
const { createOnchainPayments } = require('../onchain');

const network = bitcoin.networks.regtest;
const addressFor = n =>
  bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, n), network }).address;
const address = addressFor(1);
const change = addressFor(2);
const point = (byte, valueSats, height) => ({
  txid: Buffer.alloc(32, byte).toString('hex'),
  vout: byte,
  valueSats,
  height,
});
const OK = value => ({ isErr: () => false, value });
const freezeKey = c => c.txid + ':' + c.vout;

function harness(coins = [point(3, 8000, 0), point(4, 6000, 12)]) {
  const frozen = new Map();
  const transactions = {};
  let records = null;
  let queue = Promise.resolve();
  const lock = fn => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };
  const env = {
    coins,
    height: 0,
    channels: [],
    fees: 142,
    cap: Infinity,
    charged: 0,
    replies: [],
    broadcasts: [],
  };
  const wallet = {
    transactions,
    isChangeAddress: v => v === change,
    resetSendTransaction: async () => {},
    listFrozenUtxos: () => [...frozen.values()],
    freezeUtxoIfUnfrozen: async c => {
      if (frozen.has(freezeKey(c))) return OK({ created: false });
      frozen.set(freezeKey(c), {
        tx_hash: c.txid,
        tx_pos: c.vout,
        freezeTag: c.tag,
      });
      env.onFreeze?.();
      return OK({ created: true });
    },
    unfreezeUtxoIfTagged: async c => {
      if (frozen.get(freezeKey(c))?.freezeTag === c.tag)
        frozen.delete(freezeKey(c));
      return OK(true);
    },
  };
  const locked = {
    createSignedTransaction: async args => {
      const tx = new bitcoin.Transaction();
      const inputs = env.coins.filter(c => !frozen.has(freezeKey(c)));
      inputs.forEach(c =>
        tx.addInput(Buffer.from(c.txid, 'hex').reverse(), c.vout),
      );
      const gross = inputs.reduce((a, c) => a + c.valueSats, 0);
      const amount = args.max ? gross - env.fees : args.amount;
      tx.addOutput(
        bitcoin.address.toOutputScript(args.address, network),
        amount,
      );
      if (!args.max && gross - env.fees - amount >= 546)
        tx.addOutput(
          bitcoin.address.toOutputScript(env.changeAddress || change, network),
          gross - env.fees - amount,
        );
      return OK({ txHex: tx.toHex(), txid: tx.getId() });
    },
  };
  const node = {
    getWallet: () => wallet,
    decodeInvoice: bolt11 => ({ paymentHash: bolt11 }),
    getPayment: () => env.lightning || null,
    paymentOutcome: () => env.lightningOutcome || 'gone',
    getStorage: () => ({
      loadWalletData: () => records,
      saveWalletData: (_, raw) => {
        records = raw;
      },
    }),
    getFeeEstimates: async () => ({ normal: 1 }),
    getBitcoinNetwork: () => network,
    getBalance: () => ({
      onchain: env.coins.reduce((n, c) => n + c.valueSats, 0),
    }),
    listChannels: () => env.channels,
    listUtxos: () =>
      env.coins.map(c => ({ ...c, frozen: frozen.has(freezeKey(c)) })),
    _runWalletSend: fn => lock(() => fn(locked)),
    _runOnchainSend: lock,
    onchainSweeps: () => ({
      deps: {
        admitAndSave: (sats, persist) => {
          if (sats > env.cap) throw new Error('Daily spending limit exceeded');
          persist();
          env.charged += sats;
        },
      },
    }),
    _broadcastRawTx: async hex => {
      expect(
        JSON.parse(records).some(r => r.phase === 'submitted' && r.hex === hex),
      ).toBe(true);
      env.broadcasts.push(hex);
      if (env.replies.shift() === 'lost') throw new Error('Response lost');
      return { txid: bitcoin.Transaction.fromHex(hex).getId() };
    },
  };
  const api = () =>
    createOnchainPayments({ node, bitcoin, channelFloorSats: 25_000 });
  return { env, wallet, node, api, frozen, transactions };
}

const originalCrypto = Object.getOwnPropertyDescriptor(global, 'crypto');
beforeAll(() => {
  Object.defineProperty(global, 'crypto', {
    configurable: true,
    value: { getRandomValues: randomFillSync },
  });
});
afterAll(() => {
  if (originalCrypto) Object.defineProperty(global, 'crypto', originalCrypto);
  else delete global.crypto;
});
afterEach(() => jest.restoreAllMocks());

test('the selected inputs, dust change, fee and eligibility remain bound to the reviewed payment', async () => {
  const { api, env, frozen } = harness();
  const payments = api();
  const q = await payments.quote({ address, amountSats: 13_700 });
  expect(q).toMatchObject({
    amountSats: 13_700,
    feeSats: 300,
    totalSats: 14_000,
    spendsUnconfirmed: true,
    confirmations: 1,
  });
  expect(env.charged).toBe(0);
  expect(frozen.size).toBe(0);
  const [a, b] = await Promise.all([payments.execute(q), payments.execute(q)]);
  expect(a).toEqual(b);
  expect(a.status).toBe('pending');
  expect(env.broadcasts).toHaveLength(1);
  expect(env.charged).toBe(14_000);
  expect(api().list()[0]).toEqual(a);
  expect(a).not.toHaveProperty('hex');
});

test('Max spends unconfirmed coins and rechecks added or replaced inputs', async () => {
  const { env, api } = harness([point(3, 10_000, 0)]);
  const p = api();
  const q = await p.quote({ address, max: true });
  expect(q).toMatchObject({ amountSats: 9858, spendsUnconfirmed: true });
  env.coins.push(point(4, 1000, 0));
  await expect(p.execute(q)).rejects.toThrow(/Max changed/);
  env.coins = [point(5, 10_000, 0)];
  await expect(p.execute(q)).rejects.toThrow(/reviewed coin/i);
  const next = await p.quote({ address, max: true });
  await expect(p.execute(next)).resolves.toMatchObject({ status: 'pending' });
});

test('a competing approved quote cannot submit the same inputs or repeat a fallback invoice', async () => {
  const { api, env } = harness();
  const p = api();
  const paymentHash = 'ac'.repeat(32);
  const [a, b] = await Promise.all([
    p.quote({ address, amountSats: 2000, paymentHash }),
    p.quote({ address, amountSats: 3000, paymentHash }),
  ]);
  const results = await Promise.allSettled([p.execute(a), p.execute(b)]);
  expect(results.map(result => result.status)).toEqual([
    'fulfilled',
    'rejected',
  ]);
  expect(env.broadcasts).toHaveLength(1);
  await expect(
    api().quote({ address, amountSats: 2000, paymentHash }),
  ).rejects.toThrow(/already has/);
});

test('exact floor and a channel opening during approval both stop the payment', async () => {
  const { env, api } = harness([point(3, 25_000, 0)]);
  const p = api();
  await expect(p.quote({ address, amountSats: 5000 })).rejects.toThrow(
    /below 25,000/,
  );
  env.coins[0].valueSats = 24_999;
  const q = await p.quote({ address, amountSats: 5000 });
  env.onFreeze = () => {
    env.channels.push({ state: 'FUNDING_CREATED' });
  };
  await expect(p.execute(q)).resolves.toMatchObject({ status: 'failed' });
  expect(env.charged).toBe(0);
  expect(env.broadcasts).toHaveLength(0);
  expect(env.channels.length).toBeGreaterThan(0);
});

test('a spending limit failure cancels only this operation reservations and never broadcasts', async () => {
  const { env, api, frozen } = harness();
  const p = api();
  env.cap = 2_000;
  const quote = await p.quote({ address, amountSats: 2000 });
  await expect(p.execute(quote)).resolves.toMatchObject({
    status: 'failed',
    message: 'Daily spending limit exceeded',
  });
  expect(frozen.size).toBe(0);
  expect(env.broadcasts).toHaveLength(0);
  expect(env.charged).toBe(0);
});

test('ambiguous submissions retry identical saved bytes on restart and confirm with wallet history', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, transactions } = harness();
  const p = api();
  const q = await p.quote({ address, amountSats: 2000 });
  env.replies.push('lost');
  const result = await p.execute(q);
  expect(result.status).toBe('uncertain');
  const reopened = api();
  await reopened.reconcile();
  expect(env.broadcasts.length).toBe(1);
  clock.mockReturnValue(Date.now() + 61_000);
  await reopened.reconcile();
  expect(env.broadcasts[0]).toBe(env.broadcasts[1]);
  expect(env.charged).toBe(q.totalSats);
  transactions[result.txid] = { exists: true, height: 3 };
  expect((await reopened.reconcile())[0].status).toBe('completed');
});

test('a confirmed competing spend resolves an ambiguous broadcast as failed', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, transactions, frozen } = harness();
  const p = api();
  const q = await p.quote({ address, amountSats: 5000 });
  env.replies.push('lost');
  const sent = await p.execute(q);
  clock.mockReturnValue(Date.now() + 61_000);
  transactions.other = {
    txid: '07'.repeat(32),
    height: 10,
    vin: [env.coins[0]],
  };
  expect((await api().reconcile())[0]).toMatchObject({
    status: 'failed',
    txid: sent.txid,
    message: expect.stringMatching(/confirmed/),
  });
  expect(env.broadcasts).toHaveLength(1);
  expect(frozen.size).toBe(0);
});

test('unexpected change destination and expiry abort before any broadcast', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api } = harness();
  env.changeAddress = addressFor(8);
  const p = api();
  await expect(p.quote({ address, amountSats: 2000 })).rejects.toThrow(
    /unexpected output/,
  );
  delete env.changeAddress;
  const q = await p.quote({ address, max: true });
  clock.mockReturnValue(q.expiresAt);
  await expect(p.execute(q)).rejects.toThrow(/expired/);
  expect(env.broadcasts).toHaveLength(0);
});

test('fallback detects live HTLCs, durable prior payments and an invoice paid while coins are reserved', async () => {
  const { env, api, frozen } = harness();
  const p = api();
  const request = { address, amountSats: 2000, paymentHash: 'cd'.repeat(32) };
  env.lightningOutcome = 'live';
  await expect(p.quote(request)).rejects.toThrow(/Lightning payment/);
  env.lightningOutcome = 'gone';
  env.lightning = { direction: 'OUTGOING', status: 'PENDING' };
  await expect(p.quote(request)).rejects.toThrow(/Lightning payment/);
  env.lightning = { direction: 'OUTGOING', status: 'FAILED' };
  const quote = await p.quote(request);
  env.onFreeze = () => {
    env.lightningOutcome = 'settled';
  };
  await expect(p.execute(quote)).resolves.toMatchObject({
    status: 'failed',
    message: expect.stringMatching(/Lightning payment/),
  });
  expect(frozen.size).toBe(0);
  expect(env.broadcasts).toHaveLength(0);
});

test.each(['reserving', 'submitted'])(
  'restart across %s resumes only a charged submission',
  async phase => {
    const old = harness();
    const p = old.api();
    const quote = await p.quote({ address, amountSats: 2000 });
    const logs = [];
    const store = old.node.getStorage();
    const write = store.saveWalletData;
    old.node.getStorage = () => ({
      ...store,
      saveWalletData(key, raw) {
        logs.push(raw);
        write(key, raw);
      },
    });
    await p.execute(quote);
    const boot = harness();
    const snapshot = logs.find(log => JSON.parse(log)[0].phase === phase);
    boot.node.getStorage().saveWalletData('', snapshot);
    for (const [k, v] of old.frozen) boot.frozen.set(k, v);
    const [recovered] = await boot.api().reconcile();
    if (phase === 'reserving') {
      expect(recovered.status).toBe('failed');
      expect(boot.frozen.size).toBe(0);
      expect(boot.env.broadcasts).toHaveLength(0);
    } else {
      expect(recovered.status).toBe('pending');
      expect(boot.env.broadcasts).toEqual(old.env.broadcasts);
    }
    expect(boot.env.charged).toBe(0);
  },
);

test('Lightning in flight blocks an address review confirmed concurrently, then releases its claim on failure', async () => {
  const { api, env } = harness();
  const p = api();
  const hash = '6e'.repeat(32);
  const q = await p.quote({ address, amountSats: 1800, paymentHash: hash });
  let rejectSend;
  const lightning = p.payInvoice(
    hash,
    () =>
      new Promise((_, reject) => {
        rejectSend = reject;
      }),
  );
  await expect(p.execute(q)).rejects.toThrow(/Lightning payment/);
  expect(env.broadcasts).toHaveLength(0);
  rejectSend(new Error('No route'));
  await expect(lightning).rejects.toThrow(/No route/);
  await expect(p.execute(q)).resolves.toMatchObject({ status: 'pending' });
});

test('a Bitcoin reservation stops a racing Lightning dispatch before either sender can pay twice', async () => {
  const { api, env } = harness();
  const p = api();
  const hash = '15'.repeat(32);
  const q = await p.quote({ address, amountSats: 1800, paymentHash: hash });
  const dispatch = jest.fn();
  let lightning;
  env.onFreeze = () => {
    lightning ??= p.payInvoice(hash, dispatch);
  };
  await p.execute(q);
  await expect(lightning).rejects.toThrow(/already has a Bitcoin payment/);
  await expect(api().payInvoice(hash, dispatch)).rejects.toThrow(
    /already has a Bitcoin payment/,
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(env.broadcasts).toHaveLength(1);
});

test('a merchant deadline shorter than the local quote lifetime still applies at approval', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const expiry = Date.now() + 2000;
  const { api, env } = harness();
  const p = api();
  const q = await p.quote({ address, amountSats: 8000, expiresAt: expiry });
  expect(q.expiresAt).toBe(expiry);
  clock.mockReturnValue(expiry);
  await expect(p.execute(q)).rejects.toThrow(/expired/);
  expect(env.broadcasts).toHaveLength(0);
});

test('a confirmed replacement of an unconfirmed parent fails a mixed-input child even after the original disappears', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, transactions, frozen } = harness();
  const p = api();
  const parent = env.coins[0].txid;
  const previous = { txid: 'aa'.repeat(32), vout: 2 };
  transactions[parent] = { txid: parent, height: 0, vin: [previous] };
  const q = await p.quote({ address, max: true });
  delete transactions[parent];
  env.replies.push('lost', 'lost');
  const send = await p.execute(q);
  expect(send.status).toBe('uncertain');
  transactions.replacement = {
    txid: 'de'.repeat(32),
    height: 0,
    vin: [previous],
  };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('uncertain');
  expect(frozen.size).toBe(2);
  transactions.replacement.height = 47;
  // A stale mempool observation of the child does not supersede a confirmed competing transaction.
  transactions[send.txid] = { txid: send.txid, height: 0, exists: true };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0]).toMatchObject({
    status: 'failed',
    message: expect.stringMatching(/replaced a deposit/),
  });
  expect(frozen.size).toBe(0);
  expect(env.broadcasts).toHaveLength(2);
});

test('confirmation of the original parent, unrelated replacement or missing ancestry never proves a child failed', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, transactions } = harness();
  const parent = env.coins[0].txid;
  const previous = { txid: 'aa'.repeat(32), vout: 2 };
  transactions[parent] = { txid: parent, height: 0, vin: [previous] };
  const p = api();
  const q = await p.quote({ address, max: true });
  env.replies.push('lost', 'lost', 'lost');
  await p.execute(q);
  transactions[parent].height = 17;
  transactions.other = {
    txid: 'dd'.repeat(32),
    height: 17,
    vin: [{ ...previous, vout: 3 }],
  };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('uncertain');
  delete transactions[parent];
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('uncertain');
});

test('a confirmed replacement that pays this wallet nothing still fails a mixed-input child', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, wallet, transactions, frozen } = harness();
  const parent = env.coins[0].txid;
  const previous = { txid: 'aa'.repeat(32), vout: 2 };
  transactions[parent] = { txid: parent, height: 0, vin: [previous] };
  const p = api();
  const q = await p.quote({ address, max: true });
  env.replies.push('lost', 'lost');
  await p.execute(q);
  delete transactions[parent];
  // What the server knows and the wallet's history does not: the sender's coin and its script's history.
  const script = bitcoin.address
    .toOutputScript(addressFor(9), network)
    .toString('hex');
  const reused = 'dd'.repeat(32);
  const replacement = 'de'.repeat(32);
  const chain = {
    [previous.txid]: { vout: [{}, {}, { scriptPubKey: { hex: script } }] },
    [reused]: { vin: [{ ...previous, vout: 3 }] },
    [replacement]: { vin: [previous] },
  };
  const history = [
    { txid: previous.txid, height: 40 },
    { txid: reused, height: 45 },
    { txid: parent, height: 0 },
  ];
  wallet.electrum = {
    getTransactions: async ({ txHashes }) =>
      OK({
        data: txHashes.map(data => ({ data, result: chain[data.tx_hash] })),
      }),
    getScriptPubKeyHistory: async hex => (hex === script ? history : []),
  };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('uncertain');
  expect(frozen.size).toBe(2);
  history.splice(2, 1, { txid: replacement, height: 47 });
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0]).toMatchObject({
    status: 'failed',
    message: expect.stringMatching(/replaced a deposit/),
  });
  expect(frozen.size).toBe(0);
  expect(env.broadcasts).toHaveLength(2);
});

test('a replacement behind a long sender history is reached on a later retry, across restarts', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, wallet, transactions, frozen } = harness();
  const parent = env.coins[0].txid;
  const previous = { txid: 'aa'.repeat(32), vout: 2 };
  transactions[parent] = { txid: parent, height: 0, vin: [previous] };
  const p = api();
  const q = await p.quote({ address, max: true });
  env.replies.push('lost', 'lost');
  await p.execute(q);
  delete transactions[parent];
  const script = bitcoin.address
    .toOutputScript(addressFor(9), network)
    .toString('hex');
  const replacement = 'de'.repeat(32);
  const chain = {
    [previous.txid]: { vout: [{}, {}, { scriptPubKey: { hex: script } }] },
    [replacement]: { vin: [previous] },
  };
  const history = [
    { txid: previous.txid, height: 40 },
    { txid: replacement, height: 47 },
  ];
  for (let n = 0; n < 10; n++) {
    const txid = Buffer.alloc(32, 0x50 + n).toString('hex');
    chain[txid] = { vin: [{ ...previous, vout: 3 }] };
    history.push({ txid, height: 48 + n });
  }
  const asked = [];
  wallet.electrum = {
    getTransactions: async ({ txHashes }) => {
      asked.push(txHashes.length);
      return OK({
        data: txHashes.map(data => ({ data, result: chain[data.tx_hash] })),
      });
    },
    getScriptPubKeyHistory: async hex => (hex === script ? history : []),
  };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('uncertain');
  expect(frozen.size).toBe(2);
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0]).toMatchObject({
    status: 'failed',
    message: expect.stringMatching(/replaced a deposit/),
  });
  expect(frozen.size).toBe(0);
  // Each retry reads the sender's coin, then at most two pages of its history.
  expect(asked).toEqual([1, 10, 1, 11]);
});

test('a payment that spent change from an invalidated payment releases its confirmed input', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const deposit = point(3, 8000, 0);
  const { env, api, transactions, frozen } = harness([deposit]);
  const previous = { txid: 'aa'.repeat(32), vout: 2 };
  transactions[deposit.txid] = {
    txid: deposit.txid,
    height: 0,
    vin: [previous],
  };
  const p = api();
  const first = await p.execute(await p.quote({ address, amountSats: 2000 }));
  env.coins.push(
    { txid: first.txid, vout: 1, valueSats: 5858, height: 0 },
    point(4, 6000, 12),
  );
  const second = await p.execute(await p.quote({ address, max: true }));
  expect([first.status, second.status]).toEqual(['pending', 'pending']);
  expect(frozen.size).toBe(3);
  transactions.replacement = {
    txid: 'de'.repeat(32),
    height: 47,
    vin: [previous],
  };
  clock.mockReturnValue(Date.now() + 60_000);
  const settled = await api().reconcile();
  expect(settled.map(row => row.status)).toEqual(['failed', 'failed']);
  expect(settled.find(row => row.id === second.id).message).toMatch(
    /spent change/,
  );
  expect(frozen.size).toBe(0);
  expect(env.broadcasts).toHaveLength(2);
});

test('a reorg that confirms a payment failed by a conflict completes it and keeps its invoice paid', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const { env, api, transactions } = harness();
  const p = api();
  const paymentHash = 'ab'.repeat(32);
  const sent = await p.execute(
    await p.quote({ address, amountSats: 10_000, paymentHash }),
  );
  transactions.other = {
    txid: '07'.repeat(32),
    height: 10,
    vin: [env.coins[0]],
  };
  clock.mockReturnValue(Date.now() + 60_000);
  expect((await api().reconcile())[0].status).toBe('failed');
  delete transactions.other;
  transactions[sent.txid] = { txid: sent.txid, height: 10, exists: true };
  expect((await api().reconcile())[0]).toMatchObject({
    id: sent.id,
    status: 'completed',
    txid: sent.txid,
  });
  const dispatch = jest.fn();
  await expect(api().payInvoice(paymentHash, dispatch)).rejects.toThrow(
    /already has a Bitcoin payment/,
  );
  expect(dispatch).not.toHaveBeenCalled();
});

test('an attempt refused before broadcast stays failed when an equal transaction confirms', async () => {
  const { env, api, transactions } = harness();
  const p = api();
  env.cap = 2000;
  const refused = await p.execute(await p.quote({ address, amountSats: 2000 }));
  env.cap = Infinity;
  const sent = await p.execute(await p.quote({ address, amountSats: 2000 }));
  expect(sent.txid).toBe(api().list()[1].txid);
  transactions[sent.txid] = { txid: sent.txid, height: 5, exists: true };
  const rows = await api().reconcile();
  expect(rows.find(row => row.id === refused.id).status).toBe('failed');
  expect(rows.find(row => row.id === sent.id).status).toBe('completed');
});
