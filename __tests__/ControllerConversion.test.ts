import { Buffer } from 'buffer';
import 'react-native-url-polyfill/auto';
import { DEMO_ASSETS, assetMessage } from '@beignet/wallet-core';
import type {
  Conversion,
  ConversionReview,
  ReceiveQuote,
} from '@beignet/wallet-core';
import type { ControllerProfile } from '../src/services/controllerSelection';
import { createControllerTransport } from '../src/services/controllerTransport';
import { controllerWallet } from '../src/services/controllerWallet';
import {
  activityOf,
  requestOf,
  unitsQuoteOf,
  unitsRequestOf,
} from '../test-support/fixtures';

/**
 * The switch between bitcoin and an asset, asked of a wallet that lives on an
 * Umbrel. It moves all the wallet holds, so its start is money: a reply that
 * is lost says nothing about whether it began, and nothing starts it again.
 * And when a price ends, there and for a request in the asset.
 */

const key = 'Z'.repeat(43) + '=';
const profile: ControllerProfile = {
  host: 'a'.repeat(64),
  walletId: 'umbrel01',
  name: 'Kitchen wallet',
  network: 'regtest',
  deviceSecret: key,
  relay: 'https://relay.example',
  addresses: [],
  notes: { file: 'Z'.repeat(43), key },
};

const [demo] = DEMO_ASSETS;
const NOW = Date.parse('2026-06-06T12:00:00Z');
const MINUTE = 60_000;

const review: ConversionReview = {
  id: 'quote-0001',
  to: demo.assetId,
  gives: { unit: null, sats: 250_000 },
  getsAbout: { unit: demo, units: '150000' },
  feeSats: 420,
  expiresAt: NOW + MINUTE,
  warnings: [],
};
const uncertain = {
  id: review.id,
  phase: 'uncertain',
  message: assetMessage('uncertain'),
  gives: review.gives,
  gets: review.getsAbout,
  feeSats: review.feeSats,
};
const confirming: Conversion = {
  id: review.id,
  phase: 'confirming',
  message: assetMessage('confirming'),
  gives: review.gives,
  gets: review.getsAbout,
  feeSats: 420,
  confirmations: 1,
  needed: 3,
};

const coded = (code: string, message = code) =>
  Object.assign(new Error(message), { code });

/** The paired wallet over a transport whose answers a test gives. */
function paired(canSpend = () => true) {
  const request = jest.fn();
  const wallet = controllerWallet(
    profile,
    { request, close: jest.fn() },
    canSpend,
  );
  return { request, wallet };
}

/** A native connection that reads out `packet`, three bytes at a time. */
function peer(packet: object) {
  const body = Buffer.from(JSON.stringify(packet));
  const frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  let cursor = 0;
  return {
    bind: jest.fn(async () => profile.host),
    connectController: jest.fn(async () => {}),
    write: jest.fn(async (_id: string, _data: string) => {}),
    closeConnection: jest.fn(async () => {}),
    closeEndpoint: jest.fn(async () => {}),
    read: jest.fn(async (_id: string, limit: number) => {
      const chunk = frame.slice(cursor, cursor + Math.min(3, limit));
      cursor += chunk.length;
      return chunk.toString('base64');
    }),
  };
}

const settled = async (turns = 20) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => jest.useRealTimers());

describe('what goes to the Umbrel', () => {
  const sent = (action: string, args: unknown[]) => ({
    op: 'wallet',
    walletId: profile.walletId,
    network: profile.network,
    action,
    args,
  });

  test('each call is one action on this wallet, with what it was asked', async () => {
    const { request, wallet } = paired();
    request.mockResolvedValue(confirming);
    await wallet.listAssets();
    await wallet.canConvert(null);
    await wallet.canConvert(demo.assetId);
    await wallet.quoteConversion({ to: demo.assetId });
    await wallet.quoteConversion({ to: null, satPerVbyte: 20.5 });
    await wallet.convert(review);
    await expect(wallet.getConversion(review.id)).resolves.toBe(confirming);
    expect(request.mock.calls.map(([payload]) => payload)).toEqual([
      sent('listAssets', []),
      sent('canConvert', [null]),
      sent('canConvert', [demo.assetId]),
      sent('quoteConversion', [{ to: demo.assetId }]),
      sent('quoteConversion', [{ to: null, satPerVbyte: 20.5 }]),
      sent('convert', [review]),
      sent('getConversion', [review.id]),
    ]);
  });

  test('a price and a start need spending permission, and reading does not', async () => {
    const { request, wallet } = paired(() => false);
    request.mockResolvedValue([]);
    await expect(wallet.quoteConversion({ to: null })).rejects.toThrow(
      'permission',
    );
    await expect(wallet.convert(review)).rejects.toThrow('permission');
    expect(request).not.toHaveBeenCalled();
    await wallet.listAssets();
    await wallet.canConvert(null);
    await wallet.getConversion(review.id);
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('an Umbrel that does not know the calls refuses them in its own words', async () => {
    const { request, wallet } = paired();
    request.mockRejectedValue(
      coded(
        'UNSUPPORTED_ACTION',
        'This action is unavailable on a paired phone.',
      ),
    );
    for (const ask of [
      () => wallet.listAssets(),
      () => wallet.canConvert(null),
      () => wallet.quoteConversion({ to: null }),
      () => wallet.convert(review),
      () => wallet.getConversion(review.id),
    ]) {
      await expect(ask()).rejects.toMatchObject({
        code: 'UNSUPPORTED_ACTION',
        message: 'This action is unavailable on a paired phone.',
      });
    }
  });
});

/** What the Umbrel says of the wallet, `behind` this phone's clock. */
const read = (behind = 0, over: object = {}) => ({
  wallet: { id: profile.walletId, network: profile.network },
  balance: { totalSats: 0, availableSats: 0 },
  activity: [],
  updatedAt: Date.now() - behind,
  ...over,
});

describe('a price, where the clock of this phone is not that of the Umbrel', () => {
  test.each([
    ['ahead', 40 * MINUTE],
    ['behind', -40 * MINUTE],
  ])(
    'ends by its own, %s, and goes back as the Umbrel gave it',
    async (_name, behind) => {
      const { request, wallet } = paired();
      request.mockResolvedValueOnce(read(behind));
      await wallet.snapshot();
      const given = { ...review, expiresAt: NOW - behind + MINUTE };
      request.mockResolvedValueOnce(given);
      const price = await wallet.quoteConversion({ to: review.to });
      expect(price).toEqual({ ...review, expiresAt: NOW + MINUTE });
      request.mockResolvedValueOnce(confirming);
      await wallet.convert(price);
      // Its parts in their order too, by which the Umbrel knows it again.
      const { args } = request.mock.calls[2][0];
      expect(JSON.stringify(args)).toBe(JSON.stringify([given]));
    },
  );

  test('ends early rather than late when the wallet took long to answer', async () => {
    const { request, wallet } = paired();
    request.mockImplementationOnce(async () => {
      jest.setSystemTime(NOW + 9_000);
      return read();
    });
    await wallet.snapshot();
    request.mockResolvedValueOnce({
      ...review,
      expiresAt: Date.now() + MINUTE,
    });
    const { expiresAt } = await wallet.quoteConversion({ to: review.to });
    expect(expiresAt).toBe(Date.now() + MINUTE - 9_000);
  });

  test('is as the Umbrel says it until the wallet has been read', async () => {
    const { request, wallet } = paired();
    request.mockResolvedValueOnce(review);
    await expect(wallet.quoteConversion({ to: null })).resolves.toEqual(review);
  });
});

describe('what a switch waits for beside its blocks', () => {
  const since = NOW - 25 * MINUTE;
  /** The switch as the Umbrel tells it: that it waits is in its words too. */
  const waiting = (
    reason: string,
    over: Partial<Conversion> = {},
  ): Conversion => ({
    ...confirming,
    reason,
    message: `${assetMessage('confirming')} ${assetMessage(reason)}`,
    ...over,
  });
  const rowOf = (conversion: Conversion) =>
    activityOf('transfer', 'pending', {
      id: `switch:${conversion.id}`,
      conversion,
    });

  test.each(['CHAIN_NO_ANSWER', 'CHAIN_SILENT'])(
    '%s is no part of how the switch stands, wherever the Umbrel tells of it',
    async reason => {
      const { request, wallet } = paired();
      const conversion = waiting(reason, { since });
      const alone = { ...conversion, message: confirming.message };
      const other = activityOf('received', 'completed');
      const activity = [rowOf(conversion), other];
      request.mockResolvedValueOnce(read(0, { conversion, activity }));
      const snapshot = await wallet.snapshot();
      expect(snapshot.conversion).toEqual(alone);
      expect(snapshot.activity).toEqual([rowOf(alone), other]);
      // Nor in what it answers to a start, and to a question for the switch.
      request.mockResolvedValue(conversion);
      await expect(wallet.convert(review)).resolves.toEqual(alone);
      await expect(wallet.getConversion(review.id)).resolves.toEqual(alone);
    },
  );

  test.each([40 * MINUTE, -40 * MINUTE])(
    'lasts by the clock of this phone, %d ms ahead of the Umbrel’s',
    async behind => {
      const { request, wallet } = paired();
      const conversion = waiting('CHAIN_SILENT', { since: since - behind });
      request.mockResolvedValueOnce(read(behind, { conversion }));
      const snapshot = await wallet.snapshot();
      expect(snapshot.conversion?.since).toBe(since);
      request.mockResolvedValueOnce(conversion);
      const asked = await wallet.getConversion(review.id);
      expect(asked.since).toBe(since);
      // An Umbrel that does not say since when is not spoken for.
      request.mockResolvedValueOnce(
        read(behind, { conversion: waiting('CHAIN_SILENT') }),
      );
      const later = await wallet.snapshot();
      expect(later.conversion).not.toHaveProperty('since');
    },
  );

  test('is left in its words where it is what stopped the switch or ended it', async () => {
    const { request, wallet } = paired();
    for (const conversion of [
      confirming,
      waiting('CHAIN_SILENT', {
        held: true,
        message: assetMessage('CHANNEL_HELD'),
      }),
      waiting('CHAIN_NO_ANSWER', {
        phase: 'returned',
        message: `${assetMessage('returned')} ${assetMessage(
          'CHAIN_NO_ANSWER',
        )}`,
      }),
      waiting('SWITCH_BUSY'),
    ]) {
      const activity = [rowOf(conversion)];
      const given = read(0, { conversion, activity });
      request.mockResolvedValueOnce(given);
      // Nothing to change is nothing new to draw.
      await expect(wallet.snapshot()).resolves.toBe(given);
      request.mockResolvedValueOnce(conversion);
      await expect(wallet.getConversion(review.id)).resolves.toBe(conversion);
    }
  });
});

describe('a request for an asset, where the clocks differ', () => {
  test.each([
    ['ahead', 10 * MINUTE],
    ['behind', -10 * MINUTE],
  ])(
    'ends by this phone, %s, as its price does, which goes back as it was given',
    async (_name, behind) => {
      // It takes no permission to spend.
      const { request, wallet } = paired(() => false);
      request.mockResolvedValueOnce(read(behind));
      await wallet.snapshot();
      const there = NOW - behind;
      const given = unitsQuoteOf({ expiresAt: there + MINUTE });
      const made = unitsRequestOf({
        createdAt: there,
        expiresAt: there + 10 * MINUTE,
      });
      request.mockResolvedValueOnce(given).mockResolvedValueOnce(made);
      const price = await wallet.quoteReceive({ amountUnits: '1250' });
      expect(price).toEqual({ ...given, expiresAt: NOW + MINUTE });
      await expect(wallet.receive(price)).resolves.toEqual({
        ...made,
        createdAt: NOW,
        expiresAt: NOW + 10 * MINUTE,
      });
      const { args } = request.mock.calls[2][0];
      expect(JSON.stringify(args)).toBe(JSON.stringify([given]));
    },
  );

  test('and one for bitcoin is what the Umbrel says, as before', async () => {
    const { request, wallet } = paired();
    request.mockResolvedValueOnce(read(10 * MINUTE));
    await wallet.snapshot();
    const quote: ReceiveQuote = {
      id: 'quote-0002',
      amountSats: 5_012,
      description: '',
      feeSats: 0,
      netSats: 5_012,
      expiresAt: NOW + MINUTE,
      warnings: [],
    };
    const made = requestOf();
    request.mockResolvedValueOnce(quote).mockResolvedValueOnce(made);
    await expect(wallet.quoteReceive({ amountSats: 5_012 })).resolves.toBe(
      quote,
    );
    await expect(wallet.receive(quote)).resolves.toBe(made);
    expect(request.mock.calls[2][0].args[0]).toBe(quote);
  });
});

describe('the start of a switch over the paired connection', () => {
  const overThe = (native: ReturnType<typeof peer>) =>
    controllerWallet(
      profile,
      createControllerTransport(profile, native),
      () => true,
    );

  test('a reply that is lost is a result nobody knows, and it is sent once', async () => {
    const native = peer({ ok: true, result: confirming });
    native.read.mockRejectedValueOnce(new Error('connection lost'));
    await expect(overThe(native).convert(review)).resolves.toEqual(uncertain);
    expect(native.write).toHaveBeenCalledTimes(1);
  });

  test('one that never left is offline, so it did not start', async () => {
    const native = peer({ ok: true, result: confirming });
    native.connectController.mockRejectedValueOnce(new Error('no route'));
    await expect(overThe(native).convert(review)).rejects.toMatchObject({
      code: 'CONTROLLER_OFFLINE',
    });
    expect(native.write).not.toHaveBeenCalled();
  });

  test('it is waited for as long as a payment, and a question is not', async () => {
    const waiting = async (
      ask: (wallet: ReturnType<typeof overThe>) => Promise<unknown>,
    ) => {
      const native = peer({ ok: true, result: null });
      native.read.mockImplementation(() => new Promise(() => {}));
      const ended = jest.fn();
      ask(overThe(native)).then(ended, ended);
      await settled();
      expect(native.write).toHaveBeenCalledTimes(1);
      return ended;
    };
    const start = await waiting(wallet => wallet.convert(review));
    const question = await waiting(wallet => wallet.getConversion(review.id));
    jest.advanceTimersByTime(45_000);
    await settled();
    expect(question).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CONTROLLER_OFFLINE' }),
    );
    jest.advanceTimersByTime(49_000);
    await settled();
    expect(start).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_000);
    await settled();
    expect(start).toHaveBeenCalledWith(uncertain);
  });
});

describe('a switch whose start got no answer', () => {
  const lost = async (code = 'RESULT_UNCERTAIN') => {
    const { request, wallet } = paired();
    request.mockRejectedValueOnce(coded(code));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    request.mockRejectedValue(coded('NOT_FOUND', 'No such switch.'));
    return { request, wallet };
  };

  test('may still begin until a minute past its price, and never does after', async () => {
    const { wallet } = await lost();
    jest.setSystemTime(review.expiresAt + MINUTE - 1);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    jest.setSystemTime(review.expiresAt + MINUTE);
    await expect(wallet.getConversion(review.id)).resolves.toEqual({
      ...uncertain,
      phase: 'returned',
      reason: 'QUOTE_EXPIRED',
      message:
        'The switch was not made. Nothing was traded. ' +
        'That price has run out. Ask again.',
    });
  });

  test('is given its minute too by a phone whose clock is ahead', async () => {
    const { request, wallet } = paired();
    const late = review.expiresAt + 10 * MINUTE;
    jest.setSystemTime(late);
    request.mockRejectedValueOnce(coded('RESULT_UNCERTAIN'));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    request.mockRejectedValue(coded('NOT_FOUND', 'No such switch.'));
    jest.setSystemTime(late + MINUTE - 1);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    jest.setSystemTime(late + MINUTE);
    await expect(wallet.getConversion(review.id)).resolves.toMatchObject({
      phase: 'returned',
    });
  });

  test('keeps what of its fee the bitcoin in the wallet pays', async () => {
    const { request, wallet } = paired();
    request.mockRejectedValueOnce(coded('RESULT_UNCERTAIN'));
    const back = { ...review, to: null, feeFromBalanceSats: 300 };
    await expect(wallet.convert(back)).resolves.toEqual({
      ...uncertain,
      feeFromBalanceSats: 300,
    });
  });

  test('may have begun even when it is asked for again and refused', async () => {
    const { request, wallet } = await lost();
    request.mockRejectedValueOnce(coded('SWITCH_BUSY'));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
  });

  test('may have begun even when this phone may no longer spend', async () => {
    let spends = true;
    const { request, wallet } = paired(() => spends);
    request.mockRejectedValueOnce(coded('RESULT_UNCERTAIN'));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    spends = false;
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    await expect(
      wallet.convert({ ...review, id: 'quote-0002' }),
    ).rejects.toThrow('permission');
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('is said to have been returned by the question alone, not by a start that is refused', async () => {
    const { request, wallet } = await lost();
    jest.setSystemTime(review.expiresAt + MINUTE);
    // Out of date, which says nothing of what the first one began.
    request.mockRejectedValueOnce(coded('QUOTE_EXPIRED'));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    await expect(wallet.getConversion(review.id)).resolves.toMatchObject({
      phase: 'returned',
    });
  });

  test('is one too that the Umbrel could not tell of, and has forgotten', async () => {
    const { request, wallet } = paired();
    request.mockResolvedValueOnce(uncertain);
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    // It has started again, and refuses what it no longer knows.
    request.mockRejectedValue(coded('NOT_FOUND', 'No such switch.'));
    await expect(wallet.convert(review)).resolves.toEqual(uncertain);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    jest.setSystemTime(review.expiresAt + MINUTE);
    await expect(wallet.getConversion(review.id)).resolves.toMatchObject({
      phase: 'returned',
    });
  });

  test('is what the Umbrel says of it as soon as it knows of it', async () => {
    const { request, wallet } = await lost();
    // No better known there, and forgotten when the Umbrel starts again.
    request.mockResolvedValueOnce(uncertain);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    request.mockResolvedValueOnce(confirming);
    await expect(wallet.getConversion(review.id)).resolves.toEqual(confirming);
    // It has been heard of, so what the Umbrel says next stands by itself.
    await expect(wallet.getConversion(review.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('is known as well once the wallet names it', async () => {
    const { request, wallet } = await lost();
    // No better known there, or another switch, or one without an ID.
    for (const conversion of [
      uncertain,
      { ...confirming, id: 'quote-0002' },
      { ...confirming, id: undefined },
      null,
    ]) {
      request.mockResolvedValueOnce(read(0, { conversion }));
      await wallet.snapshot();
      await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
    }
    request.mockResolvedValueOnce(read(0, { conversion: confirming }));
    await wallet.snapshot();
    jest.setSystemTime(review.expiresAt + MINUTE);
    await expect(wallet.getConversion(review.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('is known once a second start of it is answered', async () => {
    const { request, wallet } = await lost();
    request.mockResolvedValueOnce(confirming);
    await expect(wallet.convert(review)).resolves.toEqual(confirming);
    await expect(wallet.getConversion(review.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('is no more known when the question itself fails', async () => {
    const { request, wallet } = await lost();
    request.mockRejectedValueOnce(coded('CONTROLLER_OFFLINE'));
    await expect(wallet.getConversion(review.id)).rejects.toMatchObject({
      code: 'CONTROLLER_OFFLINE',
    });
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
  });

  test('counts too when the Umbrel cannot say what became of the request', async () => {
    const { wallet } = await lost('UNAVAILABLE');
    await expect(wallet.getConversion(review.id)).resolves.toEqual(uncertain);
  });

  test('is not one that was refused, nor one this phone did not start', async () => {
    const { request, wallet } = paired();
    request.mockRejectedValueOnce(coded('SWITCH_BUSY', 'The channel is busy.'));
    await expect(wallet.convert(review)).rejects.toMatchObject({
      code: 'SWITCH_BUSY',
      message: 'The channel is busy.',
    });
    request.mockRejectedValue(coded('NOT_FOUND', 'No such switch.'));
    for (const id of [review.id, 'quote-0002']) {
      await expect(wallet.getConversion(id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        message: 'No such switch.',
      });
    }
  });
});
