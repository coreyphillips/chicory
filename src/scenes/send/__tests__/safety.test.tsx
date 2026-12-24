import React, { createRef } from 'react';
import { AccessibilityInfo, AppState, TextInput } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import HapticFeedback from 'react-native-haptic-feedback';
import type { Activity, SendResult, SendReview } from '@beignet/wallet-core';
import { announce } from '../../../design/announce';
import { copy } from '../../../design/copy';
import { forgetPendingHaptics } from '../../../design/haptics';
import { ExpiryRing } from '../../../glyphs/ExpiryRing';
import { SendScreen } from '../../../screens/Send';
import type { SendHandle } from '../../../screens/Send';
import {
  clearDiagnostics,
  recentDiagnostics,
} from '../../../services/diagnosticLog';
import type { WalletAdapter } from '../../../services/wallet';
import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../../../stage/heldRequests';
import { activityOf } from '../../../../test-support/fixtures';
import { enterAmount } from '../../../../test-support/keypad';
import {
  activate,
  alerts,
  field,
  find,
  holds,
  meaning,
  press,
  pressableLabels,
} from '../../../../test-support/query';
import { Amount } from '../Amount';
import {
  BROADCAST_POLL_MS,
  BROADCAST_WATCH_MS,
  HOME_AFTER_MS,
  SEND_GRACE_MS,
  SEND_HELD_MS,
} from '../model';
import { ResultMark } from '../ResultMark';
import { ReviewLines } from '../ReviewLines';
import { AmountReadout } from '../../keypad/AmountReadout';
import { stepInMs } from '../useLanding';
import { FOCUS_SETTLE_MS, forgetSafety } from '../../../motion/speech';

jest.mock('../../../design/announce', () => ({ announce: jest.fn() }));

/**
 * Send's safety states (REDESIGN.md rules 4 and 6): a held request never
 * reaches a review however it is entered, a prepare that pays nothing holds
 * nothing, and an expired quote or a stale balance is felt, said aloud and
 * logged as it starts. After each step a screen reader moves to the step's
 * primary element once the step has risen into view, ahead of anything said
 * aloud.
 */

/**
 * A request the parser reads as a payment, named `label`, so it is taken as
 * a chip and can be held. A string it cannot read is refused as it enters.
 */
const payable = (label: string) =>
  `bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?label=${label}`;

/** A payable request, named `label`, that fixes the 4,200 sats sent here. */
const priced = (label: string) =>
  `bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.000042&label=${label}`;

/**
 * A request for the same 4,200 sats to another address. A label does not
 * make another request: the held set knows a Bitcoin request by its address
 * and amount.
 */
const pricedElsewhere = (label: string) =>
  `bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.000042&label=${label}`;

const said = jest.mocked(announce);
const felt = () =>
  jest.mocked(HapticFeedback.trigger).mock.calls.map(([kind]) => kind);
const logged = () => recentDiagnostics().map(entry => entry.code);

const quote = (over: Partial<SendReview> = {}): SendReview => ({
  id: 'review-safety',
  destination: 'recipient',
  description: '',
  amountSats: 4_200,
  feeSats: 20,
  feeLabel: 'Maximum fee',
  totalSats: 4_220,
  route: 'lightning',
  expiresAt: Date.now() + 60_000,
  warnings: [],
  ...over,
});

const outcome = (status: SendResult['status']): SendResult => ({
  id: 'p-safety',
  status,
  amountSats: 4_200,
  feeSats: 20,
  message: `The payment is ${status}.`,
});

const coded = (code: string, message = `${code} said.`) =>
  Object.assign(new Error(message), { code });

type Props = Partial<React.ComponentProps<typeof SendScreen>>;

function screen(client: object, props: Props = {}) {
  return (
    <GestureHandlerRootView>
      <SendScreen
        client={client as WalletAdapter}
        onActivity={jest.fn()}
        onRefresh={jest.fn()}
        onBusy={jest.fn()}
        {...props}
      />
    </GestureHandlerRootView>
  );
}

async function draw(client: object, props: Props = {}) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(screen(client, props));
  });
  return tree;
}

/** The hold for the 4,200 sats every test here sends. */
const HOLD = copy.send.sendSats(4_200);

/**
 * Lets a step rise into view, so a screen reader lands on it and what waited
 * for the landing is said. Under fake timers the clock is moved on instead.
 */
const arrive = (fake = false) =>
  act(async () => {
    const ms = stepInMs() + 50;
    if (fake) jest.advanceTimersByTime(ms);
    else await new Promise<void>(resolve => setTimeout(resolve, ms));
  });

/**
 * Lets a step arrive and a safety message be heard: announceSafety holds one
 * until the landing is made and has had FOCUS_SETTLE_MS to settle
 * (REDESIGN.md 9).
 */
const heard = async (fake = false) => {
  await arrive(fake);
  await act(async () => {
    const ms = FOCUS_SETTLE_MS + 50;
    if (fake) jest.advanceTimersByTime(ms);
    else await new Promise<void>(resolve => setTimeout(resolve, ms));
  });
};

const type = (tree: ReactTestRenderer, text: string) =>
  act(async () => {
    field(tree, copy.send.request).props.onChangeText(text);
  });

/** The labels of the elements a screen reader was moved to, in turn. */
const focused = () =>
  jest
    .mocked(AccessibilityInfo.sendAccessibilityEvent)
    .mock.calls.filter(([, event]) => event === 'focus')
    .map(
      ([node]) =>
        (node as unknown as ReactTestInstance).props.accessibilityLabel,
    );

beforeEach(() => {
  // A safety message one test left unheard is not said in the next, a
  // request one test held does not hold the next test's, and the second
  // warning of one test's held haptic is not felt in the next.
  forgetSafety();
  forgetPendingHaptics();
  clearHeldRequests();
  said.mockClear();
  jest.mocked(HapticFeedback.trigger).mockClear();
  jest.mocked(AccessibilityInfo.sendAccessibilityEvent).mockClear();
  clearDiagnostics();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  delete (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback;
});

/**
 * Idle callbacks as React Native runs them: back to back, and back to the
 * JavaScript thread's timers only once none is left. Jest has none, and a
 * timeout stands in (motion/idle), under which a callback that keeps asking
 * for another still lets every timer fire. `idle()` runs what is queued as
 * a device would, and is false when it would never stop.
 */
function nativeIdle() {
  const queue: (() => void)[] = [];
  Object.assign(globalThis, {
    requestIdleCallback: (callback: () => void) => queue.push(callback),
  });
  return {
    idle: async () => {
      let stopped = true;
      await act(async () => {
        for (let ran = 0; queue.length > 0; ran += 1) {
          if (ran > 1_000) {
            stopped = false;
            queue.length = 0;
            return;
          }
          queue.shift()?.();
        }
      });
      return stopped;
    },
  };
}

describe('a held request', () => {
  test('typed into the well, is held as it is reviewed, and nothing is prepared', async () => {
    holdRequest(priced('typed-held'), { status: 'uncertain' });
    const prepareSend = jest.fn();
    const tree = await draw({ prepareSend });
    await type(tree, priced('typed-held').replace('bitcoin:', 'BITCOIN:'));
    // Still being typed: the well stays, so a slip can be corrected.
    expect(meaning(tree)).not.toContain(copy.send.held);
    await press(tree, copy.send.review);
    expect(prepareSend).not.toHaveBeenCalled();
    expect(meaning(tree)).toContain(copy.send.held);
    expect(pressableLabels(tree)).not.toContain(copy.send.review);
    expect(logged()).toContain('HELD');
    // Landed on its mark, and said once the landing has settled, so the
    // move does not cut it short.
    await arrive();
    expect(focused().at(-1)).toBe(copy.send.unknown);
    expect(said).not.toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
    await heard();
    expect(said).toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
    await act(async () => tree.unmount());
  });

  test('left before it is heard, is not said as it goes', async () => {
    holdRequest(payable('left-held'), { status: 'uncertain' });
    const tree = await draw({}, { initialRequest: payable('left-held') });
    expect(meaning(tree)).toContain(copy.send.held);
    expect(logged()).toContain('HELD');
    await act(async () => tree.unmount());
    await heard();
    expect(said).not.toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
  });

  test('opens from its chip to take another request, and stays held', async () => {
    holdRequest(payable('chip-held'), { status: 'pending' });
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const tree = await draw(
      { prepareSend },
      { initialRequest: payable('chip-held') },
    );
    expect(meaning(tree)).toContain(copy.send.onItsWay);
    await press(tree, copy.send.request);
    await type(tree, pricedElsewhere('another'));
    await press(tree, copy.send.review);
    expect(prepareSend).toHaveBeenCalledWith({
      request: pricedElsewhere('another'),
      amountSats: undefined,
    });
    expect(heldRequest(payable('chip-held'))).toEqual({ status: 'pending' });
    await act(async () => tree.unmount());
  });

  test('held since its review never pays: the hold lands on the held ring', async () => {
    const send = jest.fn();
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote()), send },
      { initialRequest: priced('held-late') },
    );
    await press(tree, copy.send.review);
    // Paid from elsewhere meanwhile, with its outcome unknown.
    await act(async () =>
      holdRequest(priced('held-late'), { status: 'uncertain' }),
    );
    await activate(tree, HOLD);
    expect(send).not.toHaveBeenCalled();
    expect(meaning(tree)).toContain(copy.send.held);
    await act(async () => tree.unmount());
  });
});

describe('preparing', () => {
  test('without an answer pays nothing, so it is an error to retry and holds nothing', async () => {
    const prepareSend = jest
      .fn()
      .mockRejectedValueOnce(coded('RESULT_UNCERTAIN', 'No answer came.'))
      .mockResolvedValueOnce(quote());
    const tree = await draw(
      { prepareSend },
      { initialRequest: priced('flaky') },
    );
    await press(tree, copy.send.review);
    expect(alerts(tree)).toEqual(['No answer came.']);
    expect(heldRequest(priced('flaky'))).toBeNull();
    expect(meaning(tree)).not.toContain(copy.send.held);
    await press(tree, copy.send.review);
    expect(holds(tree, HOLD)).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test('that the engine says is already out holds the request', async () => {
    const prepareSend = jest
      .fn()
      .mockRejectedValue(coded('ALREADY_SUBMITTED', 'Already submitted.'));
    const tree = await draw(
      { prepareSend },
      { initialRequest: priced('twice') },
    );
    await press(tree, copy.send.review);
    expect(heldRequest(priced('twice'))).toEqual({ status: 'uncertain' });
    expect(meaning(tree)).toContain(copy.send.held);
    expect(pressableLabels(tree)).not.toContain(copy.send.review);
    expect(recentDiagnostics()).toContainEqual(
      expect.objectContaining({
        phase: 'ui',
        code: 'ALREADY_SUBMITTED',
        message: 'Already submitted.',
      }),
    );
    await act(async () => tree.unmount());
  });
});

describe('a quote', () => {
  test('running out is said as it nears, then felt, said and logged as it goes', async () => {
    jest.useFakeTimers();
    const tree = await draw(
      {
        prepareSend: jest
          .fn()
          .mockResolvedValue(quote({ expiresAt: Date.now() + 15_000 })),
      },
      { initialRequest: priced('clock') },
    );
    await press(tree, copy.send.review);
    // The ring says nothing; the hold carries the time left, last.
    const left = () => holds(tree, HOLD)[0].props.accessibilityValue.text;
    expect(left()).toMatch(new RegExp(`${copy.send.quoteExpires(15)}$`));
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(left()).toMatch(new RegExp(`${copy.send.quoteExpires(10)}$`));
    expect(said).toHaveBeenLastCalledWith(copy.send.quoteExpires(10));
    expect(find(tree, copy.send.refreshQuote)).toBeUndefined();
    await act(async () => jest.advanceTimersByTime(10_000));
    await heard(true);
    expect(find(tree, copy.send.refreshQuote)).toBeDefined();
    expect(holds(tree, HOLD)).toEqual([]);
    expect(said).toHaveBeenLastCalledWith(copy.send.quoteExpired, {
      assertive: true,
    });
    expect(felt()).toContain('notificationWarning');
    expect(logged()).toContain('QUOTE_EXPIRED');
    // The ring stays, to retract round the refresh.
    expect(tree.root.findAllByType(ExpiryRing)).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test('past its time when the hold completes is never sent', async () => {
    const send = jest.fn();
    const expiresAt = Date.now() + 60_000;
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(quote({ expiresAt })),
        send,
      },
      { initialRequest: priced('late-hold') },
    );
    await press(tree, copy.send.review);
    jest.spyOn(Date, 'now').mockReturnValue(expiresAt + 1);
    await activate(tree, HOLD);
    expect(send).not.toHaveBeenCalled();
    expect(find(tree, copy.send.refreshQuote)).toBeDefined();
    expect(logged()).toContain('QUOTE_EXPIRED');
    await act(async () => tree.unmount());
  });

  test('is spent once the hold commits: it never runs out, offers a refresh or asks for a review again', async () => {
    jest.useFakeTimers();
    const send = jest.fn(() => new Promise<SendResult>(() => {}));
    const client = {
      prepareSend: jest
        .fn()
        .mockResolvedValue(quote({ expiresAt: Date.now() + 15_000 })),
      send,
    };
    const props = { initialRequest: priced('spent') };
    const tree = await draw(client, props);
    await press(tree, copy.send.review);
    expect(tree.root.findAllByType(ExpiryRing)).toHaveLength(1);
    await activate(tree, HOLD);
    expect(send).toHaveBeenCalledTimes(1);
    // The quote's ring goes as the hold commits, and the sum dims back.
    expect(tree.root.findAllByType(ExpiryRing)).toEqual([]);
    expect(tree.root.findByType(ReviewLines).props.spent).toBe(true);
    // Past the moment the quote would have run out, and past a balance
    // going stale, the hold is still what shows, going out.
    await act(async () => jest.advanceTimersByTime(5_000));
    await act(async () => {
      tree.update(screen(client, { ...props, disabled: true }));
    });
    await act(async () => jest.advanceTimersByTime(2_000));
    await heard(true);
    expect(find(tree, copy.send.refreshQuote)).toBeUndefined();
    expect(tree.root.findAllByType(ExpiryRing)).toEqual([]);
    const [hold] = tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityLabel === HOLD &&
        node.props.accessibilityState?.busy === true,
    );
    expect(hold).toBeDefined();
    // Its words no longer count a quote down.
    expect(hold.props.accessibilityValue.text).not.toMatch(
      copy.send.quoteExpires(0),
    );
    expect(logged()).not.toContain('QUOTE_EXPIRED');
    expect(said).not.toHaveBeenCalledWith(copy.send.quoteExpired, {
      assertive: true,
    });
    expect(said).not.toHaveBeenCalledWith(copy.send.quoteExpires(10));
    await act(async () => tree.unmount());
  });

  test('refused as it is sent is not spent: the review comes back to try again', async () => {
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(quote()),
        send: jest.fn().mockRejectedValue(coded('QUOTE_EXPIRED')),
      },
      { initialRequest: priced('refused-spent') },
    );
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    expect(find(tree, copy.send.refreshQuote)).toBeDefined();
    expect(tree.root.findByType(ReviewLines).props.spent).toBe(false);
    await act(async () => tree.unmount());
  });

  test('refreshed keeps the review on screen until the new one lands', async () => {
    let fresh!: (value: SendReview) => void;
    const prepareSend = jest
      .fn()
      .mockResolvedValueOnce(quote({ expiresAt: Date.now() - 1 }))
      .mockReturnValueOnce(
        new Promise<SendReview>(resolve => {
          fresh = resolve;
        }),
      );
    const tree = await draw(
      { prepareSend },
      { initialRequest: priced('again') },
    );
    await press(tree, copy.send.review);
    await press(tree, copy.send.refreshQuote);
    expect(tree.root.findAllByType(ReviewLines)).toHaveLength(1);
    expect(tree.root.findAllByType(ExpiryRing)).toHaveLength(1);
    await act(async () => fresh(quote()));
    expect(holds(tree, HOLD)).toHaveLength(1);
    expect(prepareSend).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });
});

describe('a payment whose call does not answer', () => {
  /**
   * `request` reviewed and held to send, under fake timers, with a call to
   * pay it that answers only when the test says. A request that names no
   * amount is paid 4,200 sats, keyed in.
   */
  async function hanging(request: string, props: Props = {}) {
    jest.useFakeTimers();
    let answer!: (result: SendResult) => void;
    let refuse!: (error: Error) => void;
    const send = jest.fn(
      () =>
        new Promise<SendResult>((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
    );
    const onBusy = jest.fn();
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const tree = await draw(
      { prepareSend, send },
      { initialRequest: request, onBusy, ...props },
    );
    if (!request.includes('amount=')) await enterAmount(tree, '4200');
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    expect(send).toHaveBeenCalledTimes(1);
    return {
      tree,
      onBusy,
      prepareSend,
      answer: (result: SendResult) => act(async () => answer(result)),
      /** Answers without a render of its own, inside the caller's act. */
      answerNow: (result: SendResult) => answer(result),
      refuse: (error: Error) => act(async () => refuse(error)),
    };
  }
  const past = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

  test('holds its request from the moment the hold commits, so it lands on the held ring from anywhere', async () => {
    const request = priced('out-now');
    const { tree, prepareSend } = await hanging(request);
    expect(heldRequest(request)).toEqual({ status: 'pending' });
    // Entered again meanwhile, from a link or a paste, it is never reviewed.
    const again = await draw({ prepareSend }, { initialRequest: request });
    expect(meaning(again)).toContain(copy.send.onItsWay);
    expect(meaning(again)).toContain(copy.send.held);
    expect(pressableLabels(again)).not.toContain(copy.send.review);
    expect(prepareSend).toHaveBeenCalledTimes(1);
    await act(async () => again.unmount());
    await act(async () => tree.unmount());
  });

  test('keeps the stage busy only for its grace, and moves to the held ring later, with the way out free', async () => {
    const { tree, onBusy } = await hanging(priced('grace'));
    jest.mocked(HapticFeedback.trigger).mockClear();
    expect(onBusy).toHaveBeenLastCalledWith(true);
    onBusy.mockClear();
    await past(SEND_GRACE_MS - 1);
    expect(onBusy).not.toHaveBeenCalledWith(false);
    // Close works from here, and nothing on the screen has changed: a
    // payment out this long is slow, not in trouble.
    await past(1);
    expect(onBusy).toHaveBeenLastCalledWith(false);
    await past(SEND_HELD_MS - SEND_GRACE_MS - 1);
    expect(tree.root.findAllByType(ReviewLines)).toHaveLength(1);
    expect(tree.root.findAllByType(ResultMark)).toEqual([]);
    expect(felt()).toEqual([]);
    expect(logged()).not.toContain('HELD');
    await past(1);
    expect(tree.root.findAllByType(ReviewLines)).toEqual([]);
    // The held ring, honey, with an orbit round it: still under way.
    const [mark] = tree.root.findAllByType(ResultMark);
    expect(mark.props.visual).toMatchObject({
      shape: 'held',
      tone: 'honey',
      orbit: true,
    });
    expect(meaning(tree)).toContain(copy.send.onItsWay);
    expect(meaning(tree)).toContain(copy.send.held);
    // Felt twice as a held payment is, logged, and said once it has landed.
    await past(300);
    expect(felt()).toEqual(['notificationWarning', 'notificationWarning']);
    expect(logged()).toContain('HELD');
    await heard(true);
    expect(said).toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
    // The history is a tap away, and nothing on the screen pays.
    expect(find(tree, copy.send.viewActivity)).toBeDefined();
    expect(holds(tree, HOLD)).toEqual([]);
    await act(async () => tree.unmount());
  });

  test.each([
    ['completed', copy.send.sent],
    ['uncertain', copy.send.unknown],
    ['failed', copy.send.failed],
  ] as const)(
    'answered %s after its grace and before its held ring, shows how it went and never the ring',
    async (status, title) => {
      const request = priced(`slow-${status}`);
      const { tree, answer } = await hanging(request);
      jest.mocked(HapticFeedback.trigger).mockClear();
      await past(SEND_HELD_MS - 1);
      await answer(outcome(status));
      expect(meaning(tree)).toContain(title);
      // The ring's own time comes and goes with the result left alone.
      await past(1);
      expect(meaning(tree)).toContain(title);
      expect(meaning(tree)).not.toContain(copy.send.held);
      expect(logged()).not.toContain('HELD');
      if (status === 'completed')
        expect(felt()).toEqual(['notificationSuccess']);
      await act(async () => tree.unmount());
    },
  );

  test('closed after its grace and before its held ring, is still held when its request comes back', async () => {
    const request = priced('closed-early');
    const first = await hanging(request);
    await past(SEND_GRACE_MS);
    await act(async () => first.tree.unmount());
    await past(SEND_HELD_MS);
    expect(heldRequest(request)).toEqual({ status: 'pending' });
    const again = await draw(
      { prepareSend: first.prepareSend },
      { initialRequest: request },
    );
    expect(meaning(again)).toContain(copy.send.held);
    expect(first.prepareSend).toHaveBeenCalledTimes(1);
    await first.answer(outcome('completed'));
    expect(meaning(again)).toContain(copy.send.sent);
    await act(async () => again.unmount());
  });

  test('moved to the held ring, is felt twice on a device too', async () => {
    // Only the first warning played there (P14): the ring's landing waited
    // on a timer, its safety message asked again at every idle moment, and
    // a device, which runs idle callbacks back to back, never got back to
    // its timers, the haptic's second beat among them.
    const device = nativeIdle();
    const { tree } = await hanging(priced('grace-device'));
    expect(await device.idle()).toBe(true);
    jest.mocked(HapticFeedback.trigger).mockClear();
    await past(SEND_HELD_MS);
    expect(await device.idle()).toBe(true);
    await past(300);
    expect(felt()).toEqual(['notificationWarning', 'notificationWarning']);
    // Landed on the ring, and heard once the landing has settled.
    await past(stepInMs());
    expect(await device.idle()).toBe(true);
    expect(focused()).toContain(copy.send.onItsWay);
    await past(FOCUS_SETTLE_MS);
    expect(await device.idle()).toBe(true);
    expect(said).toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
    await act(async () => tree.unmount());
  });

  test.each([
    ['completed', copy.send.sent],
    ['uncertain', copy.send.unknown],
    ['failed', copy.send.failed],
  ] as const)(
    'answered %s after its held ring shows, moves the ring on to how it went',
    async (status, title) => {
      const { tree, answer } = await hanging(priced(`late-${status}`));
      await past(SEND_HELD_MS);
      expect(meaning(tree)).toContain(copy.send.onItsWay);
      await answer(outcome(status));
      expect(meaning(tree)).toContain(title);
      expect(meaning(tree)).not.toContain(copy.send.held);
      await act(async () => tree.unmount());
    },
  );

  test('refused after its held ring shows, shows the payment failed and lets the request go', async () => {
    const request = priced('late-refused');
    const { tree, refuse } = await hanging(request);
    await past(SEND_HELD_MS);
    await refuse(coded('NO_ROUTE', 'No route was found.'));
    expect(meaning(tree)).toContain(copy.send.failed);
    expect(heldRequest(request)).toBeNull();
    expect(recentDiagnostics()).toContainEqual(
      expect.objectContaining({
        code: 'NO_ROUTE',
        message: 'No route was found.',
      }),
    );
    await act(async () => tree.unmount());
  });

  test.each([
    ['a request paid once', priced('resolves'), true],
    ['a request that may be paid again', payable('resolves-again'), false],
  ])(
    'completing while its held ring shows in a Send entered again, with %s, resolves the ring into the paid mark it watched, felt once, heard as sent and home on its own',
    async (_, request, once) => {
      // It cut in one frame to the mark a request paid before rests on,
      // "Already paid." (P12, 06k). A request that may be paid again, which
      // the held set lets go as it completes, dropped back to compose.
      const first = await hanging(request);
      await past(SEND_HELD_MS);
      await act(async () => first.tree.unmount());
      const onDone = jest.fn();
      const again = await draw(
        { prepareSend: first.prepareSend },
        { initialRequest: request, onDone },
      );
      expect(meaning(again)).toContain(copy.send.onItsWay);
      await heard(true);
      jest.mocked(HapticFeedback.trigger).mockClear();
      said.mockClear();
      await first.answer(outcome('completed'));
      const [mark] = again.root.findAllByType(ResultMark);
      expect(mark.props.visual).toMatchObject({
        shape: 'disc',
        resolves: true,
        returnsHome: true,
      });
      expect(mark.props.visual.resting).toBeFalsy();
      expect(meaning(again)).toContain(copy.send.sent);
      expect(meaning(again)).not.toContain(copy.send.paidAlready);
      // Only a request paid once is said to be held for good.
      expect(meaning(again).includes(copy.send.paid)).toBe(once);
      // The news its ring was waiting for, felt once.
      expect(felt()).toEqual(['notificationSuccess']);
      await arrive(true);
      expect(said).toHaveBeenCalledWith(copy.send.sent);
      expect(said).not.toHaveBeenCalledWith(copy.send.paidAlready);
      // Home a moment later, as a completed result goes.
      expect(onDone).not.toHaveBeenCalled();
      await past(HOME_AFTER_MS);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(felt()).toEqual(['notificationSuccess']);
      await act(async () => again.unmount());
    },
  );

  test('seen by the history to complete while its held ring shows, a request that may be paid again resolves the ring too', async () => {
    // The call answered that the payment was on its way, so only the
    // history can say it landed; the held set lets the request go as it
    // does, and the ring dropped back to compose.
    const request = payable('history-resolves');
    const txid = 'f'.repeat(64);
    const first = await hanging(request);
    await first.answer({ ...outcome('pending'), txid });
    await act(async () => first.tree.unmount());
    const onDone = jest.fn();
    const props = { initialRequest: request, onDone };
    const client = { prepareSend: first.prepareSend };
    const again = await draw(client, { ...props, activity: [] });
    expect(meaning(again)).toContain(copy.send.held);
    await heard(true);
    jest.mocked(HapticFeedback.trigger).mockClear();
    const done = activityOf('sent', 'completed', { rail: 'chain', txid });
    await act(async () => {
      again.update(screen(client, { ...props, activity: [done] }));
    });
    expect(heldRequest(request, [done])).toBeNull();
    const [mark] = again.root.findAllByType(ResultMark);
    expect(mark.props.visual).toMatchObject({
      shape: 'disc',
      resolves: true,
      returnsHome: true,
    });
    expect(meaning(again)).toContain(copy.send.sent);
    expect(pressableLabels(again)).not.toContain(copy.send.review);
    expect(felt()).toEqual(['notificationSuccess']);
    await past(HOME_AFTER_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
    await act(async () => again.unmount());
  });

  test('answered on its way out of several channels, then aborted, is let go in a Send entered again', async () => {
    // It stayed on its held ring until the app was started again, over a
    // payment the history showed failed (issue 193).
    const request = priced('composite-aborted');
    const first = await hanging(request);
    await first.answer({
      ...outcome('pending'),
      channelSend: { kind: 'composite', channels: 2, id: 'send-aborted' },
    });
    await act(async () => first.tree.unmount());
    const aborted = (id: string) =>
      activityOf('sent', 'failed', {
        rail: 'chain',
        id: `channel-send:${id}`,
        reference: id,
        txid: undefined,
        channelSend: { kind: 'composite', id, stage: 'ABORTED' },
      });
    const client = { prepareSend: first.prepareSend };
    const props = { initialRequest: request };
    // Another payment aborting leaves it held.
    const again = await draw(client, {
      ...props,
      activity: [aborted('send-other')],
    });
    expect(again.root.findAllByType(ResultMark)).toHaveLength(1);
    expect(pressableLabels(again)).not.toContain(copy.send.review);
    await act(async () => {
      again.update(
        screen(client, {
          ...props,
          activity: [aborted('send-other'), aborted('send-aborted')],
        }),
      );
    });
    expect(again.root.findAllByType(ResultMark)).toHaveLength(0);
    expect(pressableLabels(again)).toContain(copy.send.review);
    await act(async () => again.unmount());
  });

  test.each([
    ['a request paid once', priced('late-paid'), true],
    ['a request that may be paid again', payable('late-paid-again'), false],
  ])(
    'completing once held with %s, resolves the ring where it stands, as a Send entered again does',
    async (_, request, once) => {
      // It cut to the completed result laid out afresh, its disc 80pt
      // higher and two amounts drawn at once, with a success after the held
      // warnings (P14, 05h).
      const onDone = jest.fn();
      const { tree, answer } = await hanging(request, { onDone });
      await past(SEND_HELD_MS);
      await heard(true);
      const [ring] = tree.root.findAllByType(ResultMark);
      jest.mocked(HapticFeedback.trigger).mockClear();
      said.mockClear();
      await answer(outcome('completed'));
      // The same mark resolving where it stands, and the one amount under it.
      const [mark] = tree.root.findAllByType(ResultMark);
      expect(mark).toBe(ring);
      expect(mark.props.visual).toMatchObject({
        shape: 'disc',
        resolves: true,
        returnsHome: true,
      });
      expect(tree.root.findAllByType(Amount)).toHaveLength(1);
      expect(meaning(tree)).toContain(copy.send.sent);
      expect(meaning(tree)).not.toContain(copy.send.paidAlready);
      // Only a request paid once is said to be held for good.
      expect(meaning(tree).includes(copy.send.paid)).toBe(once);
      expect(felt()).toEqual(['notificationSuccess']);
      await arrive(true);
      expect(said).toHaveBeenCalledWith(copy.send.sent);
      expect(onDone).not.toHaveBeenCalled();
      await past(HOME_AFTER_MS);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(felt()).toEqual(['notificationSuccess']);
      await act(async () => tree.unmount());
    },
  );

  test.each([
    ['a request paid once', priced('race-paid'), true],
    ['a request that may be paid again', payable('race-paid-again'), false],
  ])(
    'completing between its time and the render of its ring, with %s, still resolves the ring',
    async (_, request, once) => {
      // The ring was known only once a render drew it, so an answer landing
      // in between found none: a request that may be paid again dropped
      // back to compose with its amount keyed and Review live, and one paid
      // once rested as paid before, with nothing felt.
      const onDone = jest.fn();
      const { tree, answerNow } = await hanging(request, { onDone });
      jest.mocked(HapticFeedback.trigger).mockClear();
      await act(async () => {
        jest.advanceTimersByTime(SEND_HELD_MS);
        answerNow(outcome('completed'));
      });
      const [mark] = tree.root.findAllByType(ResultMark);
      expect(mark.props.visual).toMatchObject({
        shape: 'disc',
        resolves: true,
        returnsHome: true,
      });
      expect(meaning(tree)).toContain(copy.send.sent);
      expect(meaning(tree)).not.toContain(copy.send.paidAlready);
      expect(meaning(tree).includes(copy.send.paid)).toBe(once);
      expect(pressableLabels(tree)).not.toContain(copy.send.review);
      await past(1_000);
      expect(felt()).toEqual(['notificationSuccess']);
      await past(HOME_AFTER_MS);
      expect(onDone).toHaveBeenCalledTimes(1);
      await act(async () => tree.unmount());
    },
  );

  test('completing within a beat of its held ring, the success takes the held haptic second warning', async () => {
    const { tree, answer } = await hanging(priced('late-soon'));
    jest.mocked(HapticFeedback.trigger).mockClear();
    await past(SEND_HELD_MS);
    await past(100);
    await answer(outcome('completed'));
    expect(felt()).toEqual(['notificationWarning']);
    await past(1_000);
    expect(felt()).toEqual(['notificationWarning', 'notificationSuccess']);
    await act(async () => tree.unmount());
  });

  test('resolved, stays once touched', async () => {
    const onDone = jest.fn();
    const { tree, answer } = await hanging(priced('late-stays'), { onDone });
    await past(SEND_HELD_MS);
    await answer(outcome('completed'));
    await act(async () => {
      tree.root
        .findAll(node => typeof node.props.onTouchStart === 'function')[0]
        .props.onTouchStart();
    });
    await past(10_000);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('a failed payment touched, paid again and resolved past its grace still goes home', async () => {
    jest.useFakeTimers();
    const onDone = jest.fn();
    let answer!: (result: SendResult) => void;
    const send = jest
      .fn()
      .mockResolvedValueOnce(outcome('failed'))
      .mockImplementationOnce(
        () => new Promise<SendResult>(resolve => (answer = resolve)),
      );
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote()), send },
      { initialRequest: priced('late-second-go'), onDone },
    );
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    await act(async () => {
      tree.root
        .findAll(node => typeof node.props.onTouchStart === 'function')[0]
        .props.onTouchStart();
    });
    await press(tree, copy.send.failed);
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    await past(SEND_HELD_MS);
    await act(async () => answer(outcome('completed')));
    expect(meaning(tree)).toContain(copy.send.sent);
    await past(HOME_AFTER_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  test('answered after Send has gone, is recorded all the same and draws nothing', async () => {
    const errors = jest.spyOn(console, 'error');
    const unknown = priced('gone-unknown');
    const first = await hanging(unknown);
    await past(SEND_HELD_MS);
    await act(async () => first.tree.unmount());
    await first.answer(outcome('uncertain'));
    expect(heldRequest(unknown)).toEqual({ status: 'uncertain' });
    expect(logged()).toContain('UNCERTAIN');

    const refused = pricedElsewhere('gone-refused');
    const second = await hanging(refused);
    await act(async () => second.tree.unmount());
    await second.refuse(coded('NO_ROUTE'));
    expect(heldRequest(refused)).toBeNull();
    expect(logged()).toContain('NO_ROUTE');
    expect(errors).not.toHaveBeenCalled();
  });

  test('answered once the screen has moved on to another request, is recorded without taking it back', async () => {
    const request = priced('moved-on');
    const { tree, answer } = await hanging(request);
    await past(SEND_HELD_MS);
    // Opened from its chip, to take another request.
    await press(tree, copy.send.request);
    await type(tree, pricedElsewhere('another'));
    await answer(outcome('uncertain'));
    expect(heldRequest(request)).toEqual({ status: 'uncertain' });
    expect(meaning(tree)).not.toContain(copy.send.unknown);
    expect(field(tree, copy.send.request).props.value).toBe(
      pricedElsewhere('another'),
    );
    await act(async () => tree.unmount());
  });
});

describe('a paid request', () => {
  /**
   * The BOLT 11 example invoice for 250,000 sats, which reads as a payment
   * and carries a payment hash the history can be matched by.
   */
  const INVOICE =
    'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';
  const HASH =
    '0001020304050607080900010203040506070809000102030405060708090102';

  /** Whether the tree shows a request paid: its mark at rest, no review. */
  function restsOnPaid(tree: ReactTestRenderer) {
    expect(meaning(tree)).toContain(copy.send.paidAlready);
    expect(pressableLabels(tree)).not.toContain(copy.send.review);
    expect(holds(tree, HOLD)).toEqual([]);
    const [mark] = tree.root.findAllByType(ResultMark);
    expect(mark.props.visual).toMatchObject({
      shape: 'disc',
      resting: true,
      returnsHome: false,
    });
  }

  test('paid here, entered again, rests on its paid mark and is never reviewed', async () => {
    jest.useFakeTimers();
    const request = priced('paid-here');
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const client = {
      prepareSend,
      send: jest.fn().mockResolvedValue(outcome('completed')),
    };
    const first = await draw(client, { initialRequest: request });
    await press(first, copy.send.review);
    await activate(first, HOLD);
    expect(meaning(first)).toContain(copy.send.sent);
    await act(async () => first.unmount());
    // The history has not been read since, so only this app knows.
    jest.mocked(HapticFeedback.trigger).mockClear();
    clearDiagnostics();
    const onDone = jest.fn();
    const again = await draw(client, {
      initialRequest: request,
      activity: [],
      onDone,
    });
    restsOnPaid(again);
    expect(prepareSend).toHaveBeenCalledTimes(1);
    // Nothing is played or felt for a payment seen before, nothing is
    // logged, the ground is not held, and it never goes home on its own.
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(felt()).toEqual([]);
    expect(logged()).toEqual([]);
    expect(onDone).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledWith(copy.send.paidAlready);
    await act(async () => again.unmount());
  });

  test('known paid by the history alone, rests on its mark with the way to that payment', async () => {
    const paid = activityOf('sent', 'completed', { paymentHash: HASH });
    const onDetail = jest.fn();
    const onActivity = jest.fn();
    const tree = await draw(
      {},
      {
        initialRequest: `lightning:${INVOICE}`,
        activity: [paid],
        onDetail,
        onActivity,
      },
    );
    restsOnPaid(tree);
    await press(tree, copy.send.viewActivity);
    expect(onDetail).toHaveBeenCalledWith(paid);
    expect(onActivity).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('rests on its paid mark however it arrives: pasted, scanned, linked or typed', async () => {
    const request = priced('paid-arrives');
    holdRequest(request, { status: 'completed' });
    // Brought by a link.
    const linked = await draw({}, { initialRequest: request });
    restsOnPaid(linked);
    await act(async () => linked.unmount());
    // Pasted.
    jest.mocked(Clipboard.getString).mockResolvedValueOnce(request);
    const pasted = await draw({});
    await press(pasted, copy.send.paste);
    restsOnPaid(pasted);
    await act(async () => pasted.unmount());
    // Scanned into an open Send.
    const handle = createRef<SendHandle>();
    const scanned = await draw({}, { ref: handle });
    await act(async () => {
      handle.current!.receive(request);
    });
    restsOnPaid(scanned);
    await act(async () => scanned.unmount());
    // Typed and left.
    const typed = await draw({});
    await type(typed, request);
    await act(async () => typed.root.findByType(TextInput).props.onBlur());
    restsOnPaid(typed);
    await act(async () => typed.unmount());
  });

  test('paid elsewhere while its review is up, the hold rests on the paid mark and pays nothing', async () => {
    const request = priced('paid-meanwhile');
    const send = jest.fn();
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote()), send },
      { initialRequest: request },
    );
    await press(tree, copy.send.review);
    await act(async () => holdRequest(request, { status: 'completed' }));
    await activate(tree, HOLD);
    expect(send).not.toHaveBeenCalled();
    restsOnPaid(tree);
    await act(async () => tree.unmount());
  });

  test('a payment that failed moved no money, so its request is offered again', async () => {
    const request = priced('failed-again');
    const client = {
      prepareSend: jest.fn().mockResolvedValue(quote()),
      send: jest.fn().mockResolvedValue(outcome('failed')),
    };
    const first = await draw(client, { initialRequest: request });
    await press(first, copy.send.review);
    await activate(first, HOLD);
    await act(async () => first.unmount());
    const again = await draw(client, { initialRequest: request });
    expect(meaning(again)).not.toContain(copy.send.paidAlready);
    await press(again, copy.send.review);
    expect(holds(again, HOLD)).toHaveLength(1);
    await act(async () => again.unmount());
  });

  test('a bare address may be paid again once its payment completes', async () => {
    const address = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
    const client = {
      prepareSend: jest.fn().mockResolvedValue(quote()),
      send: jest.fn().mockResolvedValue(outcome('completed')),
    };
    const first = await draw(client, { initialRequest: address });
    await enterAmount(first, '4200');
    await press(first, copy.send.review);
    await activate(first, HOLD);
    await act(async () => first.unmount());
    const again = await draw(client, { initialRequest: address });
    expect(meaning(again)).not.toContain(copy.send.paidAlready);
    await enterAmount(again, '4200');
    await press(again, copy.send.review);
    expect(holds(again, HOLD)).toHaveLength(1);
    await act(async () => again.unmount());
  });
});

describe('the stage', () => {
  /** When the stage was first told busy, against when `call` was made. */
  const busyBefore = (onBusy: jest.Mock, call: jest.Mock) => {
    const told = onBusy.mock.calls.findIndex(([busy]) => busy === true);
    expect(told).toBeGreaterThanOrEqual(0);
    expect(call).toHaveBeenCalled();
    return (
      onBusy.mock.invocationCallOrder[told] < call.mock.invocationCallOrder[0]
    );
  };

  test('is held busy as a review is asked for, before it goes out', async () => {
    const onBusy = jest.fn();
    const prepareSend = jest.fn(() => new Promise<SendReview>(() => {}));
    const tree = await draw(
      { prepareSend },
      { initialRequest: priced('busy-review'), onBusy },
    );
    onBusy.mockClear();
    // The review never lands, so the press is not waited on.
    await act(async () => {
      find(tree, copy.send.review)?.props.onPress();
    });
    expect(busyBefore(onBusy, prepareSend)).toBe(true);
    await act(async () => tree.unmount());
  });

  test('is let go once a slow quote outlasts its grace, and the quote still lands', async () => {
    jest.useFakeTimers();
    const onBusy = jest.fn();
    let fresh!: (value: SendReview) => void;
    const prepareSend = jest.fn(
      () =>
        new Promise<SendReview>(resolve => {
          fresh = resolve;
        }),
    );
    const tree = await draw(
      { prepareSend },
      { initialRequest: priced('slow-quote'), onBusy },
    );
    await act(async () => {
      find(tree, copy.send.review)?.props.onPress();
    });
    expect(onBusy).toHaveBeenLastCalledWith(true);
    await act(async () => jest.advanceTimersByTime(SEND_GRACE_MS));
    expect(onBusy).toHaveBeenLastCalledWith(false);
    await act(async () => fresh(quote()));
    expect(holds(tree, HOLD)).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test('is held busy the moment the hold commits, before the payment goes out', async () => {
    const onBusy = jest.fn();
    const send = jest.fn(() => new Promise<SendResult>(() => {}));
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote()), send },
      { initialRequest: priced('busy-send'), onBusy },
    );
    await press(tree, copy.send.review);
    onBusy.mockClear();
    await activate(tree, HOLD);
    expect(busyBefore(onBusy, send)).toBe(true);
    // Released as its grace runs out or as Send goes, never on the way into
    // busy.
    expect(onBusy).not.toHaveBeenCalledWith(false);
    await act(async () => tree.unmount());
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });
});

test('a balance going stale closes the gate, felt, said and logged, and a tap refreshes', async () => {
  const send = jest.fn();
  const onRefresh = jest.fn();
  const client = { prepareSend: jest.fn().mockResolvedValue(quote()), send };
  const props = { initialRequest: priced('aging'), onRefresh };
  const tree = await draw(client, props);
  await press(tree, copy.send.review);
  expect(logged()).not.toContain('STALE');
  await arrive();
  jest.mocked(AccessibilityInfo.sendAccessibilityEvent).mockClear();
  await act(async () => {
    tree.update(screen(client, { ...props, disabled: true }));
  });
  expect(felt()).toContain('notificationWarning');
  expect(logged()).toContain('STALE');
  // The hold is gone; what is left under its label only refreshes, and a
  // screen reader lands on it before it hears why.
  expect(holds(tree, HOLD)).toEqual([]);
  await arrive();
  expect(focused()).toEqual([HOLD]);
  expect(said).not.toHaveBeenCalledWith(copy.send.stale, { assertive: true });
  await heard();
  expect(said).toHaveBeenCalledWith(copy.send.stale, { assertive: true });
  await press(tree, copy.send.sendSats(4_200));
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  // Fresh again, the hold is back, and a screen reader lands on the amount
  // above it rather than on the hold itself.
  await act(async () => {
    tree.update(screen(client, { ...props, disabled: false }));
  });
  await arrive();
  expect(holds(tree, HOLD)).toHaveLength(1);
  expect(focused().at(-1)).toBe(copy.amount.spoken(4_200));
  await act(async () => tree.unmount());
});

test('a balance fresh again before its staleness is heard is not said stale', async () => {
  const client = { prepareSend: jest.fn().mockResolvedValue(quote()) };
  const props = { initialRequest: priced('blip') };
  const tree = await draw(client, props);
  await press(tree, copy.send.review);
  await arrive();
  await act(async () => {
    tree.update(screen(client, { ...props, disabled: true }));
  });
  // Felt and logged at once, as the gate closes.
  expect(felt()).toContain('notificationWarning');
  expect(logged()).toContain('STALE');
  await act(async () => {
    tree.update(screen(client, { ...props, disabled: false }));
  });
  await heard();
  expect(said).not.toHaveBeenCalledWith(copy.send.stale, { assertive: true });
  await act(async () => tree.unmount());
});

describe('a screen reader', () => {
  test('hears what the empty well takes, which it once showed', async () => {
    const tree = await draw({});
    const well = () => tree.root.findByType(TextInput);
    expect(well().props.accessibilityHint).toBe(copy.send.requestEmpty);
    expect(well().props.placeholder).toBeUndefined();
    await type(tree, 'lnbc-typing');
    expect(well().props.accessibilityHint).toBeUndefined();
    await act(async () => tree.unmount());
  });

  test('lands on the amount a review is for as it arrives, never on the hold, once in view', async () => {
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote()) },
      { initialRequest: priced('focus') },
    );
    await press(tree, copy.send.review);
    // Still rising into view: nothing is moved yet.
    expect(focused()).toEqual([]);
    await arrive();
    expect(focused()).toEqual([copy.amount.spoken(4_200)]);
    await act(async () => tree.unmount());
  });

  test('hears the whole review from the hold, warnings included, before one action pays', async () => {
    const warning = 'Paid as direct funding. Completes after one confirmation.';
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(
          quote({
            feeSats: 900,
            totalSats: 5_100,
            estimatedFeeSats: 300,
            warnings: [warning],
          }),
        ),
      },
      { initialRequest: priced('words') },
    );
    await press(tree, copy.send.review);
    const [hold] = holds(tree, HOLD);
    expect(hold.props.accessibilityValue.text).toBe(
      [
        `${copy.send.totalAtMost} ${copy.amount.spoken(5_100)}.`,
        `Maximum fee ${copy.amount.spoken(900)}.`,
        `${copy.send.expectedFee} ${copy.send.about(300)}.`,
        warning,
        copy.send.quoteExpires(60),
      ].join(' '),
    );
    // A double tap commits it on iOS as the action does on Android.
    expect(typeof hold.props.onAccessibilityTap).toBe('function');
    await act(async () => tree.unmount());
  });

  test('lands on the refresh as a quote runs out, then hears it has', async () => {
    jest.useFakeTimers();
    const expiresAt = Date.now() + 5_000;
    const tree = await draw(
      { prepareSend: jest.fn().mockResolvedValue(quote({ expiresAt })) },
      { initialRequest: priced('focus-expiry') },
    );
    await press(tree, copy.send.review);
    await arrive(true);
    // To the moment it runs out, and not past it.
    await act(async () => jest.advanceTimersByTime(expiresAt - Date.now()));
    expect(find(tree, copy.send.refreshQuote)).toBeDefined();
    expect(said).not.toHaveBeenCalledWith(copy.send.quoteExpired, {
      assertive: true,
    });
    await arrive(true);
    expect(focused().at(-1)).toBe(copy.send.refreshQuote);
    expect(said).not.toHaveBeenCalledWith(copy.send.quoteExpired, {
      assertive: true,
    });
    await heard(true);
    expect(said).toHaveBeenLastCalledWith(copy.send.quoteExpired, {
      assertive: true,
    });
    await act(async () => tree.unmount());
  });

  test('lands on the amount back in compose, from an edit and from a retry', async () => {
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(quote()),
        send: jest.fn().mockResolvedValue(outcome('failed')),
      },
      { initialRequest: priced('focus-back') },
    );
    await press(tree, copy.send.review);
    await press(tree, copy.send.edit);
    await arrive();
    expect(focused().at(-1)).toBe(copy.amount.field);
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    await arrive();
    expect(focused().at(-1)).toBe(copy.send.failed);
    await press(tree, copy.send.failed);
    await arrive();
    expect(focused().at(-1)).toBe(copy.amount.field);
    await act(async () => tree.unmount());
  });

  test('moves to an unknown result before it is told, so the telling is heard whole', async () => {
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(quote()),
        send: jest.fn().mockResolvedValue(outcome('uncertain')),
      },
      { initialRequest: priced('focus-unknown') },
    );
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    await arrive();
    expect(focused().at(-1)).toBe(copy.send.unknown);
    expect(said).not.toHaveBeenCalledWith(copy.send.heldAnnouncement, {
      assertive: true,
    });
    await heard();
    const [moved] = jest
      .mocked(AccessibilityInfo.sendAccessibilityEvent)
      .mock.invocationCallOrder.slice(-1);
    const told = said.mock.calls.findIndex(
      ([text]) => text === copy.send.heldAnnouncement,
    );
    expect(said.mock.calls[told][1]).toEqual({ assertive: true });
    expect(said.mock.invocationCallOrder[told]).toBeGreaterThan(moved);
    await act(async () => tree.unmount());
  });
});

describe('a completed payment', () => {
  /** A payment that completes, under fake timers, with `onDone` to watch. */
  async function completed(props: Props = {}) {
    jest.useFakeTimers();
    const onDone = jest.fn();
    const tree = await draw(
      {
        prepareSend: jest.fn().mockResolvedValue(quote()),
        send: jest.fn().mockResolvedValue(outcome('completed')),
      },
      { initialRequest: priced('home'), onDone, ...props },
    );
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    expect(meaning(tree)).toContain(copy.send.sent);
    return { tree, onDone };
  }
  const later = () => act(async () => jest.advanceTimersByTime(10_000));

  test('stays while a screen reader is running, which reaches it a swipe at a time', async () => {
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValueOnce(true);
    const { tree, onDone } = await completed();
    await later();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('stays once a screen reader is turned on while it waits', async () => {
    const { tree, onDone } = await completed();
    const [turned] = jest
      .mocked(AccessibilityInfo.addEventListener)
      .mock.calls.filter(([event]) => event === 'screenReaderChanged')
      .map(([, listener]) => listener as (on: boolean) => void)
      .slice(-1);
    await act(async () => turned(true));
    await later();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('stays once anything in it takes focus', async () => {
    const { tree, onDone } = await completed();
    await act(async () => {
      tree.root
        .findAll(node => typeof node.props.onFocus === 'function')[0]
        .props.onFocus();
    });
    await later();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('otherwise goes home on its own', async () => {
    const { tree, onDone } = await completed();
    await later();
    expect(onDone).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });
});

describe('a payment broadcast on chain', () => {
  const txid = 'c'.repeat(64);
  // The history is read on a payment's account only while the app is in
  // front, as the wallet's own poll is.
  const state = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  beforeEach(() => {
    AppState.currentState = 'active';
  });
  afterEach(() => {
    if (state) Object.defineProperty(AppState, 'currentState', state);
  });
  /**
   * `request` reviewed as `review` says and held to send, under fake timers,
   * with a call to pay it that answers when the test says, and `onDone` and
   * `onRefresh` to watch. `read` draws the screen again with the history a
   * fresh read brings. What the hold itself felt and said is forgotten, so
   * only the answer counts.
   */
  async function sent(
    request: string,
    review: Partial<SendReview>,
    props: Props = {},
  ) {
    jest.useFakeTimers();
    let answer!: (result: SendResult) => void;
    const send = jest.fn(
      () => new Promise<SendResult>(resolve => (answer = resolve)),
    );
    const onDone = jest.fn();
    const onRefresh = jest.fn();
    const client = {
      prepareSend: jest.fn().mockResolvedValue(quote(review)),
      send,
    };
    const base = { initialRequest: request, onDone, onRefresh, ...props };
    const tree = await draw(client, base);
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    expect(send).toHaveBeenCalledTimes(1);
    jest.mocked(HapticFeedback.trigger).mockClear();
    said.mockClear();
    return {
      tree,
      onDone,
      onRefresh,
      answer: (result: SendResult) => act(async () => answer(result)),
      read: (activity: Activity[]) =>
        act(async () => tree.update(screen(client, { ...base, activity }))),
    };
  }
  const past = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
  const markOf = (tree: ReactTestRenderer) =>
    tree.root.findAllByType(ResultMark)[0].props.visual;

  test.each([
    ['a splice-out', priced('splice-out'), {}],
    [
      'a direct funding',
      priced('direct-funding'),
      { method: 'direct-funding' as const },
    ],
  ])(
    '%s answered pending with its transaction rests on the done disc with a clock, felt softly, heard as confirming, and goes home on its own',
    async (_, request, method) => {
      // It stayed on the orbit, "Payment on its way.", until closed by hand:
      // the splice confirms in blocks, which nobody waits on this screen
      // for (issue 91).
      const { tree, onDone, answer } = await sent(request, {
        route: 'bitcoin',
        ...method,
      });
      await answer({ ...outcome('pending'), txid });
      expect(markOf(tree)).toMatchObject({
        shape: 'disc',
        glyph: 'clock',
        title: copy.send.confirming,
        returnsHome: true,
      });
      expect(meaning(tree)).toContain(copy.send.confirming);
      expect(meaning(tree)).not.toContain(copy.send.onItsWay);
      expect(meaning(tree)).not.toContain(copy.send.held);
      expect(find(tree, copy.send.viewActivity)).toBeDefined();
      // Not landed, so not felt as a success, and said by its own name.
      expect(felt()).toEqual(['soft']);
      await arrive(true);
      expect(said).toHaveBeenCalledWith(copy.send.confirming);
      expect(said).not.toHaveBeenCalledWith(copy.send.sent);
      // Home a moment later, as a completed result goes.
      expect(onDone).not.toHaveBeenCalled();
      await past(HOME_AFTER_MS);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(felt()).toEqual(['soft']);
      await act(async () => tree.unmount());
    },
  );

  test('stays once touched', async () => {
    const { tree, onDone, answer } = await sent(priced('splice-touched'), {
      route: 'bitcoin',
    });
    await answer({ ...outcome('pending'), txid });
    await act(async () => {
      tree.root
        .findAll(node => typeof node.props.onTouchStart === 'function')[0]
        .props.onTouchStart();
    });
    await past(10_000);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('stays while a screen reader is running', async () => {
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValueOnce(true);
    const { tree, onDone, answer } = await sent(priced('splice-reader'), {
      route: 'bitcoin',
    });
    await answer({ ...outcome('pending'), txid });
    await past(10_000);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('a Lightning payment still in flight keeps the orbit, and never goes home on its own', async () => {
    const { tree, onDone, onRefresh, answer } = await sent(
      priced('flying-lightning'),
      { route: 'lightning' },
    );
    await answer({ ...outcome('pending'), paymentHash: 'd'.repeat(64) });
    expect(markOf(tree)).toMatchObject({
      shape: 'orbit',
      glyph: 'send',
      title: copy.send.onItsWay,
      returnsHome: false,
    });
    expect(meaning(tree)).not.toContain(copy.send.confirming);
    expect(meaning(tree)).not.toContain(copy.send.broadcasting);
    expect(felt()).toEqual(['soft']);
    await arrive(true);
    expect(said).toHaveBeenCalledWith(copy.send.onItsWay);
    // Nothing on chain to follow, so the history is not read on its account.
    expect(onRefresh).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i++) await past(BROADCAST_POLL_MS);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test.each([
    ['in flight', 'pending', 'soft'],
    ['of unknown outcome', 'uncertain', 'notificationWarning'],
  ] as const)(
    'a Lightning payment %s is followed in the history: paid, it resolves into the sent disc and goes home',
    async (_, status, came) => {
      const paymentHash = 'd'.repeat(64);
      const { tree, onDone, answer, read } = await sent(
        priced(`followed-${status}`),
        { route: 'lightning' },
      );
      await answer({ ...outcome(status), paymentHash });
      expect(markOf(tree).returnsHome).toBe(false);
      const row = (over: Partial<Activity>) =>
        activityOf('sent', 'pending', {
          id: 'ln-row',
          paymentHash,
          timestamp: Date.now(),
          ...over,
        });
      await read([row({})]);
      expect(markOf(tree).returnsHome).toBe(false);
      // An older attempt at the same invoice that failed is not this one.
      await read([row({ status: 'failed', timestamp: Date.now() - 60_000 })]);
      expect(markOf(tree).shape).not.toBe('broken');
      await read([row({ status: 'completed' })]);
      expect(markOf(tree)).toMatchObject({
        shape: 'disc',
        glyph: 'check',
        title: copy.send.sent,
        resolves: true,
      });
      expect(felt()[0]).toBe(came);
      // A later read that leaves the row out changes nothing back.
      await read([]);
      expect(markOf(tree)).toMatchObject({ shape: 'disc' });
      await past(HOME_AFTER_MS);
      expect(onDone).toHaveBeenCalledTimes(1);
      await act(async () => tree.unmount());
    },
  );

  test('a payment that ran out of time shows what it came to once it is paid', async () => {
    const paymentHash = 'f'.repeat(64);
    const { tree, answer, read } = await sent(priced('settles-later'), {
      route: 'lightning',
    });
    // The least the recipient gets, and the most the fee can be.
    await answer({
      ...outcome('uncertain'),
      paymentHash,
      amountSats: 9_950,
      feeSats: 50,
      feeEstimated: true,
    });
    const shown = () => ({
      sats: tree.root.findAllByType(Amount)[0].props.sats,
      fee: tree.root.findAll(
        node =>
          node.props.accessibilityLabel === copy.send.feePaid &&
          node.props.accessibilityValue?.text === copy.amount.spoken(3),
      ).length,
    });
    expect(shown()).toEqual({ sats: 9_950, fee: 0 });
    await read([
      activityOf('sent', 'completed', {
        id: `payment:${paymentHash}`,
        paymentHash,
        amountSats: 9_997,
        feeSats: 3,
        timestamp: Date.now(),
      }),
    ]);
    expect(shown().sats).toBe(9_997);
    expect(shown().fee).toBeGreaterThan(0);
    // And goes on showing it after a read that leaves the row out.
    await read([]);
    expect(shown().sats).toBe(9_997);
    await act(async () => tree.unmount());
  });

  test('a payment the engine had already taken is followed by its invoice', async () => {
    const invoice =
      'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';
    const paymentHash =
      '0001020304050607080900010203040506070809000102030405060708090102';
    jest.useFakeTimers();
    const client = {
      prepareSend: jest.fn().mockResolvedValue(quote({ route: 'lightning' })),
      send: jest
        .fn()
        .mockRejectedValue(coded('ALREADY_SUBMITTED', 'Already submitted.')),
    };
    const tree = await draw(client, { initialRequest: invoice });
    await press(tree, copy.send.review);
    await activate(tree, HOLD);
    expect(markOf(tree).title).toBe(copy.send.unknown);
    // The history names the payment by its invoice, not by this submission.
    await act(async () =>
      tree.update(
        screen(client, {
          initialRequest: invoice,
          activity: [
            activityOf('sent', 'completed', {
              id: `payment:${paymentHash}`,
              paymentHash,
              timestamp: Date.now(),
            }),
          ],
        }),
      ),
    );
    expect(markOf(tree)).toMatchObject({
      shape: 'disc',
      glyph: 'check',
      title: copy.send.sent,
    });
    await act(async () => tree.unmount());
  });

  test('a Lightning payment in flight that fails says so, and stays', async () => {
    const paymentHash = 'e'.repeat(64);
    const { tree, onDone, answer, read } = await sent(priced('fails-later'), {
      route: 'lightning',
    });
    await answer({ ...outcome('pending'), paymentHash });
    await read([
      activityOf('sent', 'failed', {
        id: 'ln-row',
        paymentHash,
        timestamp: Date.now(),
      }),
    ]);
    expect(markOf(tree)).toMatchObject({ shape: 'broken' });
    expect(logged()).toContain('FAILED');
    await past(10_000);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test("a failure is said without the engine's code, which the log keeps", async () => {
    const { tree, answer } = await sent(priced('coded-failure'), {
      route: 'lightning',
    });
    await answer({
      ...outcome('failed'),
      message: '[NO_ROUTE] No path to the recipient.',
    });
    await arrive(true);
    expect(said).toHaveBeenCalledWith(
      `${copy.send.failed} No path to the recipient.`,
      expect.anything(),
    );
    expect(meaning(tree)).not.toContain('[NO_ROUTE]');
    expect(recentDiagnostics().map(entry => entry.message)).toContain(
      '[NO_ROUTE] No path to the recipient.',
    );
    await act(async () => tree.unmount());
  });

  test('a payment that lands while the app is away waits on its result for the return', async () => {
    const heardBy: ((next: string) => void)[] = [];
    const add = AppState.addEventListener;
    AppState.addEventListener = ((_type: string, listener: never) => {
      heardBy.push(listener);
      return { remove: () => {} };
    }) as never;
    const was = AppState.currentState;
    const go = (next: 'active' | 'background') =>
      act(async () => {
        AppState.currentState = next;
        heardBy.forEach(listener => listener(next));
      });
    AppState.currentState = 'active';
    const { tree, onDone, answer } = await sent(priced('while-away'), {
      route: 'lightning',
    });
    await go('background');
    await answer(outcome('completed'));
    await past(60_000);
    expect(onDone).not.toHaveBeenCalled();
    await go('active');
    expect(markOf(tree)).toMatchObject({ title: copy.send.sent });
    await past(HOME_AFTER_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
    AppState.currentState = was;
    AppState.addEventListener = add;
  });

  /** The row the history keeps for the payment these tests send. */
  const rowOf = (over: Partial<Activity> = {}) =>
    activityOf('sent', 'pending', {
      rail: 'chain',
      id: 'submission:p-safety',
      // Named only once the chain has it.
      txid: undefined,
      ...over,
    });

  test.each([
    ['a splice-out', 'chain', {}],
    ['a direct funding', 'fund', { method: 'direct-funding' as const }],
  ] as const)(
    '%s answered without its transaction orbits its rail, then resolves into the confirming disc once the history names it, and goes home',
    async (_, rail, method) => {
      // The engine answers a splice-out as the splice starts, before its
      // transaction exists; the screen sat on "Payment on its way." until
      // closed by hand, though the payment had gone out.
      const { tree, onDone, onRefresh, answer, read } = await sent(
        priced(`broadcasting-${rail}`),
        { route: 'bitcoin', ...method },
      );
      await answer(outcome('pending'));
      expect(markOf(tree)).toMatchObject({
        shape: 'orbit',
        glyph: rail,
        title: copy.send.broadcasting,
        returnsHome: false,
      });
      expect(meaning(tree)).toContain(copy.send.broadcasting);
      expect(meaning(tree)).not.toContain(copy.send.onItsWay);
      expect(meaning(tree)).not.toContain(copy.send.reference);
      expect(felt()).toEqual(['soft']);
      await arrive(true);
      expect(said).toHaveBeenCalledWith(copy.send.broadcasting);
      // The answer is followed by a read, and another each few seconds.
      expect(onRefresh).toHaveBeenCalledTimes(1);
      await past(BROADCAST_POLL_MS);
      expect(onRefresh).toHaveBeenCalledTimes(2);
      await past(BROADCAST_POLL_MS);
      expect(onRefresh).toHaveBeenCalledTimes(3);
      expect(onDone).not.toHaveBeenCalled();
      // A read that shows the row with nothing named yet changes nothing.
      await read([rowOf()]);
      expect(markOf(tree)).toMatchObject({ shape: 'orbit' });
      expect(felt()).toEqual(['soft']);
      // The history names the transaction: the orbit resolves where it
      // stands into the disc with a clock, the transaction shows as its
      // reference, and the news is felt and heard once.
      said.mockClear();
      await read([rowOf({ txid })]);
      expect(markOf(tree)).toMatchObject({
        shape: 'disc',
        glyph: 'clock',
        title: copy.send.confirming,
        returnsHome: true,
        resolves: true,
      });
      expect(meaning(tree)).toContain(copy.send.confirming);
      expect(meaning(tree)).toContain(txid);
      expect(felt()).toEqual(['soft', 'notificationSuccess']);
      expect(said).toHaveBeenCalledWith(copy.send.confirming);
      // Home a moment later, as a completed result goes.
      const reads = onRefresh.mock.calls.length;
      await past(HOME_AFTER_MS - 1);
      expect(onDone).not.toHaveBeenCalled();
      await past(1);
      expect(onDone).toHaveBeenCalledTimes(1);
      // And the history is read no more on its account.
      await past(BROADCAST_POLL_MS * 2);
      expect(onRefresh).toHaveBeenCalledTimes(reads);
      await act(async () => tree.unmount());
    },
  );

  test('a read that leaves the row out keeps the disc, and plays nothing again', async () => {
    const { tree, answer, read } = await sent(priced('broadcast-dropped'), {
      route: 'bitcoin',
    });
    await answer(outcome('pending'));
    await read([rowOf({ txid })]);
    expect(markOf(tree)).toMatchObject({ shape: 'disc', glyph: 'clock' });
    said.mockClear();
    // The wallet keeps only completed rows a read leaves out.
    await read([]);
    expect(markOf(tree)).toMatchObject({ shape: 'disc', glyph: 'clock' });
    expect(meaning(tree)).toContain(txid);
    await read([rowOf({ txid })]);
    expect(felt()).toEqual(['soft', 'notificationSuccess']);
    expect(said).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('touched while its orbit runs, it still goes home once broadcast', async () => {
    const { tree, onDone, answer, read } = await sent(
      priced('broadcast-touched'),
      { route: 'bitcoin' },
    );
    await answer(outcome('pending'));
    await act(async () => {
      for (const node of tree.root.findAll(
        candidate => typeof candidate.props.onTouchStart === 'function',
      ))
        node.props.onTouchStart();
    });
    await read([rowOf({ txid })]);
    await past(HOME_AFTER_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  test('the history showing it failed first moves the orbit to the failure, which returns to the payment', async () => {
    const { tree, onDone, answer, read } = await sent(
      priced('broadcast-failed'),
      { route: 'bitcoin' },
    );
    await answer(outcome('pending'));
    await arrive(true);
    said.mockClear();
    await read([rowOf({ status: 'failed' })]);
    expect(markOf(tree)).toMatchObject({
      shape: 'broken',
      title: copy.send.failed,
    });
    // The answer said it was submitted, which it no longer speaks for.
    expect(meaning(tree)).toContain(copy.send.notSent);
    expect(meaning(tree)).not.toContain(outcome('pending').message);
    expect(felt()).toEqual(['soft', 'notificationError']);
    expect(said).toHaveBeenCalledWith(
      `${copy.send.failed} ${copy.send.notSent}`,
      { assertive: true },
    );
    expect(logged()).toContain('FAILED');
    await past(HOME_AFTER_MS * 2);
    expect(onDone).not.toHaveBeenCalled();
    // Nothing moved, so a tap goes back to the payment.
    await press(tree, copy.send.failed);
    expect(tree.root.findAllByType(ResultMark)).toHaveLength(0);
    expect(find(tree, copy.send.review)).toBeDefined();
    await act(async () => tree.unmount());
  });

  test('a payment out of several channels is followed by the engine record of it, and aborted, lets its request go', async () => {
    // The history shows one under the engine's record, not this app's
    // submission: the orbit ran on over a payment the history showed
    // aborted, and its request stayed held (issue 193).
    const request = priced('broadcast-composite');
    const { tree, answer, read } = await sent(request, { route: 'bitcoin' });
    await answer({
      ...outcome('pending'),
      channelSend: { kind: 'composite', channels: 2, id: 'send-safety' },
    });
    const record = (id: string, stage: 'COMMITTED' | 'ABORTED') =>
      rowOf({
        id: `channel-send:${id}`,
        reference: id,
        txid,
        status: stage === 'ABORTED' ? 'failed' : 'pending',
        channelSend: { kind: 'composite', id, stage },
      });
    // Another payment out of several channels says nothing about this one.
    const stranger = record('send-other', 'ABORTED');
    await read([stranger, record('send-safety', 'COMMITTED')]);
    expect(markOf(tree)).toMatchObject({
      shape: 'orbit',
      title: copy.send.broadcasting,
    });
    expect(heldRequest(request, [stranger])).toEqual({ status: 'pending' });
    await read([stranger, record('send-safety', 'ABORTED')]);
    expect(markOf(tree)).toMatchObject({
      shape: 'broken',
      title: copy.send.failed,
    });
    // Nothing moved, so a tap goes back to the payment, held no longer.
    await press(tree, copy.send.failed);
    expect(tree.root.findAllByType(ResultMark)).toHaveLength(0);
    expect(find(tree, copy.send.review)).toBeDefined();
    await act(async () => tree.unmount());
  });

  test('the history showing it unknown first moves the orbit to the held ring', async () => {
    const { tree, onDone, answer, read } = await sent(
      priced('broadcast-unknown'),
      { route: 'bitcoin' },
    );
    await answer(outcome('pending'));
    await read([rowOf({ status: 'uncertain' })]);
    expect(markOf(tree)).toMatchObject({
      shape: 'held',
      title: copy.send.unknown,
    });
    expect(meaning(tree)).toContain(copy.send.checkActivity);
    expect(felt()[0]).toBe('soft');
    expect(felt()).toContain('notificationWarning');
    expect(logged()).toContain('UNCERTAIN');
    await past(HOME_AFTER_MS * 2);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('the history is read on its account for a minute at most', async () => {
    const { tree, onRefresh, answer } = await sent(priced('broadcast-slow'), {
      route: 'bitcoin',
    });
    await answer(outcome('pending'));
    for (let at = 0; at < BROADCAST_WATCH_MS; at += BROADCAST_POLL_MS)
      await past(BROADCAST_POLL_MS);
    const reads = onRefresh.mock.calls.length;
    expect(reads).toBeGreaterThan(10);
    for (let i = 0; i < 10; i++) await past(BROADCAST_POLL_MS);
    expect(onRefresh).toHaveBeenCalledTimes(reads);
    // Still going out as far as anyone has said, so still orbiting.
    expect(markOf(tree)).toMatchObject({ shape: 'orbit', glyph: 'chain' });
    await act(async () => tree.unmount());
  });
});

test('a failed payment touched and paid again still goes home once it completes', async () => {
  jest.useFakeTimers();
  const onDone = jest.fn();
  const send = jest
    .fn()
    .mockResolvedValueOnce(outcome('failed'))
    .mockResolvedValueOnce(outcome('completed'));
  const tree = await draw(
    { prepareSend: jest.fn().mockResolvedValue(quote()), send },
    { initialRequest: priced('second-go'), onDone },
  );
  await press(tree, copy.send.review);
  await activate(tree, HOLD);
  await act(async () => {
    tree.root
      .findAll(node => typeof node.props.onTouchStart === 'function')[0]
      .props.onTouchStart();
  });
  await press(tree, copy.send.failed);
  await press(tree, copy.send.review);
  await activate(tree, HOLD);
  expect(meaning(tree)).toContain(copy.send.sent);
  await act(async () => jest.advanceTimersByTime(2_200));
  expect(onDone).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
});

describe('while the wallet opens on its last figures', () => {
  test('closing with the live read cancels a queued review without holding the stage', async () => {
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const onBusy = jest.fn();
    const client = { prepareSend };
    const request = priced('queued-close');
    const tree = await draw(client, {
      initialRequest: request,
      opening: true,
      onBusy,
    });
    await press(tree, copy.send.review);
    onBusy.mockClear();
    await act(async () =>
      tree.update(
        screen(client, {
          initialRequest: request,
          leaving: true,
          onBusy,
        }),
      ),
    );
    expect(prepareSend).not.toHaveBeenCalled();
    expect(onBusy).not.toHaveBeenCalledWith(true);
    await act(async () => tree.unmount());
  });

  test('a queued review keeps its request and amount unchanged while it waits', async () => {
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const client = { prepareSend };
    const request = payable('queued-edit');
    const tree = await draw(client, { initialRequest: request, opening: true });
    await press(tree, copy.send.request);
    await enterAmount(tree, '1000');
    await press(tree, copy.send.review);
    // Editing the request down to an incomplete value while queued used to
    // make the live read submit that unfinished value without another tap.
    const requestField = tree.root.findByType(TextInput);
    expect(requestField.props.editable).toBe(false);
    expect(requestField.props.onChangeText).toBeUndefined();
    expect(tree.root.findByType(AmountReadout).props.busy).toBe(true);
    await act(async () =>
      tree.update(screen(client, { initialRequest: request })),
    );
    expect(prepareSend).toHaveBeenCalledTimes(1);
    expect(prepareSend).toHaveBeenCalledWith({ request, amountSats: 1000 });
    await act(async () => tree.unmount());
  });

  test.each([false, true])(
    'a replacement request cancels a queued review, including with the live read (%s)',
    async sameRead => {
      const prepareSend = jest.fn().mockResolvedValue(quote());
      const client = { prepareSend };
      const tree = await draw(client, {
        initialRequest: priced('queued-original'),
        opening: true,
      });
      await press(tree, copy.send.review);
      const replacement = pricedElsewhere('queued-replacement');
      await act(async () =>
        tree.update(
          screen(client, {
            initialRequest: replacement,
            opening: !sameRead,
          }),
        ),
      );
      if (!sameRead)
        await act(async () =>
          tree.update(screen(client, { initialRequest: replacement })),
        );
      expect(prepareSend).not.toHaveBeenCalled();
      await press(tree, copy.send.review);
      expect(prepareSend).toHaveBeenCalledTimes(1);
      expect(prepareSend).toHaveBeenCalledWith({
        request: replacement,
        amountSats: undefined,
      });
      await act(async () => tree.unmount());
    },
  );

  test('a review asked for waits for the live read, then is prepared', async () => {
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const send = jest.fn();
    const client = { prepareSend, send };
    const tree = await draw(client, {
      initialRequest: priced('opening'),
      opening: true,
    });
    await press(tree, copy.send.review);
    // Nothing is asked of the engine yet, nothing is refused, and the old
    // balance is not warned about: the review waits.
    expect(prepareSend).not.toHaveBeenCalled();
    expect(pressableLabels(tree)).not.toContain(copy.send.review);
    expect(meaning(tree)).not.toContain(copy.send.stale);
    // The live read lands.
    await act(async () =>
      tree.update(screen(client, { initialRequest: priced('opening') })),
    );
    expect(prepareSend).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('one still too old once the wallet opens asks for a refresh, as the gate does', async () => {
    const prepareSend = jest.fn().mockResolvedValue(quote());
    const refresh = jest.fn();
    const client = { prepareSend };
    const tree = await draw(client, {
      initialRequest: priced('opening-old'),
      opening: true,
      onRefresh: refresh,
    });
    await press(tree, copy.send.review);
    await act(async () =>
      tree.update(
        screen(client, {
          initialRequest: priced('opening-old'),
          onRefresh: refresh,
          disabled: true,
        }),
      ),
    );
    expect(prepareSend).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });
});
