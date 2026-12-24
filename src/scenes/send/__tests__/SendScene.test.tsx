import React from 'react';
import { AccessibilityInfo, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { DemoWalletClient } from '@beignet/wallet-core';
import type {
  Activity,
  SendReview,
  WalletSnapshot,
  SendResult,
} from '@beignet/wallet-core';
import { copy } from '../../../design/copy';
import { haptics } from '../../../design/haptics';
import { Odometer } from '../../../glyphs/Odometer';
import { forgetSafety } from '../../../motion/speech';
import { durations } from '../../../motion/tokens';
import { SendScreen } from '../../../screens/Send';
import {
  AUTO_PAY_OFF,
  setAutoPayPreference,
} from '../../../services/autoPayPreference';
import { FeeSlider } from '../FeeSlider';
import {
  clearDiagnostics,
  recentDiagnostics,
} from '../../../services/diagnosticLog';
import { isTestNetwork } from '../../home/visual';
import { Canvas, useCanvasView } from '../../../stage/Canvas';
import type { CanvasView } from '../../../stage/Canvas';
import {
  clearHeldRequests,
  heldRequest,
  holdRequest,
} from '../../../stage/heldRequests';
import { ScanReveal } from '../../../stage/layers/ScanReveal';
import {
  StageProvider,
  newestFirst,
  openLink,
  useStageStore,
} from '../../../stage/StageContext';
import type { StageStore } from '../../../stage/StageContext';
import { activityOf, hex } from '../../../../test-support/fixtures';
import {
  PRIMARY_RETRY_MS,
  PRIMARY_WAIT_MS,
  SEND_GRACE_MS,
  SEND_HELD_MS,
} from '../model';
import { mount } from '../../../../test-support/guard';
import { activate, field, find, press } from '../../../../test-support/query';
import { MASK } from '../../../theme';

/**
 * Send on the canvas (REDESIGN.md 2.3 and 6): a scan it starts comes back to
 * it, Android back steps out of its review first, a payment that completed
 * goes home on its own, and a held one opens the payment it waits on.
 */
const SCANNED = 'lnbcrt1scanned';

/** A request the parser reads that fixes the 4,200 sats paid here. */
const priced = (label: string) =>
  `bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.000042&label=${label}`;

/**
 * A request for the same 4,200 sats to another address. A label does not
 * make another request: the held set knows a Bitcoin request by its address
 * and amount.
 */
const pricedElsewhere = (label: string) =>
  `bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.000042&label=${label}`;

let stage!: StageStore;
let view!: CanvasView;
let snapshot: WalletSnapshot;
/** The history the canvas is drawn with, when a test sets one. */
let history: Activity[] | null = null;
/** Whether the canvas is drawn with an old balance. */
let stale = false;
/** Whether the canvas is drawn with its primary away. */
let primaryGone = false;
/** The wallet as the canvas is drawn with it. */
const asDrawn = (): WalletSnapshot => ({
  ...snapshot,
  ...(history ? { activity: history } : {}),
  ...(primaryGone
    ? {
        primary: { ...snapshot.primary, connected: false },
        primaries: snapshot.primaries?.map(primary => ({
          ...primary,
          connected: false,
        })),
      }
    : {}),
});
const client = new DemoWalletClient();
const quote: SendReview = {
  id: 'review-scene',
  destination: 'recipient',
  description: '',
  amountSats: 4200,
  feeSats: 20,
  feeLabel: 'Maximum fee',
  totalSats: 4220,
  route: 'lightning',
  expiresAt: Date.now() + 600_000,
  warnings: [],
};

beforeAll(async () => {
  snapshot = await client.snapshot();
});

function OnCanvas() {
  stage = useStageStore();
  view = useCanvasView();
  return (
    <GestureHandlerRootView>
      <StageProvider value={stage}>
        <Canvas
          scene={stage.state.scene}
          overlay={stage.state.overlay}
          client={client}
          snapshot={asDrawn()}
          session={{
            error: '',
            switchError: '',
            refreshing: false,
            connecting: false,
            refresh: jest.fn(),
            manualRefresh: jest.fn(),
            disconnect: jest.fn(),
            switchNetwork: jest.fn(),
            eraseDevice: jest.fn(),
          }}
          stale={stale}
          backup={null}
          view={view}
        />
      </StageProvider>
    </GestureHandlerRootView>
  );
}

const request = (tree: ReactTestRenderer) =>
  field(tree, copy.send.request).props.value;

const back = () => newestFirst(stage.responders.sceneBack).some(ask => ask());

async function openSend() {
  const tree = await mount(<OnCanvas />);
  await act(async () => stage.actions.openSend());
  return tree;
}

// The held set lives as long as the process, so each test starts with nothing
// held, and a request one test held never holds another test's.
beforeEach(() => clearHeldRequests());
afterEach(() => {
  jest.restoreAllMocks();
  history = null;
  stale = false;
  primaryGone = false;
});

test('a scan Send starts brings its code back to the same Send', async () => {
  const tree = await openSend();
  const key = stage.state.scene.key;
  await press(tree, copy.send.scan);
  expect(stage.state.overlay).toMatchObject({ name: 'scan', target: 'send' });
  await act(async () => {
    tree.root.findByType(ScanReveal).props.onDetected(SCANNED);
  });
  expect(stage.state.overlay).toBeNull();
  expect(stage.state.scene).toMatchObject({ name: 'send', key });
  expect(request(tree)).toBe(SCANNED);
  await act(async () => tree.unmount());
});

const INVOICE =
  'lnbc244250n1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqw53adf';

function quoteLongRoute() {
  const prepare = jest.spyOn(client, 'prepareSend').mockResolvedValue({
    ...quote,
    amountSats: 24_425,
    totalSats: 24_445,
    warnings: ['Long route may be less reliable'],
  });
  const send = jest
    .spyOn(client, 'send')
    .mockReturnValue(new Promise(() => {}));
  return { prepare, send };
}

describe.each(['home', 'send'])('Auto-pay from the %s scanner', origin => {
  afterEach(() => setAutoPayPreference(AUTO_PAY_OFF));

  test.each([
    { source: 'camera', tapToPay: false, pays: true },
    { source: 'tap', tapToPay: false, pays: false },
    { source: 'tap', tapToPay: true, pays: true },
    { source: 'photo', tapToPay: true, pays: false },
    { source: 'clipboard', tapToPay: true, pays: false },
  ])(
    '$source with tap-to-pay set to $tapToPay automatically pays: $pays',
    async ({ source, tapToPay, pays }) => {
      await setAutoPayPreference({ on: true, share: 100, tapToPay });
      const { prepare, send } = quoteLongRoute();
      const tree =
        origin === 'send' ? await openSend() : await mount(<OnCanvas />);
      if (origin === 'send') await press(tree, copy.send.scan);
      else await act(async () => stage.actions.openScan());
      await act(async () =>
        tree.root.findByType(ScanReveal).props.onDetected(INVOICE, source),
      );
      if (pays) {
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(1);
      } else {
        expect(request(tree)).toBe(INVOICE);
        expect(prepare).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      }
      await act(async () => tree.unmount());
    },
  );
});

describe('Auto-pay for payment requests delivered by Android', () => {
  afterEach(() => setAutoPayPreference(AUTO_PAY_OFF));

  test.each([
    { source: 'tap', tapToPay: true, sends: 1 },
    { source: 'tap', tapToPay: false, sends: 0 },
    { source: undefined, tapToPay: true, sends: 0 },
  ] as const)(
    'source $source with tap-to-pay set to $tapToPay produces $sends automatic sends',
    async ({ source, tapToPay, sends }) => {
      await setAutoPayPreference({ on: true, share: 100, tapToPay });
      const { prepare, send } = quoteLongRoute();
      const tree = await mount(<OnCanvas />);
      await act(async () => openLink(stage, INVOICE, source));
      expect(stage.state.scene).toMatchObject({
        name: 'send',
        prefill: INVOICE,
      });
      expect(prepare).toHaveBeenCalledTimes(sends);
      expect(send).toHaveBeenCalledTimes(sends);
      if (!sends) {
        await press(tree, copy.send.review);
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
      }
      await act(async () => tree.unmount());
    },
  );
});

test("Send's scan grows from its own button, measured as it is pressed", async () => {
  const tree = await openSend();
  const button = find(tree, copy.send.scan)!;
  // The view around the button, whose place in the window the reveal takes.
  let well = button.parent;
  while (well && !(well.type === View && well.props.collapsable === false)) {
    well = well.parent;
  }
  jest
    .mocked(well!.instance.measureInWindow)
    .mockImplementationOnce(
      (done: (x: number, y: number, w: number, h: number) => void) =>
        done(300, 158, 44, 44),
    );
  await press(tree, copy.send.scan);
  expect(stage.state.overlay).toMatchObject({
    name: 'scan',
    target: 'send',
    origin: { x: 322, y: 180 },
  });
  await act(async () => tree.unmount());
});

test('a cancelled scan leaves the request as it was, and asks for no more codes', async () => {
  const tree = await openSend();
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText('lnbc-typed');
  });
  await press(tree, copy.send.scan);
  await act(async () => {
    tree.root.findByType(ScanReveal).props.onCancel();
  });
  expect(stage.state.overlay).toBeNull();
  expect(request(tree)).toBe('lnbc-typed');
  // A scan this Send did not start fills nothing in.
  await act(async () => stage.actions.openScan());
  await act(async () => {
    tree.root.findByType(ScanReveal).props.onDetected(SCANNED);
  });
  expect(request(tree)).toBe('lnbc-typed');
  await act(async () => tree.unmount());
});

test('back steps from the review to compose before Send closes', async () => {
  jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
  const tree = await openSend();
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText(priced('review'));
  });
  await press(tree, copy.send.review);
  expect(find(tree, copy.send.edit)).toBeDefined();
  let took = false;
  await act(async () => {
    took = back();
  });
  expect(took).toBe(true);
  expect(stage.state.scene.name).toBe('send');
  expect(find(tree, copy.send.review)).toBeDefined();
  // Nothing of its own is left to step back from.
  expect(back()).toBe(false);
  await act(async () => tree.unmount());
});

test('a completed payment goes home on its own', async () => {
  jest.useFakeTimers();
  try {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    jest.spyOn(client, 'send').mockResolvedValue({
      id: 'p-scene',
      status: 'completed',
      amountSats: 4200,
      feeSats: 20,
      message: 'Payment sent.',
    });
    const tree = await openSend();
    await act(async () => {
      field(tree, copy.send.request).props.onChangeText(priced('home'));
    });
    await press(tree, copy.send.review);
    await activate(tree, copy.send.sendSats(4200));
    expect(stage.state.scene.name).toBe('send');
    await act(async () => jest.advanceTimersByTime(2200));
    expect(stage.state.scene.name).toBe('home');
    await act(async () => tree.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('amounts follow the balance, hidden and in its unit, except on a review', async () => {
  jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
  jest.spyOn(client, 'send').mockResolvedValue({
    id: 'p-masked',
    status: 'completed',
    amountSats: 4200,
    feeSats: 20,
    message: 'Payment sent.',
  });
  const tree = await openSend();
  await act(async () => {
    view.setHidden(true);
    view.setUnit('btc');
  });
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText(priced('masked'));
  });
  await press(tree, copy.send.review);
  // Send's own, not the balance's in the mini strip, and the amount's, not
  // a line of the sum's.
  const send = () => tree.root.findByType(SendScreen);
  const amount = () =>
    send()
      .findAllByType(Odometer)
      .find(odometer => odometer.props.variant === 'amount')!.props;
  const drawn = () =>
    send()
      .findAllByType(Text)
      .map(text => [text.props.children].flat().join(''));
  const labels = () =>
    send()
      .findAll(node => typeof node.props.accessibilityLabel === 'string')
      .map(node => node.props.accessibilityLabel);
  // A review is where the payment is checked, so it is never hidden, and
  // the sum's lines are in the balance's unit with it.
  expect(amount()).toMatchObject({ sats: 4200, unit: 'btc', masked: false });
  const lines = () =>
    send()
      .findAllByType(Odometer)
      .filter(odometer => odometer.props.variant === 'line')
      .map(odometer => odometer.props);
  expect(lines()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sats: 4220, unit: 'btc' }),
    ]),
  );
  expect(lines().some(line => line.masked)).toBe(false);
  expect(labels()).toContain(copy.amount.spoken(4200));
  await activate(tree, copy.send.sendSats(4200));
  expect(amount()).toMatchObject({ sats: 4200, unit: 'btc', masked: true });
  expect(labels()).toContain(copy.amount.hidden);
  expect(labels()).not.toContain(copy.amount.spoken(4200));
  expect(drawn()).toContain(MASK);
  expect(drawn()).not.toContain('0.0000002 BTC');
  // A screen reader still hears the fee paid, in sats.
  const [fee] = send().findAll(
    node =>
      typeof node.type === 'string' &&
      node.props.accessibilityLabel === copy.send.feePaid,
  );
  expect(fee.props.accessibilityValue.text).toBe(copy.amount.spoken(20));
  await act(async () => tree.unmount());
});

test('an address review on the demo wallet carries its slider, and a rate chosen is the fee sent', async () => {
  const tree = await openSend();
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText(priced('rated'));
  });
  await press(tree, copy.send.review);
  const slider = () => tree.root.findByType(FeeSlider);
  expect(slider().props).toMatchObject({
    rate: 3,
    rates: { fast: 4, normal: 3, slow: 2, minimum: 1 },
    feeSats: 350,
  });
  await act(async () => {
    await slider().props.onChoose(1);
  });
  expect(slider().props).toMatchObject({ rate: 1, feeSats: 118 });
  await activate(tree, copy.send.sendSats(4200));
  const [fee] = tree.root.findAll(
    node =>
      typeof node.type === 'string' &&
      [copy.send.feePaid, copy.send.reviewedFee].includes(
        node.props.accessibilityLabel,
      ),
  );
  expect(fee.props.accessibilityValue.text).toBe(copy.amount.spoken(118));
  await act(async () => tree.unmount());
});

test("draws in slate on a test network, as the wallet's network says", async () => {
  const tree = await openSend();
  const drawn = () => tree.root.findByType(SendScreen).props.test;
  expect(drawn()).toBe(isTestNetwork(snapshot.wallet.network));
  await act(async () => tree.unmount());
  const network = snapshot.wallet.network;
  for (const each of ['mainnet', 'regtest']) {
    snapshot.wallet.network = each as typeof network;
    const again = await openSend();
    expect(again.root.findByType(SendScreen).props.test).toBe(
      each !== 'mainnet',
    );
    await act(async () => again.unmount());
  }
  snapshot.wallet.network = network;
});

test('an unknown outcome holds honey on the ground, and a failure flashes radish', async () => {
  jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
  const send = jest.spyOn(client, 'send').mockResolvedValue({
    id: 'p-unknown',
    status: 'uncertain',
    amountSats: 4200,
    feeSats: 20,
    message: 'The node stopped answering.',
  });
  const tree = await openSend();
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText(priced('tint-unknown'));
  });
  await press(tree, copy.send.review);
  expect(stage.tint.read().held).toBeNull();
  await activate(tree, copy.send.sendSats(4200));
  expect(stage.tint.read().held).toBe('honey');
  // Leaving the outcome lets the ground go; the wallet's own read of the
  // payment holds honey from then on.
  await act(async () => stage.actions.back());
  expect(stage.tint.read().held).toBeNull();

  send.mockResolvedValue({
    id: 'p-failed',
    status: 'failed',
    amountSats: 4200,
    feeSats: 0,
    message: 'No route.',
  });
  await act(async () => stage.actions.openSend());
  await act(async () => {
    field(tree, copy.send.request).props.onChangeText(
      pricedElsewhere('tint-failed'),
    );
  });
  await press(tree, copy.send.review);
  const before = stage.tint.read().flash?.key ?? 0;
  await activate(tree, copy.send.sendSats(4200));
  expect(stage.tint.read().flash).toEqual({ tint: 'radish', key: before + 1 });
  expect(stage.tint.read().held).toBeNull();
  await act(async () => tree.unmount());
});

describe('a link for the request the Send in front is already on', () => {
  // A phone that drifts out of a terminal's field and back reads its tag
  // again, and Android hands each read over as a link (docs/TAP-TO-PAY.md).
  const tapped = priced('link-again');

  test('leaves that Send as it is, before and during its review', async () => {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    const tree = await mount(<OnCanvas />);
    await act(async () => openLink(stage, tapped));
    const key = stage.state.scene.key;
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: tapped });
    // Read again, as it was written and as a dense code would write it.
    await act(async () => openLink(stage, tapped));
    await act(async () => openLink(stage, tapped.toUpperCase()));
    expect(stage.state.scene).toMatchObject({ name: 'send', key });
    // The review is under way: the hold it shows is not taken away.
    await press(tree, copy.send.review);
    expect(find(tree, copy.send.edit)).toBeDefined();
    await act(async () => openLink(stage, tapped));
    expect(stage.state.scene).toMatchObject({ name: 'send', key });
    expect(find(tree, copy.send.edit)).toBeDefined();
    expect(client.prepareSend).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  test('still opens a fresh Send for any other request', async () => {
    const tree = await mount(<OnCanvas />);
    await act(async () => openLink(stage, tapped));
    const key = stage.state.scene.key;
    const other = pricedElsewhere('link-again');
    await act(async () => openLink(stage, other));
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: other });
    expect(stage.state.scene.key).not.toBe(key);
    await act(async () => tree.unmount());
  });

  test('opens a fresh Send once the request showing has been changed', async () => {
    const tree = await mount(<OnCanvas />);
    await act(async () => stage.actions.openSend());
    await act(async () => {
      field(tree, copy.send.request).props.onChangeText(
        pricedElsewhere('typed'),
      );
    });
    const key = stage.state.scene.key;
    // What this Send was opened with is not asked: what it shows now is.
    await act(async () => openLink(stage, pricedElsewhere('typed')));
    expect(stage.state.scene.key).toBe(key);
    await act(async () => openLink(stage, tapped));
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: tapped });
    expect(stage.state.scene.key).not.toBe(key);
    await act(async () => tree.unmount());
  });

  test('is a new ask once the payment has failed', async () => {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    jest.spyOn(client, 'send').mockResolvedValue({
      id: 'p-link-failed',
      status: 'failed',
      amountSats: 4200,
      feeSats: 0,
      message: 'No route.',
    });
    const tree = await mount(<OnCanvas />);
    await act(async () => openLink(stage, tapped));
    const key = stage.state.scene.key;
    await press(tree, copy.send.review);
    await activate(tree, copy.send.sendSats(4200));
    // Tapping the terminal again is how a payer tries again.
    await act(async () => openLink(stage, tapped));
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: tapped });
    expect(stage.state.scene.key).not.toBe(key);
    await act(async () => tree.unmount());
  });

  test('is nothing to a scene that is not Send', async () => {
    const tree = await mount(<OnCanvas />);
    await act(async () => openLink(stage, tapped));
    await act(async () => stage.actions.home());
    expect(stage.state.scene.name).toBe('home');
    expect(newestFirst(stage.responders.link)).toEqual([]);
    await act(async () => openLink(stage, tapped));
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: tapped });
    await act(async () => tree.unmount());
  });
});

describe('a review the engine refuses because the primary is away', () => {
  // The wallet reconnects by itself as it opens or comes back to the front.
  // The canvas counts how long the primary has been seen away, for as long
  // as the wallet is drawn, and Send waits only for one just gone.
  const away = () =>
    Object.assign(new Error('The primary is away.'), { code: 'PRIMARY_DOWN' });
  const refusalShown = (tree: ReactTestRenderer) =>
    tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityLabel === 'The primary is away.',
    ).length > 0;

  test('waits for a primary just gone, and is made as it returns', async () => {
    jest.useFakeTimers();
    try {
      const prepare = jest
        .spyOn(client, 'prepareSend')
        .mockRejectedValueOnce(away())
        .mockResolvedValue(quote);
      const tree = await openSend();
      await act(async () => {
        field(tree, copy.send.request).props.onChangeText(priced('waited'));
      });
      await press(tree, copy.send.review);
      // The page still shows it connected, as a read a moment old does.
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(refusalShown(tree)).toBe(false);
      expect(find(tree, copy.send.edit)).toBeUndefined();
      // The wait holds nothing: Send can be left while it lasts.
      expect(stage.state.busy).toBe(false);
      await act(async () => jest.advanceTimersByTime(PRIMARY_RETRY_MS));
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(find(tree, copy.send.edit)).toBeDefined();
      await act(async () => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test('is refused at once for a primary that has been away a while', async () => {
    jest.useFakeTimers();
    try {
      primaryGone = true;
      const prepare = jest
        .spyOn(client, 'prepareSend')
        .mockRejectedValue(away());
      const tree = await mount(<OnCanvas />);
      // Away for as long as it is given, before Send is opened at all.
      await act(async () => jest.advanceTimersByTime(PRIMARY_WAIT_MS));
      await act(async () => stage.actions.openSend());
      await act(async () => {
        field(tree, copy.send.request).props.onChangeText(priced('refused'));
      });
      await press(tree, copy.send.review);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(refusalShown(tree)).toBe(true);
      await act(async () => jest.advanceTimersByTime(PRIMARY_RETRY_MS * 2));
      expect(prepare).toHaveBeenCalledTimes(1);
      await act(async () => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test('waits for a primary seen away for less than it is given', async () => {
    jest.useFakeTimers();
    try {
      primaryGone = true;
      const prepare = jest
        .spyOn(client, 'prepareSend')
        .mockRejectedValueOnce(away())
        .mockResolvedValue(quote);
      const tree = await mount(<OnCanvas />);
      await act(async () => jest.advanceTimersByTime(PRIMARY_WAIT_MS / 2));
      await act(async () => stage.actions.openSend());
      await act(async () => {
        field(tree, copy.send.request).props.onChangeText(priced('in-time'));
      });
      await press(tree, copy.send.review);
      expect(refusalShown(tree)).toBe(false);
      await act(async () => jest.advanceTimersByTime(PRIMARY_RETRY_MS));
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(find(tree, copy.send.edit)).toBeDefined();
      await act(async () => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });
});

test('a payment that does not answer lets the stage go after its grace, and its request comes back held', async () => {
  jest.useFakeTimers();
  try {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    jest.spyOn(client, 'send').mockReturnValue(new Promise(() => {}));
    const hung =
      'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.000042&label=scene-hung';
    const other =
      'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.00001&label=scene-other';
    const tree = await mount(<OnCanvas />);
    await act(async () => stage.actions.openSend(hung));
    await press(tree, copy.send.review);
    await activate(tree, copy.send.sendSats(4200));
    const key = stage.state.scene.key;
    expect(stage.state.busy).toBe(true);
    // A link that lands mid-payment is dropped, and Close does nothing.
    await act(async () => stage.dispatch({ type: 'link', request: other }));
    await act(async () => stage.actions.home());
    expect(stage.state.scene).toMatchObject({ name: 'send', key });
    await act(async () => jest.advanceTimersByTime(SEND_GRACE_MS));
    // The way out is free, with no word of trouble yet.
    expect(stage.state.busy).toBe(false);
    expect(stage.tint.read().held).not.toBe('honey');
    await act(async () =>
      jest.advanceTimersByTime(SEND_HELD_MS - SEND_GRACE_MS),
    );
    // The payment is still out: the held ring, honey on the ground.
    const heldRing = () =>
      tree.root
        .findByType(SendScreen)
        .findAll(
          node =>
            typeof node.type === 'string' &&
            node.props.accessibilityLabel === copy.send.onItsWay,
        );
    expect(stage.state.busy).toBe(false);
    expect(stage.tint.read().held).toBe('honey');
    expect(heldRing()).not.toEqual([]);
    await act(async () => stage.actions.home());
    expect(stage.state.scene.name).toBe('home');
    // The Send that went fades out where it was, and is let go.
    await act(async () => jest.advanceTimersByTime(durations.exit));
    // Brought back by a link, the same request lands on its held ring.
    await act(async () => stage.dispatch({ type: 'link', request: hung }));
    expect(stage.state.scene).toMatchObject({ name: 'send', prefill: hung });
    expect(heldRing()).not.toEqual([]);
    expect(find(tree, copy.send.review)).toBeUndefined();
    await act(async () => tree.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('a link that lands once the stage is let go takes the screen, and the answer to the payment before it never does', async () => {
  jest.useFakeTimers();
  try {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    let answer!: (result: SendResult) => void;
    jest.spyOn(client, 'send').mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      }),
    );
    const slow =
      'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.000042&label=scene-slow';
    const other =
      'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.00001&label=scene-next';
    const tree = await mount(<OnCanvas />);
    await act(async () => stage.actions.openSend(slow));
    await press(tree, copy.send.review);
    await activate(tree, copy.send.sendSats(4200));
    // Let go, and not on its held ring yet.
    await act(async () => jest.advanceTimersByTime(SEND_GRACE_MS));
    await act(async () => stage.dispatch({ type: 'link', request: other }));
    const review = () => find(tree, copy.send.review);
    expect(review()).toBeDefined();
    // The held ring's own time passes, and then the payment answers.
    await act(async () => jest.advanceTimersByTime(SEND_HELD_MS));
    expect(review()).toBeDefined();
    await act(async () =>
      answer({
        id: quote.id,
        status: 'uncertain',
        amountSats: 4200,
        feeSats: 1,
        message: '',
      }),
    );
    expect(review()).toBeDefined();
    expect(heldRequest(slow)).toEqual({ status: 'uncertain' });
    expect(heldRequest(other)).toBeNull();
    await act(async () => tree.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('a late answer to a Send that is fading out is only recorded, never felt, flashed or said', async () => {
  // A closed Send stays drawn while it fades, and a payment answering in
  // that moment still played its failure over Home.
  jest.useFakeTimers();
  try {
    jest.spyOn(client, 'prepareSend').mockResolvedValue(quote);
    let refuse!: (error: Error) => void;
    jest.spyOn(client, 'send').mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );
    const erred = jest.spyOn(haptics, 'error');
    const hung =
      'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.000042&label=scene-fading';
    const tree = await mount(<OnCanvas />);
    await act(async () => stage.actions.openSend(hung));
    await press(tree, copy.send.review);
    await activate(tree, copy.send.sendSats(4200));
    await act(async () => jest.advanceTimersByTime(SEND_GRACE_MS));
    await act(async () => stage.actions.home());
    expect(stage.state.scene.name).toBe('home');
    // Still fading out when the payment is refused.
    expect(tree.root.findAllByType(SendScreen)).not.toEqual([]);
    const flashed = stage.tint.read().flash;
    await act(async () => refuse(new Error('no route')));
    expect(erred).not.toHaveBeenCalled();
    expect(stage.tint.read().flash).toEqual(flashed);
    // Recorded all the same: a refusal lets the request go.
    expect(heldRequest(hung)).toBeNull();
    await act(async () => jest.advanceTimersByTime(durations.exit));
    await act(async () => tree.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('a balance that goes old while Send is open is felt once, by Send, and not again by Home as Send goes', async () => {
  // Home waits while Send is in front, which warns of it itself, and felt
  // and logged it a second time as Send closed.
  clearDiagnostics();
  const warned = jest.spyOn(haptics, 'warning');
  const tree = await openSend();
  expect(warned).not.toHaveBeenCalled();
  stale = true;
  await act(async () => tree.update(<OnCanvas />));
  expect(warned).toHaveBeenCalledTimes(1);
  await act(async () => stage.actions.home());
  expect(stage.state.scene.name).toBe('home');
  await act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, durations.exit));
  });
  expect(warned).toHaveBeenCalledTimes(1);
  const logged = recentDiagnostics().filter(entry => entry.code === 'STALE');
  expect(logged).toHaveLength(1);
  // Fresh again, and old once more with Home in front: a new state, felt.
  stale = false;
  await act(async () => tree.update(<OnCanvas />));
  stale = true;
  await act(async () => tree.update(<OnCanvas />));
  expect(warned).toHaveBeenCalledTimes(2);
  await act(async () => tree.unmount());
});

test('a balance that goes old in Send is said by Home when Send goes before its words are heard, and felt only once', async () => {
  // Send marked the state felt and withdrew its words as it went, so Home
  // owed nothing and the state was never said.
  forgetSafety();
  clearDiagnostics();
  const warned = jest.spyOn(haptics, 'warning');
  const spoken = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  const spokenWith = jest.spyOn(
    AccessibilityInfo,
    'announceForAccessibilityWithOptions',
  );
  const heard = () =>
    [...spoken.mock.calls, ...spokenWith.mock.calls]
      .map(([text]) => text)
      .filter(text => /not confirmed recently/.test(text));
  const tree = await openSend();
  stale = true;
  await act(async () => tree.update(<OnCanvas />));
  expect(warned).toHaveBeenCalledTimes(1);
  // Closed at once, before the screen settles and its words are said.
  await act(async () => stage.actions.home());
  expect(heard()).toEqual([]);
  // Said once the screen has settled, which a loaded test run can slow.
  for (let waited = 0; heard().length === 0 && waited < 5_000; waited += 100) {
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    });
  }
  expect(heard()).toHaveLength(1);
  expect(warned).toHaveBeenCalledTimes(1);
  const logged = recentDiagnostics().filter(entry => entry.code === 'STALE');
  expect(logged).toHaveLength(1);
  await act(async () => tree.unmount());
});

test("a balance already old is felt by Home as the wallet opens and by Send's gate as it opens, and not again by Home as Send goes", async () => {
  clearDiagnostics();
  const warned = jest.spyOn(haptics, 'warning');
  stale = true;
  const tree = await mount(<OnCanvas />);
  // Home felt it as the wallet opened on it.
  expect(warned).toHaveBeenCalledTimes(1);
  await act(async () => stage.actions.openSend());
  await act(async () => stage.actions.home());
  await act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, durations.exit));
  });
  // Send warns of its gate as it opens on it, as ever; Home owes nothing.
  expect(warned).toHaveBeenCalledTimes(2);
  await act(async () => tree.unmount());
});

test('a held payment opens its detail by way of Activity, which back returns to', async () => {
  const txid = hex(77);
  const payment = activityOf('sent', 'uncertain', { rail: 'chain', txid });
  history = [payment];
  // A request the parser reads, so it is taken as a chip and can be held.
  const held = 'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?label=held';
  holdRequest(held, { status: 'uncertain', txid });
  const tree = await mount(<OnCanvas />);
  await act(async () => stage.actions.openSend(held));
  await press(tree, copy.send.unknown);
  expect(stage.state.scene).toMatchObject({
    name: 'detail',
    item: { id: payment.id },
  });
  expect(stage.state.stack.map(scene => scene.name)).toEqual([
    'home',
    'activity',
  ]);
  await act(async () => stage.actions.back());
  expect(stage.state.scene.name).toBe('activity');
  await act(async () => tree.unmount());
});
