import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../src/stage/heldRequests';
import { invoiceOf } from '../test-support/invoice';
import { activityOf, assetUnitOf } from '../test-support/fixtures';
import type { ControllerProfile } from '../src/services/controllerSelection';
import { controllerWallet } from '../src/services/controllerWallet';
import type { ControllerTransport } from '../src/services/controllerWallet';

const assetId = 'a'.repeat(64);
const unit = { assetId, ticker: 'PNT', decimals: 2, name: 'Points' };
const limit = { reason: null, maxUnits: '1000' };
const balance = {
  units: '123',
  inChannels: '120',
  onChain: '3',
  arriving: '0',
  sending: '0',
  reason: null,
};
const row = {
  assetId,
  unit,
  offered: true,
  stage: 'ready',
  progress: null,
  reason: null,
  balance,
  send: limit,
  receive: limit,
};
const now = 1234;
const quoteId = 'b'.repeat(64);
const paymentHash = 'c'.repeat(64);
const price = {
  assetId,
  quoteId,
  amountUnits: '100',
  now,
  expiresAt: now + 60000,
};
const invoice = {
  ...price,
  bolt11: 'lnbcrt1example',
  paymentHash,
  receivedUnits: '100',
  phase: 'paid',
};
const pay = {
  ...price,
  paymentHash,
  totalUnits: '102',
  feeUnits: '2',
  sats: 1,
  carrierSats: 1,
};
function pair(history?: () => void) {
  const profile = {
    walletId: 'one',
    network: 'regtest',
    host: '1'.repeat(64),
  } as ControllerProfile;
  const state = {
    now,
    assets: [row],
    selected: assetId,
    upgraded: true,
    available: true,
    offers: null,
  };
  const snapshot = {
    wallet: { id: profile.walletId, network: profile.network },
    balance: { totalSats: 50, availableSats: 20, pendingSats: 0 },
    activity: [],
    updatedAt: now,
  };
  const replies: Record<string, unknown> = {
    snapshot,
    assetState: state,
    assetHistory: { now, rows: [], next: null },
    assetReceiveQuote: {
      ...price,
      invoiceSats: 1,
      openingFeeUnits: '0',
      netUnits: '100',
      opensChannel: false,
    },
    assetReceive: invoice,
    assetReceiveStatus: invoice,
    assetSendQuote: pay,
    assetSend: { ...pay, phase: 'paid' },
  };
  const permission = { enabled: true, spend: true };
  const request = jest.fn(async ({ action }: { action: string }) => {
    if (!(action in replies)) throw new Error('Unexpected action ' + action);
    if (replies[action] instanceof Error) throw replies[action];
    return replies[action];
  });
  const client = controllerWallet(
    profile,
    { request } as unknown as ControllerTransport,
    () => permission.spend,
    () => permission.enabled,
    history,
  );
  return { client, permission, state, request, replies };
}

test('ordinary paired wallet follows its selected asset without changing bitcoin', async () => {
  const { client, state, request } = pair();
  expect(await client.snapshot()).toMatchObject({
    unit: { assetId },
    balance: { availableSats: 20 },
    assetBalance: { totalUnits: '123' },
  });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'assetHistory',
      args: [{ unit: assetId, limit: '100' }],
    }),
    undefined,
  );
  state.selected = 'bitcoin';
  expect((await client.snapshot()).unit).toBeNull();
  await expect(client.quoteReceive({ amountUnits: '100' })).rejects.toThrow();
});
test('older hosts use one read, revoked capability blocks a retained client', async () => {
  const { client, permission, request } = pair();
  const earlier = client.pairedAssets!;
  permission.enabled = false;
  expect(client.pairedAssets).toBeUndefined();
  await client.snapshot();
  await expect(earlier.state()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
test('a failed state read cannot silently switch to bitcoin', async () => {
  const { client, replies } = pair();
  replies.assetState = new Error('offline');
  await expect(client.snapshot()).rejects.toThrow('offline');
});
test('a looping page cursor is rejected', async () => {
  const { client, replies } = pair();
  replies.assetHistory = { now, rows: [], next: '2' };
  await expect(client.snapshot()).rejects.toThrow();
});
test('a receive-only phone can request a precise asset amount and track it', async () => {
  const { client, permission, request } = pair();
  permission.spend = false;
  await client.snapshot();
  const q = await client.quoteReceive({
    amountUnits: '100',
    description: 'tea',
  });
  expect(q).toMatchObject({ unit: { assetId }, units: '100', netUnits: '100' });
  expect(q.expiresAt).toBeGreaterThan(Date.now());
  const made = await client.receive(q);
  expect(made).toMatchObject({
    paymentHash,
    unit: { assetId },
    description: 'tea',
  });
  expect(await client.getReceiveStatus(made)).toMatchObject({
    phase: 'completed',
    asset: { units: '100' },
  });
  await expect(
    client.prepareSend({ request: 'lnbcrt1example' }),
  ).rejects.toThrow();
  expect(request.mock.calls.some(([m]) => m.action === 'assetSendQuote')).toBe(
    false,
  );
});
test('binding a review to the selected unit prevents an old review paying after a change', async () => {
  const { client, state, request } = pair();
  await client.snapshot();
  const q = await client.prepareSend({ request: 'lnbcrt1example' });
  expect(q).toMatchObject({
    unit: { assetId },
    units: '100',
    totalUnits: '102',
    paymentHash,
  });
  state.selected = 'bitcoin';
  await client.snapshot();
  await expect(client.send(q)).rejects.toThrow();
  expect(
    request.mock.calls.some(
      ([m]) => m.action === 'assetSend' || m.action === 'send',
    ),
  ).toBe(false);
});
test.each(['paid', 'interrupted'])(
  'one commit, exact ceiling, %s',
  async phase => {
    const { client, request, replies } = pair();
    if (phase === 'interrupted')
      replies.assetSend = Object.assign(new Error(), {
        code: 'RESULT_UNCERTAIN',
      });
    await client.snapshot();
    const q = await client.prepareSend({ request: 'lnbcrt1example' });
    const sent = await client.send(q);
    expect(sent.status).toBe(phase === 'paid' ? 'completed' : 'uncertain');
    expect(
      request.mock.calls
        .filter(([m]) => m.action === 'assetSend')
        .map(([m]) => m),
    ).toEqual([
      expect.objectContaining({ args: [{ quoteId, maxUnits: '102' }] }),
    ]);
    await expect(client.send(q)).rejects.toThrow();
  },
);

test('history skew cannot release an interrupted payment on an earlier failed attempt', () => {
  clearHeldRequests();
  const request = invoiceOf({ sats: 400 });
  holdRequest(request, { id: quoteId, status: 'uncertain', paymentHash });
  const failed = activityOf('sent', 'failed', {
    id: 'asset-' + assetId + '-' + 'd'.repeat(64),
    timestamp: Date.now() + 600000,
    paymentHash,
    asset: { unit: assetUnitOf({ assetId }), units: '100' },
  });
  expect(heldRequest(request, [failed])?.status).toBe('uncertain');
  expect(
    heldRequest(request, [
      { ...failed, id: 'asset-' + assetId + '-' + quoteId, timestamp: 1 },
    ]),
  ).toBeNull();
  clearHeldRequests();
});
test('older activity loads after the head without blocking the balance', async () => {
  jest.useFakeTimers();
  try {
    const onHistory = jest.fn();
    const { client, replies, request } = pair(onHistory);
    replies.assetHistory = { rows: [], now, next: '88' };
    await client.snapshot();
    expect(request).toHaveBeenCalledTimes(3);
    replies.assetHistory = { rows: [], now, next: null };
    await jest.advanceTimersByTimeAsync(1);
    expect(onHistory).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
test('a former selection cannot replace a newer balance with a delayed page', async () => {
  jest.useFakeTimers();
  try {
    const onHistory = jest.fn();
    const { client, replies, state } = pair(onHistory);
    replies.assetHistory = { rows: [], now, next: '88' };
    await client.snapshot();
    state.selected = 'bitcoin';
    replies.assetHistory = { rows: [], now, next: null };
    await client.snapshot();
    await jest.advanceTimersByTimeAsync(1);
    expect(onHistory).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
test('no write after expiry, including delayed delivery of a quote', async () => {
  const { client, replies, request } = pair();
  replies.assetSendQuote = { ...pay, expiresAt: now };
  await client.snapshot();
  const q = await client.prepareSend({ request: 'lnbcrt1example' });
  await expect(client.send(q)).rejects.toThrow();
  expect(request.mock.calls.some(([m]) => m.action === 'assetSend')).toBe(
    false,
  );
});
