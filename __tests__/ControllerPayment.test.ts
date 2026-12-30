import type {
  Activity,
  SendResult,
  SendReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import type { ControllerProfile } from '../src/services/controllerSelection';
import { controllerWallet } from '../src/services/controllerWallet';
import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../src/stage/heldRequests';
import {
  activityOf,
  unitsReviewOf,
  unitsSentOf,
} from '../test-support/fixtures';
import { hashOf, invoiceOf } from '../test-support/invoice';

/**
 * A payment in units from a wallet that lives on an Umbrel. A reply that is
 * lost says nothing about whether it went out, so nobody is offered to send it
 * again, and nothing here does. Once it is too late to begin, the wallet is
 * asked how it stands, and what it says is told as the history would tell it.
 */
const MINUTE = 60_000;
const NOW = Date.parse('2026-06-06T12:00:00Z');
const INVOICE = invoiceOf({ sats: 5_012 });

const coded = (code?: string, message = `${code} said.`) =>
  Object.assign(new Error(message), code ? { code } : {});

let pairings = 0;
/** A pairing of its own for each test: what went out is known by its wallet. */
function profileOf(): ControllerProfile {
  const key = 'Z'.repeat(43) + '=';
  pairings += 1;
  return {
    host: 'a'.repeat(64),
    walletId: `umbrel${pairings}`,
    name: 'Kitchen wallet',
    network: 'regtest',
    deviceSecret: key,
    relay: 'https://relay.example',
    addresses: [],
    notes: { file: 'Z'.repeat(43), key },
  };
}

/** An Umbrel whose clock is `behind` this phone's, and the wallet over it. */
function umbrel({
  behind = 0,
  spends = () => true,
  profile = profileOf(),
}: {
  behind?: number;
  spends?: () => boolean;
  profile?: ControllerProfile;
} = {}) {
  const host = {
    behind,
    rows: [] as Activity[],
    /** Its review of the invoice, with a minute to go, unless a test says. */
    price: (): SendReview =>
      unitsReviewOf({ expiresAt: host.now() + MINUTE, paymentHash: hashOf(0) }),
    now: () => Date.now() - host.behind,
    /** What each `send` that reaches it is given, as JSON. */
    sent: [] as string[],
    send: jest.fn(async (_review: SendReview): Promise<unknown> => {
      throw coded('RESULT_UNCERTAIN');
    }),
  };
  const request = jest.fn(
    async ({ action, args }: { action: string; args: any[] }) => {
      if (action === 'prepareSend') return host.price();
      if (action === 'send') {
        host.sent.push(JSON.stringify(args[0]));
        return host.send(args[0]);
      }
      return {
        wallet: { id: profile.walletId, network: profile.network },
        unit: host.price().unit,
        balance: { totalSats: 0, availableSats: 0 },
        activity: host.rows,
        updatedAt: host.now(),
      };
    },
  );
  const transport = { request, close: jest.fn() };
  const wallet = controllerWallet(profile, transport as never, spends);
  return { host, wallet, profile, request };
}
type Umbrel = ReturnType<typeof umbrel>;

const settled = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

/** Reads the wallet every ten seconds for `ms`, as the app does. */
async function reads({ wallet }: Umbrel, ms: number): Promise<WalletSnapshot> {
  let last!: WalletSnapshot;
  for (let left = ms; left > 0; left -= 10_000) {
    jest.setSystemTime(Date.now() + 10_000);
    last = await wallet.snapshot();
    await settled();
  }
  return last;
}

/** The invoice is held for, and the reply to that is lost, or what `code` is. */
async function lost(on: Umbrel, code = 'RESULT_UNCERTAIN') {
  await on.wallet.snapshot();
  const review = await on.wallet.prepareSend({ request: INVOICE });
  on.host.send.mockRejectedValueOnce(coded(code));
  return on.wallet.send(review);
}

/** How the history has the payment of `invoiceOf({ seed })`. */
const statuses = ({ activity }: WalletSnapshot, seed = 0) =>
  activity
    .filter(({ paymentHash }) => paymentHash === hashOf(seed))
    .map(({ status }) => status);

/** The history's own row of it. */
const rowOf = (status: Activity['status'], timestamp: number): Activity =>
  activityOf('sent', status, {
    id: `payment:${hashOf(0)}`,
    reference: hashOf(0),
    paymentHash: hashOf(0),
    amountSats: 5_012,
    asset: unitsSentOf(status as SendResult['status']).asset,
    timestamp,
  });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  clearHeldRequests();
});
afterEach(() => jest.useRealTimers());

describe('the price of a payment', () => {
  test.each([
    ['ahead', 40 * MINUTE],
    ['behind', -40 * MINUTE],
  ])(
    'ends by the clock of this phone, %s, and goes back as it was given',
    async (_name, behind) => {
      const { host, wallet } = umbrel({ behind });
      await wallet.snapshot();
      const given = host.price();
      const review = await wallet.prepareSend({ request: INVOICE });
      expect(review).toEqual({ ...given, expiresAt: NOW + MINUTE });
      host.send.mockResolvedValue(unitsSentOf('completed'));
      await expect(wallet.send(review)).resolves.toEqual(
        unitsSentOf('completed'),
      );
      // The wallet compares it with its own by the text.
      expect(host.sent).toEqual([JSON.stringify(given)]);
    },
  );

  test('in bitcoin is what the Umbrel says, there and back', async () => {
    const { host, wallet } = umbrel({ behind: 40 * MINUTE });
    await wallet.snapshot();
    const given = { ...host.price(), unit: undefined };
    host.price = () => given;
    const review = await wallet.prepareSend({ request: INVOICE });
    expect(review).toBe(given);
    host.send.mockRejectedValueOnce(coded('UNAVAILABLE'));
    await expect(wallet.send(review)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(host.send).toHaveBeenLastCalledWith(given);
  });
});

describe('a payment nobody has told the end of', () => {
  test.each(['RESULT_UNCERTAIN', 'UNAVAILABLE'])(
    'is one whose reply is %s, with its units, and the history has it from then on',
    async code => {
      const on = umbrel();
      const older = activityOf('received', 'completed', { seed: 1 });
      const newer = activityOf('received', 'completed', {
        seed: 2,
        timestamp: NOW + MINUTE,
      });
      on.host.rows = [newer, older];
      await expect(lost(on, code)).resolves.toEqual({
        ...unitsSentOf('uncertain'),
        feeEstimated: undefined,
        message:
          'Umbrel may have sent this payment. Check Activity before trying again.',
      });
      const { activity } = await on.wallet.snapshot();
      expect(activity).toEqual([
        newer,
        expect.objectContaining({
          id: `payment:${hashOf(0)}`,
          kind: 'sent',
          status: 'uncertain',
          asset: unitsSentOf('uncertain').asset,
          paymentHash: hashOf(0),
          timestamp: NOW,
        }),
        older,
      ]);
    },
  );

  test('is not one that never left this phone, or that the wallet refused', async () => {
    for (const code of ['CONTROLLER_OFFLINE', 'QUOTE_EXPIRED', 'A_NEW_CODE']) {
      const on = umbrel();
      await expect(lost(on, code)).rejects.toMatchObject({ code });
      const read = await reads(on, 5 * MINUTE);
      expect(read.activity).toBe(on.host.rows);
      expect(on.host.send).toHaveBeenCalledTimes(1);
    }
  });

  test('stays one while another hold for its invoice is refused', async () => {
    const on = umbrel();
    await lost(on);
    await expect(lost(on, 'INSUFFICIENT_OUTBOUND')).rejects.toThrow();
    expect(statuses(await on.wallet.snapshot())).toEqual(['uncertain']);
  });

  /**
   * What the wallet on an Umbrel says as the review comes back a minute past
   * its end, in the twelve cases that were tried with its server: whether the
   * first one had come there, whether it had started again since, and how much
   * its daemon told it. Its history then had the payments that had come.
   */
  test.each<[string, string, string, string, Activity['status']]>([
    ['had not come', 'ran on', 'all', 'QUOTE_EXPIRED', 'failed'],
    ['had not come', 'ran on', 'some', 'QUOTE_EXPIRED', 'failed'],
    ['had not come', 'ran on', 'nothing', 'QUOTE_EXPIRED', 'failed'],
    ['had not come', 'started again', 'all', 'INVALID_REVIEW', 'failed'],
    ['had not come', 'started again', 'some', 'uncertain', 'uncertain'],
    ['had not come', 'started again', 'nothing', 'uncertain', 'uncertain'],
    ['had come', 'ran on', 'all', 'completed', 'completed'],
    ['had come', 'ran on', 'some', 'completed', 'completed'],
    ['had come', 'ran on', 'nothing', 'completed', 'completed'],
    ['had come', 'started again', 'all', 'completed', 'completed'],
    ['had come', 'started again', 'some', 'uncertain', 'uncertain'],
    ['had come', 'started again', 'nothing', 'uncertain', 'uncertain'],
  ])(
    'that %s, to an app that %s and was told %s, is %s there, so it is %s here',
    async (first, _app, _told, says, end) => {
      const on = umbrel();
      await lost(on);
      on.host.send.mockImplementation(async () => {
        if (/^[A-Z]/.test(says)) throw coded(says);
        return unitsSentOf(says as SendResult['status']);
      });
      expect(statuses(await reads(on, 5 * MINUTE))).toEqual([end]);
      // A row of the history says it whatever `send` does.
      if (first === 'had come') {
        on.host.rows = [rowOf('completed', NOW + 1_000)];
        expect(statuses(await reads(on, MINUTE))).toEqual(['completed']);
      }
    },
  );

  test.each<[string, () => unknown]>([
    ...[
      'RESULT_UNCERTAIN',
      'UNAVAILABLE',
      'CONTROLLER_OFFLINE',
      'ALREADY_PAID',
      'ALREADY_SUBMITTED',
      'REVIEW_CHANGED',
      'INVALID_REQUEST',
      'A_CODE_OF_TOMORROW',
      undefined,
    ].map((code): [string, () => unknown] => [
      `a refusal with ${code ?? 'no code'}`,
      () => {
        throw coded(code);
      },
    ]),
    ['an answer without a status', () => ({ id: 'units-payment' })],
    ['no answer at all', () => null],
    ['one that is under way', () => unitsSentOf('pending')],
  ])('is not ended by %s', async (_name, says) => {
    const on = umbrel();
    await lost(on);
    on.host.send.mockImplementation(async () => says());
    expect(statuses(await reads(on, 5 * MINUTE))).toEqual(['uncertain']);
    // It is asked for again, and at most once a minute.
    expect(on.host.send.mock.calls.length).toBeGreaterThan(2);
    expect(on.host.send.mock.calls.length).toBeLessThan(6);
  });
});

describe('asking how it stands', () => {
  /** The wallet as it is: for as long as a price runs, its `send` pays. */
  function paysWhileItRuns({ host }: Umbrel) {
    const begun: string[] = [];
    host.send.mockImplementation(async review => {
      if (review.expiresAt <= host.now()) throw coded('QUOTE_EXPIRED');
      begun.push(review.id);
      return unitsSentOf('completed');
    });
    return begun;
  }

  test.each([
    ['as the Umbrel has it', 0],
    ['40 minutes ahead', 40 * MINUTE],
    ['40 minutes behind', -40 * MINUTE],
  ])(
    'never pays, with the clock of this phone %s, and is what ends it',
    async (_name, behind) => {
      const on = umbrel({ behind });
      await lost(on);
      const begun = paysWhileItRuns(on);
      // Until a minute past its end, by the Umbrel's clock, it is not asked for.
      expect(statuses(await reads(on, 2 * MINUTE))).toEqual(['uncertain']);
      expect(on.host.send).toHaveBeenCalledTimes(1);
      expect(statuses(await reads(on, 20_000))).toEqual(['failed']);
      expect(on.host.send).toHaveBeenCalledTimes(2);
      await reads(on, 10 * MINUTE);
      expect(on.host.send).toHaveBeenCalledTimes(2);
      expect(begun).toEqual([]);
    },
  );

  test('never pays when the clock of this phone is set meanwhile', async () => {
    const on = umbrel();
    await lost(on);
    const begun = paysWhileItRuns(on);
    // An hour on for the phone alone, and then two back.
    for (const hours of [1, -2]) {
      jest.setSystemTime(Date.now() + hours * 60 * MINUTE);
      on.host.behind += hours * 60 * MINUTE;
      expect(statuses(await reads(on, 30_000))).toEqual(['uncertain']);
    }
    expect(on.host.send).toHaveBeenCalledTimes(1);
    await reads(on, 2 * MINUTE);
    expect(on.host.send).toHaveBeenCalledTimes(2);
    expect(begun).toEqual([]);
  });

  test('hands over what went out, to the byte', async () => {
    const on = umbrel({ behind: 40 * MINUTE });
    const given = JSON.stringify(on.host.price());
    await lost(on);
    paysWhileItRuns(on);
    await reads(on, 3 * MINUTE);
    expect(on.host.sent).toEqual([given, given]);
  });

  test.each([undefined, null, 'soon', NaN])(
    'is never done for a price whose end is %p',
    async expiresAt => {
      const on = umbrel();
      on.host.price = () =>
        unitsReviewOf({
          expiresAt: expiresAt as number,
          paymentHash: hashOf(0),
        });
      await lost(on);
      expect(statuses(await reads(on, 10 * MINUTE))).toEqual(['uncertain']);
      expect(on.host.send).toHaveBeenCalledTimes(1);
    },
  );

  test('is never done on the word of an Umbrel that does not say its time', async () => {
    const on = umbrel();
    await lost(on);
    jest.setSystemTime(NOW + 10 * MINUTE);
    on.host.now = () => undefined as never;
    await expect(on.wallet.snapshot()).rejects.toThrow('incomplete');
    expect(on.host.send).toHaveBeenCalledTimes(1);
  });

  test('is done one at a time, whatever comes meanwhile', async () => {
    const on = umbrel();
    await lost(on);
    on.host.price = () =>
      unitsReviewOf({
        id: 'another-payment',
        expiresAt: on.host.now() + MINUTE,
        paymentHash: hashOf(1),
      });
    await lost(on);
    let answer!: (error: Error) => void;
    on.host.send.mockImplementation(
      () => new Promise((_, reject) => (answer = reject)),
    );
    expect(statuses(await reads(on, 5 * MINUTE))).toEqual(['uncertain']);
    expect(on.host.send).toHaveBeenCalledTimes(3);
    answer(coded('QUOTE_EXPIRED'));
    await settled();
    const read = await reads(on, 10_000);
    expect([statuses(read), statuses(read, 1)]).toEqual([
      ['failed'],
      ['uncertain'],
    ]);
    // The other one's turn.
    expect(on.host.send).toHaveBeenCalledTimes(4);
    expect(on.host.send.mock.lastCall![0].id).toBe('another-payment');
  });

  test('waits for the answer to the hold itself, and for the right to spend', async () => {
    let spends = true;
    const on = umbrel({ spends: () => spends });
    await on.wallet.snapshot();
    const review = await on.wallet.prepareSend({ request: INVOICE });
    let giveUp!: (error: Error) => void;
    on.host.send.mockImplementation(
      () => new Promise((_, reject) => (giveUp = reject)),
    );
    const sending = on.wallet.send(review);
    // While it is out it is the screen's to say so.
    expect(statuses(await reads(on, 3 * MINUTE))).toEqual([]);
    expect(on.host.send).toHaveBeenCalledTimes(1);
    spends = false;
    giveUp(coded('RESULT_UNCERTAIN'));
    await sending;
    expect(statuses(await reads(on, 3 * MINUTE))).toEqual(['uncertain']);
    expect(on.host.send).toHaveBeenCalledTimes(1);
  });

  test('says nothing against the history, though its answer comes late', async () => {
    const on = umbrel();
    await lost(on);
    let answer!: (error: Error) => void;
    on.host.send.mockImplementation(
      () => new Promise((_, reject) => (answer = reject)),
    );
    await reads(on, 3 * MINUTE);
    on.host.rows = [rowOf('completed', NOW)];
    await reads(on, 10_000);
    answer(coded('QUOTE_EXPIRED'));
    await settled();
    // Nor does anything ask again, though the reads after that miss it.
    on.host.rows = [];
    expect(statuses(await reads(on, 5 * MINUTE))).toEqual(['completed']);
    expect(on.host.send).toHaveBeenCalledTimes(2);
  });
});

describe('the request that such a payment holds', () => {
  /** The invoice as Send holds it from the press on. */
  const held = (activity: Activity[]) =>
    heldRequest(INVOICE, activity)?.status ?? null;
  const hold = () =>
    holdRequest(INVOICE, {
      status: 'pending',
      calling: true,
      id: 'units-payment',
    });

  test('is let go once the wallet says that it never began, and not before', async () => {
    const on = umbrel({ behind: 10 * MINUTE });
    hold();
    holdRequest(INVOICE, await lost(on));
    expect(held((await reads(on, 2 * MINUTE)).activity)).toBe('uncertain');
    on.host.send.mockRejectedValue(coded('QUOTE_EXPIRED'));
    expect(held((await reads(on, 20_000)).activity)).toBeNull();
  });

  test.each([
    ['ahead', 10 * MINUTE],
    ['behind', -10 * MINUTE],
  ])(
    'is let go by the row of this try alone, on a phone whose clock is %s',
    async (_name, behind) => {
      const on = umbrel({ behind });
      // An earlier try of the same invoice, which the wallet dates as it began.
      on.host.send.mockResolvedValueOnce(unitsSentOf('failed'));
      const review = await on.wallet.prepareSend({ request: INVOICE });
      hold();
      holdRequest(INVOICE, (await on.wallet.send(review)) as SendResult);
      on.host.rows = [rowOf('failed', on.host.now())];
      const before = await reads(on, MINUTE);
      expect(statuses(before)).toEqual(['failed']);
      hold();
      const began = on.host.now();
      holdRequest(INVOICE, await lost(on));
      // Until the wallet is read again, the history is the one of before.
      expect(held(before.activity)).toBe('uncertain');
      const read = await reads(on, MINUTE);
      expect(statuses(read)).toEqual(['uncertain']);
      expect(held(read.activity)).toBe('uncertain');
      on.host.rows = [rowOf('failed', began)];
      const { activity } = await reads(on, 10_000);
      expect(activity).toHaveLength(1);
      expect(held(activity)).toBeNull();
      expect(on.host.send).toHaveBeenCalledTimes(2);
    },
  );

  test.each([
    ['as the Umbrel has it', 0],
    ['ahead', 10 * MINUTE],
    ['behind', -10 * MINUTE],
  ])(
    'is not let go by the try before it where the wallet was not read in between, on a phone whose clock is %s',
    async (_name, behind) => {
      const on = umbrel({ behind });
      await on.wallet.snapshot();
      const review = await on.wallet.prepareSend({ request: INVOICE });
      let began = on.host.now();
      on.host.send.mockImplementationOnce(async () => {
        jest.setSystemTime(Date.now() + 1_000);
        return unitsSentOf('failed');
      });
      hold();
      holdRequest(INVOICE, (await on.wallet.send(review)) as SendResult);
      on.host.rows = [rowOf('failed', began)];
      jest.setSystemTime(Date.now() + 3_000);
      began = on.host.now();
      hold();
      holdRequest(INVOICE, await on.wallet.send(review));
      const { activity } = await on.wallet.snapshot();
      expect(activity.map(({ status }) => status)).toEqual(['uncertain']);
      expect(held(activity)).toBe('uncertain');
      // Its own row ends it.
      on.host.rows = [rowOf('failed', began)];
      expect(held((await on.wallet.snapshot()).activity)).toBeNull();
    },
  );

  test.each<SendResult['status']>(['uncertain', 'pending'])(
    'is not let go by a try from elsewhere that failed before it, on a phone whose clock is behind, when its answer is %s',
    async status => {
      const on = umbrel({ behind: -10 * MINUTE });
      on.host.rows = [rowOf('failed', on.host.now() - MINUTE)];
      // What is on the screen as it is held for, and answered.
      const { activity } = await on.wallet.snapshot();
      const review = await on.wallet.prepareSend({ request: INVOICE });
      on.host.send.mockResolvedValueOnce(unitsSentOf(status));
      hold();
      holdRequest(INVOICE, await on.wallet.send(review));
      expect(held(activity)).toBe(status);
      expect(activity[0].timestamp).toBeLessThan(Date.now());
    },
  );
});

test('it is known for as long as the app runs, to its own wallet alone', async () => {
  const on = umbrel();
  await lost(on);
  const again = umbrel({ profile: on.profile });
  expect(statuses(await again.wallet.snapshot())).toEqual(['uncertain']);
  const other = umbrel();
  other.host.rows = [activityOf('sent', 'completed')];
  await expect(other.wallet.snapshot()).resolves.toMatchObject({
    activity: other.host.rows,
  });
  // Started again it knows nothing, and says nothing of its own.
  await jest.isolateModulesAsync(async () => {
    const fresh = require('../src/services/controllerWallet');
    const wallet = fresh.controllerWallet(
      on.profile,
      { request: on.request, close: jest.fn() },
      () => true,
    );
    const read = await wallet.snapshot();
    expect(read.activity).toBe(on.host.rows);
  });
});

test('a wallet that sent nothing in units gets its snapshot as it came', async () => {
  const { host, wallet, request } = umbrel();
  host.rows = [activityOf('sent', 'completed')];
  const read = await wallet.snapshot();
  await expect(request.mock.results[0].value).resolves.toBe(read);
});
