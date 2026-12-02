'use strict';

const { Buffer } = require('buffer');

const JOURNAL = 'chicory:onchain-payments:v1';
const QUOTE_TTL_MS = 60_000;
const RETRY_MS = 60_000;
// A busy sender address has a long history, so each retry reads two pages of it.
const SPENDER_CANDIDATES = 10;
const TERMINAL_CHANNELS = new Set(['CLOSED', 'FORCE_CLOSED']);
const pointKey = coin => `${coin.txid}:${coin.vout}`;
const validSats = sats => Number.isSafeInteger(sats) && sats > 0;
const cleanHash = hash =>
  typeof hash === 'string' && /^[0-9a-f]{64}$/i.test(hash);
const tagFor = id => `chicory-payment:${id}`;

function fail(message, code = 'ONCHAIN_PAYMENT_UNAVAILABLE') {
  throw Object.assign(new Error(message), { code });
}

function unwrap(result) {
  if (result.isErr())
    throw new Error(result.error.message || String(result.error));
  return result.value;
}

function createOnchainPayments({ node, bitcoin, channelFloorSats }) {
  if (!validSats(channelFloorSats))
    throw new Error('Invalid channel deposit minimum.');
  const quotes = new Map();
  const lightningInFlight = new Set();
  const wallet = () => node.getWallet();
  const storage = () => node.getStorage();
  const network = () => node.getBitcoinNetwork();
  const scriptFor = address =>
    bitcoin.address.toOutputScript(address, network());

  function rows() {
    const raw = storage().loadWalletData(JOURNAL);
    if (raw === null) return [];
    const records = JSON.parse(raw);
    if (
      !Array.isArray(records) ||
      records.some(
        r =>
          !r ||
          !cleanHash(r.txid) ||
          !Array.isArray(r.inputs) ||
          !['reserving', 'submitted', 'failed'].includes(r.phase),
      )
    )
      fail('Cannot read the saved Bitcoin payments.');
    return records;
  }

  function save(record) {
    const records = rows().filter(r => r.id !== record.id);
    records.push(record);
    storage().saveWalletData(JOURNAL, JSON.stringify(records));
  }

  function eligible() {
    const total = node.getBalance().onchain;
    if (
      !validSats(total) ||
      total >= channelFloorSats ||
      node.listChannels().some(c => !TERMINAL_CHANNELS.has(c.state))
    ) {
      fail(
        'Paying from on-chain coins requires a balance below ' +
          channelFloorSats.toLocaleString('en-US') +
          ' sats and no open channel.',
      );
    }
  }

  function bindInputs(tx, coins) {
    const byPoint = new Map(coins.map(coin => [pointKey(coin), coin]));
    return tx.ins.map(input => {
      const txid = Buffer.from(input.hash).reverse().toString('hex');
      const key = pointKey({ txid, vout: input.index });
      const coin = byPoint.get(key);
      if (!coin || !validSats(coin.valueSats))
        fail('A selected coin is no longer available.');
      byPoint.delete(key);
      return {
        txid,
        vout: input.index,
        valueSats: coin.valueSats,
        confirmed: coin.height > 0,
      };
    });
  }

  // A replacement can invalidate the parent itself. Keep its spent outpoints while
  // the wallet can still see them, even if the original parent later leaves history.
  function rememberUnconfirmedParents(row) {
    const parents = new Map(
      (row.parents || []).map(parent => [parent.txid, parent]),
    );
    const w = wallet();
    for (const coin of row.inputs) {
      if (coin.confirmed || parents.has(coin.txid)) continue;
      const parent =
        w.transactions[coin.txid] || w.unconfirmedTransactions?.[coin.txid];
      if (!Array.isArray(parent?.vin)) continue;
      const inputs = parent.vin
        .filter(
          input =>
            cleanHash(input.txid) &&
            Number.isInteger(input.vout) &&
            input.vout >= 0,
        )
        .map(input => ({ txid: input.txid.toLowerCase(), vout: input.vout }));
      if (inputs.length) parents.set(coin.txid, { txid: coin.txid, inputs });
    }
    if (parents.size) row.parents = [...parents.values()];
  }

  function checkCoins(row, allowOwnFreeze = false) {
    eligible();
    const live = node.listUtxos();
    const heldByUs = new Set(
      wallet()
        .listFrozenUtxos()
        .filter(c => c.freezeTag === tagFor(row.id))
        .map(c => pointKey({ txid: c.tx_hash, vout: c.tx_pos })),
    );
    const heldElsewhere = new Set(
      rows()
        .filter(r => r.id !== row.id && r.phase !== 'failed')
        .flatMap(r => r.inputs.map(pointKey)),
    );
    const spendable = live.filter(
      c =>
        !heldElsewhere.has(pointKey(c)) &&
        (!c.frozen || (allowOwnFreeze && heldByUs.has(pointKey(c)))),
    );
    const byPoint = new Map(spendable.map(c => [pointKey(c), c]));
    if (row.max && byPoint.size !== row.inputs.length)
      fail('The coins available for Max changed. Review the payment again.');
    for (const point of row.inputs) {
      const coin = byPoint.get(pointKey(point));
      if (
        !coin ||
        (allowOwnFreeze && (!coin.frozen || !heldByUs.has(pointKey(point)))) ||
        coin.valueSats !== point.valueSats ||
        (point.confirmed && !(coin.height > 0))
      )
        fail(
          'A reviewed coin has changed or is reserved. Review the payment again.',
        );
    }
  }

  function inspect(tx, row) {
    const destination = scriptFor(row.address);
    const pays = tx.outs.filter(output => output.script.equals(destination));
    const changes = tx.outs.filter(
      output => !output.script.equals(destination),
    );
    if (
      pays.length !== 1 ||
      changes.length > (row.max ? 0 : 1) ||
      changes.some(
        output =>
          !wallet().isChangeAddress(
            bitcoin.address.fromOutputScript(output.script, network()),
          ),
      )
    ) {
      fail('The Bitcoin transaction has an unexpected output.');
    }
    const inputValue = bindInputs(tx, row.inputs).reduce(
      (total, c) => total + c.valueSats,
      0,
    );
    if (tx.ins.length !== row.inputs.length)
      fail('The Bitcoin transaction inputs changed.');
    const fee =
      inputValue - tx.outs.reduce((total, output) => total + output.value, 0);
    if (
      !validSats(fee) ||
      !validSats(pays[0].value) ||
      (row.amountSats !== undefined && pays[0].value !== row.amountSats) ||
      (row.feeSats !== undefined && fee !== row.feeSats) ||
      (row.txid !== undefined && row.txid !== tx.getId())
    )
      fail('The transaction differs from the reviewed payment.');
    return {
      amountSats: pays[0].value,
      feeSats: fee,
      totalSats: pays[0].value + fee,
    };
  }

  function view(row) {
    const seen = wallet().transactions[row.txid];
    const observed = row.phase === 'submitted' && seen && seen.exists !== false;
    const status =
      row.phase === 'failed'
        ? 'failed'
        : observed && seen.height > 0
        ? 'completed'
        : row.phase === 'submitted' &&
          (!row.accepted || row.message) &&
          !observed
        ? 'uncertain'
        : 'pending';
    return {
      id: row.id,
      kind: 'onchain',
      paymentHash: row.paymentHash,
      address: row.address,
      amountSats: row.amountSats,
      feeSats: row.feeSats,
      totalSats: row.totalSats,
      createdAt: row.createdAt,
      status,
      // A failure after broadcast keeps its txid so Activity matches the wallet's own row.
      ...(row.phase === 'submitted' || row.lastAttempt
        ? { txid: row.txid }
        : {}),
      ...(status === 'failed' || status === 'uncertain'
        ? { message: row.message }
        : {}),
    };
  }

  function ensureNewInvoice(hash, id) {
    if (!hash) return;
    const payment = node.getPayment(hash);
    if (
      lightningInFlight.has(hash) ||
      node.paymentOutcome(hash) !== 'gone' ||
      (payment?.direction === 'OUTGOING' && payment.status !== 'FAILED')
    ) {
      fail(
        'This invoice already has a Lightning payment.',
        'PAYMENT_ALREADY_EXISTS',
      );
    }
    ensureNoBitcoinPayment(hash, id);
  }

  function ensureNoBitcoinPayment(hash, id) {
    if (
      rows().some(
        row =>
          row.paymentHash === hash && row.id !== id && row.phase !== 'failed',
      )
    ) {
      fail(
        'This request already has a Bitcoin payment.',
        'PAYMENT_ALREADY_EXISTS',
      );
    }
  }

  async function payInvoice(bolt11, send) {
    let hash;
    try {
      hash = node.decodeInvoice(bolt11).paymentHash.toLowerCase();
    } catch {
      // The original daemon route supplies its normal invalid-invoice response.
      return send();
    }
    ensureNoBitcoinPayment(hash);
    if (lightningInFlight.has(hash))
      fail(
        'This invoice already has a Lightning payment in progress.',
        'PAYMENT_ALREADY_EXISTS',
      );
    // Claim synchronously before the daemon can yield while finding a route.
    lightningInFlight.add(hash);
    try {
      return await send();
    } finally {
      lightningInFlight.delete(hash);
    }
  }

  async function quote({
    kind = 'onchain',
    expiresAt: requestExpiry,
    address,
    amountSats,
    max = false,
    satsPerVbyte,
    paymentHash,
  } = {}) {
    if (
      kind !== 'onchain' ||
      (requestExpiry !== undefined && !validSats(requestExpiry)) ||
      typeof address !== 'string' ||
      typeof max !== 'boolean' ||
      (!max && !validSats(amountSats)) ||
      (max && amountSats !== undefined) ||
      (paymentHash != null && !cleanHash(paymentHash)) ||
      (satsPerVbyte != null &&
        (!Number.isFinite(satsPerVbyte) || satsPerVbyte <= 0))
    ) {
      fail('Invalid Bitcoin payment details.', 'INVALID_PARAMS');
    }
    scriptFor(address);
    const rate = satsPerVbyte ?? (await node.getFeeEstimates()).normal;
    if (!Number.isFinite(rate) || rate <= 0)
      fail('No Bitcoin fee estimate is available.');
    const hash = paymentHash?.toLowerCase();
    return node._runWalletSend(async locked => {
      eligible();
      ensureNewInvoice(hash);
      if (requestExpiry !== undefined && Date.now() >= requestExpiry) {
        fail(
          'This payment request expired. Ask for a new one.',
          'QUOTE_EXPIRED',
        );
      }
      try {
        // Sign privately so the review includes actual coin selection and any dust change folded into the fee.
        const signed = unwrap(
          await locked.createSignedTransaction({
            address,
            amount: amountSats,
            max,
            satsPerByte: rate,
            rbf: false,
          }),
        );
        const tx = bitcoin.Transaction.fromHex(signed.txHex);
        const inputs = bindInputs(
          tx,
          node.listUtxos().filter(c => !c.frozen),
        );
        const row = {
          address,
          max,
          amountSats,
          inputs,
          paymentHash: hash,
          txid: tx.getId(),
          hex: signed.txHex,
        };
        // Use a fresh approval token so equal transactions reviewed for different requests cannot change attribution.
        const nonce = new Uint8Array(16);
        global.crypto.getRandomValues(nonce);
        row.id = 'c-' + Buffer.from(nonce).toString('hex');
        checkCoins(row);
        rememberUnconfirmedParents(row);
        Object.assign(row, inspect(tx, row));
        const now = Date.now();
        row.expiresAt = Math.min(now + QUOTE_TTL_MS, requestExpiry ?? Infinity);
        if (now >= row.expiresAt)
          fail(
            'This payment request expired. Ask for a new one.',
            'QUOTE_EXPIRED',
          );
        for (const [id, previous] of quotes)
          if (previous.expiresAt <= now) quotes.delete(id);
        quotes.set(row.id, row);
        return {
          kind: 'onchain',
          quoteId: row.id,
          amountSats: row.amountSats,
          feeSats: row.feeSats,
          totalSats: row.totalSats,
          expiresAt: row.expiresAt,
          confirmations: 1,
          spendsUnconfirmed: inputs.some(input => !input.confirmed),
          satsPerVbyte: rate,
          address,
          paymentHash: hash,
        };
      } finally {
        await wallet().resetSendTransaction();
      }
    });
  }

  async function release(row, message) {
    for (const coin of row.inputs) {
      unwrap(
        await wallet().unfreezeUtxoIfTagged({
          txid: coin.txid,
          vout: coin.vout,
          tag: tagFor(row.id),
        }),
      );
    }
    row.phase = 'failed';
    row.message = message;
    save(row);
    return view(row);
  }

  async function broadcast(row) {
    inspect(bitcoin.Transaction.fromHex(row.hex), row);
    row.lastAttempt = Date.now();
    save(row);
    try {
      const info = await node._broadcastRawTx(row.hex);
      if (info.txid !== row.txid)
        fail('The wallet returned an unexpected transaction ID.');
      row.accepted = true;
      delete row.message;
    } catch {
      row.message =
        'Broadcast could not be confirmed. The wallet will check this transaction again.';
    }
    save(row);
    return view(row);
  }

  function execute({ quoteId }) {
    return node._runOnchainSend(async () => {
      const previous = rows().find(r => r.id === quoteId);
      if (previous) return view(previous);
      const row = quotes.get(quoteId);
      if (!row || Date.now() >= row.expiresAt)
        fail(
          'This Bitcoin quote expired. Review the payment again.',
          'QUOTE_EXPIRED',
        );
      ensureNewInvoice(row.paymentHash, row.id);
      checkCoins(row);
      inspect(bitcoin.Transaction.fromHex(row.hex), row);
      row.createdAt = Date.now();
      row.phase = 'reserving';
      rememberUnconfirmedParents(row);
      save(row);
      quotes.delete(quoteId);
      try {
        for (const coin of row.inputs) {
          const result = unwrap(
            await wallet().freezeUtxoIfUnfrozen({
              txid: coin.txid,
              vout: coin.vout,
              tag: tagFor(row.id),
            }),
          );
          if (!result.created) fail('A reviewed coin is already reserved.');
        }
        checkCoins(row, true);
        ensureNewInvoice(row.paymentHash, row.id);
        if (Date.now() >= row.expiresAt)
          fail(
            'This Bitcoin quote expired. Review the payment again.',
            'QUOTE_EXPIRED',
          );
        // The node charges payment and daily spend limits in the same SQLite transaction as the signed bytes.
        node
          .onchainSweeps()
          .deps.admitAndSave(row.totalSats, () =>
            save({ ...row, phase: 'submitted' }),
          );
      } catch (error) {
        return release(row, error.message);
      }
      row.phase = 'submitted';
      return broadcast(row);
    });
  }

  // A replacement that pays this wallet nothing never enters its history, so
  // the server is asked what spent the deposit's inputs. No answer is not proof.
  async function replacedOffWallet(parent) {
    try {
      const electrum = wallet().electrum;
      const fetch = async txids =>
        unwrap(
          await electrum.getTransactions({
            txHashes: txids.map(tx_hash => ({ tx_hash })),
          }),
        ).data;
      const funding = new Map(
        (await fetch([...new Set(parent.inputs.map(input => input.txid))])).map(
          entry => [entry.data?.tx_hash, entry.result],
        ),
      );
      const spent = new Set(parent.inputs.map(pointKey));
      for (const input of parent.inputs) {
        const script = funding.get(input.txid)?.vout?.[input.vout]?.scriptPubKey
          ?.hex;
        if (!script) continue;
        const history = await electrum.getScriptPubKeyHistory(script);
        const confirmed = history
          .filter(
            entry =>
              entry.height > 0 &&
              entry.txid !== parent.txid &&
              entry.txid !== input.txid,
          )
          .map(entry => entry.txid);
        if (!confirmed.length) continue;
        // The newest entries hold a fresh replacement. The page saved with the
        // row moves back on every retry and starts over from the newest, so one
        // that confirmed while the wallet was closed is reached too.
        const end =
          input.walked > 0 && input.walked <= confirmed.length
            ? input.walked
            : confirmed.length;
        const start = Math.max(0, end - SPENDER_CANDIDATES);
        const candidates = new Set(
          confirmed
            .slice(-SPENDER_CANDIDATES)
            .concat(confirmed.slice(start, end)),
        );
        const answers = await fetch([...candidates]);
        if (
          answers.some(({ result }) =>
            result?.vin?.some(vin => spent.has(pointKey(vin))),
          )
        )
          return true;
        // The server drops a batch it cannot answer. That page is read again.
        if (
          answers.filter(({ result }) => result?.vin).length === candidates.size
        )
          input.walked = start;
      }
    } catch {
      // An unreachable server leaves the payment as it was.
    }
    return false;
  }

  function mined(txid) {
    const seen = wallet().transactions[txid];
    return seen?.height > 0 && seen.exists !== false;
  }

  // Equal bytes can be reviewed twice, so a failed row does not speak for a
  // transaction that another row still stands behind.
  const standing = txid =>
    rows().some(row => row.txid === txid && row.phase !== 'failed');

  function reconcile() {
    if (
      !rows().some(
        row => row.phase !== 'failed' || (row.lastAttempt && mined(row.txid)),
      )
    )
      return Promise.resolve(rows().map(view));
    return node._runOnchainSend(async () => {
      const transactions = wallet().transactions;
      for (const row of rows()) {
        if (row.phase === 'failed') {
          // A reorg can drop the conflict that failed a broadcast payment and confirm the payment instead.
          if (row.lastAttempt && mined(row.txid) && !standing(row.txid)) {
            row.phase = 'submitted';
            row.accepted = true;
            delete row.message;
            save(row);
          }
        } else if (row.phase === 'reserving') {
          await release(
            row,
            'The wallet closed before this payment was submitted.',
          );
        } else if (row.phase === 'submitted') {
          const seen = transactions[row.txid];
          if (seen?.height > 0 && seen.exists !== false) continue;
          if (Date.now() - (row.lastAttempt || 0) < RETRY_MS) continue;
          const points = new Set(row.inputs.map(pointKey));
          const parents = (row.parents || []).map(parent => ({
            txid: parent.txid,
            inputs: new Set(parent.inputs.map(pointKey)),
          }));
          const confirmed = Object.values(transactions).filter(
            tx =>
              cleanHash(tx.txid) &&
              tx.txid !== row.txid &&
              tx.exists !== false &&
              Number.isInteger(tx.height) &&
              tx.height > 0 &&
              Array.isArray(tx.vin),
          );
          const directConflict = confirmed.some(tx =>
            tx.vin.some(input => points.has(pointKey(input))),
          );
          let parentConflict = parents.some(parent =>
            confirmed.some(
              tx =>
                tx.txid !== parent.txid &&
                tx.vin.some(input => parent.inputs.has(pointKey(input))),
            ),
          );
          // Change from a failed payment never exists, so nothing that spends it can confirm.
          const orphaned = row.inputs.some(
            input =>
              rows().some(other => other.txid === input.txid) &&
              !standing(input.txid) &&
              !mined(input.txid),
          );
          const unseen = !seen || seen.exists === false;
          // Asked only ahead of a rebroadcast, which RETRY_MS already paces.
          if (unseen && !directConflict && !orphaned)
            for (const parent of row.parents || [])
              parentConflict =
                parentConflict || (await replacedOffWallet(parent));
          if (directConflict || parentConflict || orphaned) {
            await release(
              row,
              directConflict
                ? 'Another confirmed Bitcoin transaction spent a reviewed input.'
                : parentConflict
                ? 'A confirmed Bitcoin transaction replaced a deposit used by this payment.'
                : 'This payment spent change from a Bitcoin payment that failed.',
            );
            continue;
          }
          // A missing parent or mempool disappearance alone cannot prove that payment failed.
          if (unseen) await broadcast(row);
        }
      }
      return rows().map(view);
    });
  }

  return {
    quote,
    execute,
    payInvoice,
    reconcile,
    list: () => rows().map(view),
  };
}

module.exports = { createOnchainPayments };
