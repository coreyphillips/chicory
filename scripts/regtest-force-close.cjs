/* eslint-env node, es2022 */
/** Disposable wallets only. Run against a dedicated Bitcoin Core and electrs regtest. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createPortableRuntime } = require('@beignet/portable-engine');
const {
  createSqlJsDatabaseFactory,
} = require('@beignet/portable-engine/sqljs');
const { EmbeddedWalletClient } = require('@beignet/wallet-core');
assert(
  process.env.BEIGNET_SOURCE_DIR,
  'Set BEIGNET_SOURCE_DIR to the regtest peer installation',
);
const { BeignetNode } = require(path.join(
  process.env.BEIGNET_SOURCE_DIR,
  'dist/cli/beignet-node.js',
));
const host = '127.0.0.1';
const electrum = {
  host,
  port: Number(process.env.BEIGNET_ELECTRUM_PORT),
  tls: false,
};
const container = process.env.BEIGNET_REGTEST_BITCOIN;
assert(container && electrum.port, 'Set the test container and Electrum port');
const bitcoin = (...args) =>
  execFileSync(
    'docker',
    [
      'exec',
      container,
      'bitcoin-cli',
      '-rpcport=43782',
      '-rpcuser=polaruser',
      '-rpcpassword=polarpass',
      '-rpcwallet=default',
      ...args,
    ],
    { encoding: 'utf8', timeout: 20000 },
  ).trim();
const mine = (count = 1) => bitcoin('-generate', String(count));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(label, read, mining = false) {
  const end = Date.now() + 150000;
  let nextBlock = Date.now() + 3000;
  while (Date.now() < end) {
    const value = await read();
    if (value) {
      console.log('PASS', label);
      return value;
    }
    if (mining && Date.now() >= nextBlock) {
      mine();
      nextBlock = Date.now() + 3000;
    }
    await delay(700);
  }
  throw Error(label + ' timed out');
}
function volumeAt(dir) {
  const file = key => path.join(dir, Buffer.from(key).toString('hex'));
  return {
    read: key => (fs.existsSync(file(key)) ? fs.readFileSync(file(key)) : null),
    write(key, bytes) {
      const dest = file(key);
      fs.writeFileSync(dest + '.tmp', bytes, { mode: 0o600, flush: true });
      fs.renameSync(dest + '.tmp', dest);
    },
    rename: (a, b) => fs.renameSync(file(a), file(b)),
    remove: key => fs.rmSync(file(key), { force: true }),
  };
}
async function open(dir, primaryUri) {
  const volume = volumeAt(dir);
  const databaseFactory = await createSqlJsDatabaseFactory({
    load: volume.read,
    save: volume.write,
  });
  const runtime = await createPortableRuntime({
    volume,
    databaseFactory,
    electrum,
    socketFactory: target => {
      assert.equal(target.host, host);
      return net.connect({ host, port: target.port });
    },
  });
  let client = new EmbeddedWalletClient({ runtime });
  const saved = (await client.listWallets())[0];
  if (saved) assert.equal(saved.network, 'regtest');
  const { id } =
    saved ||
    (await client.createWallet({
      network: 'regtest',
      name: 'Force close regtest',
      primaryUri,
      electrum,
    }));
  if (saved) {
    await runtime.request({
      method: 'POST',
      path: '/api/wallets/' + id + '/start',
    });
    client = new EmbeddedWalletClient({ runtime, walletId: id });
  }
  const rpc = (route, method = 'GET', body) =>
    runtime.request({ path: '/wallets/' + id + '/api' + route, method, body });
  return { client, rpc, runtime, id };
}
const raw = txid => JSON.parse(bitcoin('getrawtransaction', txid, 'true'));
const mempool = () => JSON.parse(bitcoin('getrawmempool'));
const confirmed = txid => raw(txid).confirmations > 0;

async function fundNode(node) {
  bitcoin('sendtoaddress', await node.getNewAddress(), '0.05');
  mine();
  await wait('regtest peer funded', async () => {
    await node.refreshWallet();
    return node.getBalance().onchain >= 5000000;
  });
}
async function fundJit(phone, primary, payer, listenPort) {
  await fundNode(payer);
  await payer.connectPeer(primary.getInfo().nodeId, host, listenPort);
  payer.openChannel(primary.getInfo().nodeId, 1000000, 0, 2, false);
  await wait(
    'payer ready',
    () => payer.listChannels().some(c => c.htlcUsable),
    true,
  );
  const quote = await phone.client.quoteReceive({
    amountSats: 100000,
    description: 'Offline exit',
  });
  const invoice = await phone.client.receive(quote);
  const result = await payer.payInvoiceSafe(invoice.bolt11, 120000, 1000);
  assert.equal(result.status, 'COMPLETED');
}

// A new process and a new SQL database factory for each launch. The only
// input to wallet recovery is the same on-disk volume used by the first run.
async function resume(step, dataDir, expected) {
  const phone = await open(dataDir);
  const { id, destination, commitment, blocks, late, loose } = expected;
  const read = async () => {
    const snapshot = await phone.client.snapshot();
    const rows = snapshot.activity.filter(r => r.drain?.requestId === id);
    assert.equal(rows.length, 1, 'one durable activity row');
    const progress = rows[0].drain;
    assert.equal(progress.address, destination);
    assert.equal(progress.forceClose.delayBlocks, blocks);
    assert(progress.txids.includes(commitment));
    return progress;
  };
  const restored = await read();
  console.log('PASS', step, 'restored', restored.phase);
  if (step === 'unconfirmed') {
    assert.equal(restored.phase, 'closing');
    assert.equal(restored.forceClose.confirmationHeight, 0);
    assert(mempool().includes(commitment));
    assert.equal(
      (await phone.rpc('/drain/send', 'POST', { requestId: id })).phase,
      'closing',
    );
    assert.deepEqual((await read()).txids, restored.txids);
    await assert.rejects(phone.client.cancelDrain(id), /started|committed/i);
    // Simulate the app being killed without a graceful shutdown.
    return;
  }
  if (step === 'locked') {
    const close = await wait(
      'close confirmation tracked after restart',
      async () => {
        const p = await read();
        return p.forceClose.confirmationHeight && p;
      },
    );
    assert.equal(close.phase, 'closing');
    assert.equal(close.forceClose.claimConfirmed, false);
    assert.equal(
      close.forceClose.confirmationHeight,
      Number(bitcoin('getblockcount')),
    );
    assert.equal(
      bitcoin('getreceivedbyaddress', destination, '0'),
      '0.00000000',
    );
    mine(blocks - 2);
    await delay(3500);
    assert.equal((await read()).phase, 'closing');
    assert.equal(
      bitcoin('getreceivedbyaddress', destination, '0'),
      '0.00000000',
    );
    console.log('PASS no premature payment during CSV delay');
  }
  if (step === 'mature') {
    await wait(
      'wallet claimed the reviewed commitment output',
      () => {
        const spends = mempool()
          .map(raw)
          .filter(tx => tx.vin.some(v => v.txid === commitment));
        return spends.length && spends[0].vin.some(v => v.sequence === blocks);
      },
      true,
    );
    mine();
    const payout = await wait(
      'exact payment submitted without primary',
      async () => {
        const p = await read();
        return p.phase === 'pending' && p.forceClose.claimConfirmed && p;
      },
    );
    assert.equal(payout.txids.length, loose ? 4 : 3);
    assert.equal(new Set(payout.txids).size, payout.txids.length);
    const claim = raw(payout.txids.at(-2));
    assert.equal(claim.vin[0].txid, commitment);
    assert.equal(claim.vin[0].sequence, blocks);
    assert.equal(raw(payout.txids[0]).vin[0].txid, claim.txid);
    if (loose) assert.equal(raw(payout.txids[1]).vin[0].txid, loose);
    const payments = payout.txids.slice(0, -2).map(raw);
    assert(
      payments.every(
        tx =>
          tx.vout.length === 1 &&
          tx.vout[0].scriptPubKey.address === destination,
      ),
    );
    assert.equal(
      payments.reduce((n, tx) => n + Math.round(tx.vout[0].value * 1e8), 0),
      payout.amountSats,
    );
    assert.equal(payout.amountSats + payout.feeSats, expected.debit);
    fs.writeFileSync(
      path.join(dataDir, 'expected-payout.json'),
      JSON.stringify(payout.txids),
    );
    console.log('PASS payout amount, address and inputs', payout.amountSats);
    return;
  }
  if (step === 'pending' || step === 'complete') {
    const ids = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'expected-payout.json')),
    );
    assert.deepEqual(restored.txids, ids);
    if (step === 'pending') {
      assert.equal(restored.phase, 'pending');
      mine();
    }
    const done = await wait('confirmed once after restart', async () => {
      const p = await read();
      return p.phase === 'completed' && p;
    });
    assert.deepEqual(done.txids, ids);
    assert(ids.every(confirmed));
    assert.equal(
      Math.round(
        Number(bitcoin('getreceivedbyaddress', destination, '1')) * 1e8,
      ),
      done.amountSats,
    );
    assert(
      (await phone.rpc('/utxos')).some(
        u => u.txid === late && u.valueSats === 11000,
      ),
    );
    const activity = (await phone.client.snapshot()).activity;
    assert.equal(
      activity.filter(
        row => row.drain?.requestId === id || ids.includes(row.txid),
      ).length,
      1,
    );
    console.log('PASS no duplicate payout or activity, later deposit intact');
  }
  await phone.runtime.close();
}

async function main(scenario) {
  assert(['phone', 'jit', 'cooperative'].includes(scenario));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chicory-force-'));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, host, resolve));
  const listenPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const options = {
    network: 'regtest',
    allowMultipleInstances: true,
    electrumHost: host,
    electrumPort: electrum.port,
    electrumTls: false,
    autoBootstrap: false,
    autoGossipSync: false,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const primary = await BeignetNode.create({
    ...options,
    dataDir: path.join(dir, 'primary'),
    listenPort,
    forwardingEnabled: true,
    jitReceive: { enabled: true, flatFeeSat: 0, feePpm: 0 },
    waiveClientReserve: true,
    dfRelay: true,
  });
  let phone;
  let payer;
  let primaryStopped = false;
  try {
    const primaryUri = primary.getInfo().nodeId + '@' + host + ':' + listenPort;
    const dataDir = path.join(dir, 'phone');
    fs.mkdirSync(dataDir);
    phone = await open(dataDir, primaryUri);
    await wait(
      'phone connected to disposable primary',
      async () => (await phone.client.snapshot()).primary.connected,
    );
    const deposit = async amount => {
      const address = (await phone.rpc('/address/new', 'POST', {})).address;
      const txid = bitcoin('sendtoaddress', address, amount);
      mine();
      return txid;
    };
    if (scenario === 'jit') {
      await fundNode(primary);
      // Both test peers use the same Electrum module. Keep the payer alive
      // until the primary has observed confirmation of its funding.
      payer = await BeignetNode.create({
        ...options,
        dataDir: path.join(dir, 'payer'),
      });
      await fundJit(phone, primary, payer, listenPort);
    } else await deposit('0.00100000');
    const channel = await wait(
      'confirmed home channel',
      async () => {
        await phone.client.refreshWallet();
        return (await phone.rpc('/channels')).find(
          c => c.state === 'NORMAL' && c.htlcUsable && c.fundingConfirmed,
        );
      },
      true,
    );

    assert.equal(channel.isOpener, scenario !== 'jit');
    const destination = bitcoin('getnewaddress', '', 'bech32m');
    const forceCloseChannelId = channel.channelId;
    const input = { address: destination, forceCloseChannelId };
    assert.equal(
      (await phone.client.snapshot()).forceCloseChannelId,
      undefined,
    );
    await assert.rejects(phone.client.prepareDrain(input), /offline/i);
    const normal = await phone.client.prepareDrain({ address: destination });
    assert.equal(normal.drain.forceClose, undefined);
    console.log('PASS online force refusal and cooperative review');
    if (scenario === 'cooperative') {
      await phone.client.send(normal);
      const done = await wait(
        'cooperative close confirmed',
        async () => {
          const p = await phone.client.getDrain(normal.id);
          return p.phase === 'completed' && p;
        },
        true,
      );
      assert.equal(done.txids.length, 1);
      assert.equal(
        Math.round(Number(bitcoin('getreceivedbyaddress', destination)) * 1e8),
        done.amountSats,
      );
      return;
    }
    const loose = scenario === 'phone' ? await deposit('0.00020000') : null;
    if (loose)
      await wait('reviewed loose coin available', async () => {
        await phone.client.refreshWallet();
        return (await phone.rpc('/utxos')).some(
          u => u.txid === loose && u.height > 0,
        );
      });
    await primary.gracefulShutdown(5000);
    primaryStopped = true;
    if (payer) {
      await payer.gracefulShutdown(5000);
      payer = undefined;
    }
    if (scenario === 'phone') {
      await phone.runtime.close();
      phone = await open(dataDir);
      console.log('PASS reopened with primary already down');
    }
    await wait(
      'offline choice on the actual channel',
      async () =>
        (await phone.client.snapshot()).forceCloseChannelId ===
        channel.channelId,
    );
    await assert.rejects(
      phone.client.prepareDrain({ address: destination }),
      /primary/i,
    );
    await assert.rejects(
      phone.rpc('/drain/send', 'POST', { requestId: normal.id }),
      /primary/i,
    );
    await assert.rejects(
      phone.client.prepareDrain({
        ...input,
        forceCloseChannelId: 'ab'.repeat(32),
      }),
    );
    const cancelled = await phone.client.prepareDrain(input);
    assert.equal(
      (await phone.client.cancelDrain(cancelled.id)).phase,
      'cancelled',
    );
    assert.equal(
      bitcoin(
        'gettxout',
        channel.fundingTxid,
        String(channel.fundingOutputIndex),
      ).length > 0,
      true,
    );
    const review = await phone.client.prepareDrain(input);
    assert.equal(review.drain.forceClose.channelId, channel.channelId);
    assert(review.drain.forceClose.delayBlocks > 1);
    await assert.rejects(
      phone.rpc('/drain/send', 'POST', { requestId: review.id }),
      /confirm/i,
    );
    assert.equal((await phone.client.getDrain(review.id)).phase, 'review');
    console.log(
      'PASS no implicit escalation, wrong channel or unconfirmed mode, cancellation before hold',
    );
    const late = await deposit('0.00011000');
    await assert.rejects(
      phone.client.send({
        ...review,
        drain: { ...review.drain, forceClose: undefined },
      }),
      /changed/i,
    );
    const sent = await phone.client.send(review);
    assert.equal(sent.drain.phase, 'closing', JSON.stringify(sent));
    const commitment = sent.drain.txids.at(-1);
    await wait('commitment broadcast', () => mempool().includes(commitment));
    assert.equal(raw(commitment).vin[0].txid, channel.fundingTxid);
    const expected = {
      id: review.id,
      destination,
      commitment,
      blocks: review.drain.forceClose.delayBlocks,
      debit: review.drain.debitSats,
      late,
      loose,
    };
    await phone.runtime.close();
    phone = null;
    const launch = step =>
      execFileSync(
        process.execPath,
        [__filename, 'resume', step, dataDir, JSON.stringify(expected)],
        { stdio: 'inherit', timeout: 210000 },
      );
    launch('unconfirmed');
    mine();
    launch('locked');
    mine(3);
    launch('mature');
    launch('pending');
    launch('complete');
  } finally {
    if (phone) await phone.runtime.close();
    if (!primaryStopped) await primary.gracefulShutdown(5000);
    if (payer) await payer.gracefulShutdown(5000);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
assert.equal(JSON.parse(bitcoin('getblockchaininfo')).chain, 'regtest');
const task =
  process.argv[2] === 'resume'
    ? resume(process.argv[3], process.argv[4], JSON.parse(process.argv[5]))
    : main(process.argv[2] || 'phone');
task.then(
  () => process.exit(0),
  err => {
    console.error(err);
    process.exit(1);
  },
);
