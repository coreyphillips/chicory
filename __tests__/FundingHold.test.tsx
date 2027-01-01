import React from 'react';
import { Dimensions, PixelRatio } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { FundingHold, WalletRecord, WalletSnapshot } from '@beignet/wallet-core';
import { copy } from '../src/design/copy';
import { embeddedForceClose } from '../src/embedded/client';
import { Odometer } from '../src/glyphs/Odometer';
import {
  backdropVisual,
  holdVisual,
  onHoldSats,
  unreachableSats,
  vesselVisual,
} from '../src/scenes/home/visual';
import { refusalLook } from '../src/scenes/receive/model';
import {
  amountTone,
  amountWords,
  failureTone,
  sendFailure,
} from '../src/scenes/send/model';
import { HeldChannel } from '../src/scenes/settings/HeldChannel';
import {
  closeRefusal,
  closeTerms,
  heldPanel,
  holdValue,
} from '../src/scenes/settings/heldChannelModel';
import type { ForceCloseQuote } from '../src/services/recovery';
import {
  HOLD_TILE,
  HOME,
  STATUS_ROW,
  TIGHT_HOME,
  heroBox,
  stops,
  tightHome,
} from '../src/stage/layout';

type Balance = WalletSnapshot['balance'];
type Lfbw = NonNullable<WalletRecord['lfbw']>;

const DEPOSIT = 'd1'.repeat(32);
const RIVAL = 'e2'.repeat(32);
const CHANNEL = '33'.repeat(32);
const channel = (
  over: Partial<FundingHold['channels'][number]> = {},
): FundingHold['channels'][number] => ({
  channelId: CHANNEL,
  state: 'held',
  exit: 'close',
  txid: DEPOSIT,
  conflictTxid: RIVAL,
  ...over,
});
const HELD: FundingHold = {
  state: 'held',
  sats: 90_000,
  cancelled: { kind: 'deposit', sats: 60_000 },
  exit: 'close',
  channels: [channel()],
};
const STUCK: FundingHold = {
  ...HELD,
  exit: 'none',
  channels: [channel({ exit: 'none', blockedBy: 'used-since' })],
};
const CHECKING: FundingHold = {
  state: 'checking',
  sats: 90_000,
  cancelled: { kind: 'deposit', sats: 60_000 },
  channels: [
    {
      channelId: CHANNEL,
      state: 'checking',
      txid: DEPOSIT,
      conflictTxid: RIVAL,
      confirmations: 2,
    },
  ],
};
const MIXED: FundingHold = {
  ...HELD,
  sats: 550_000,
  cancelled: { kind: 'payment', sats: 100_000 },
  channels: [
    channel(),
    channel({ channelId: '44'.repeat(32), exit: 'none', blockedBy: 'used-since' }),
  ],
};
const alone = (hold: FundingHold): FundingHold => ({ ...hold, staysOnChain: true });
const UNTOLD: FundingHold = {
  state: HELD.state,
  cancelled: HELD.cancelled,
  exit: HELD.exit,
  channels: HELD.channels,
};
const balance = (over: Partial<Balance> = {}): Balance => ({
  totalSats: 100_000,
  availableSats: 100_000,
  pendingSats: 0,
  receivableSats: 0,
  ...over,
});
const held = (over: Partial<Balance> = {}) =>
  balance({ availableSats: 10_000, heldSats: 90_000, ...over });
const checking = (over: Partial<Balance> = {}) =>
  balance({ availableSats: 10_000, ...over });
const decided = (action: 'wait', reason: string): Lfbw => ({
  enabled: true,
  lastChannelize: { action, reason, at: 1 },
});

const PLAIN = {
  weight: 'hairline',
  solid: 1,
  unreachable: 0,
  reach: null,
  onHold: 0,
  apart: 0,
  fill: 'glass',
  sheen: 'none',
  glyph: null,
  tone: 'bloom',
  retry: false,
} as const;

test('without a hold the vessel and its words are what they were', () => {
  expect(vesselVisual(balance(), undefined)).toEqual(PLAIN);
  expect(
    vesselVisual(
      balance({
        totalSats: undefined as never,
        availableSats: 75_000,
        pendingSats: 25_000,
      }),
      undefined,
    ),
  ).toEqual({ ...PLAIN, weight: 'swollen', solid: 0.75, sheen: 'sweep' });
  expect(vesselVisual(balance({ availableSats: 40_000 }), undefined, false)).toEqual({
    ...PLAIN,
    weight: 'swollen',
    solid: 0.4,
    unreachable: 0.6,
    reach: 'unplugged',
  });
  expect(vesselVisual(balance({ availableSats: 40_000 }), undefined, true)).toEqual({
    ...PLAIN,
    weight: 'swollen',
    solid: 0.4,
    unreachable: 0.6,
    reach: 'held',
  });
  expect(
    vesselVisual(balance(), {
      enabled: true,
      lastSplice: {
        state: 'conflicted',
        spliceTxid: null,
        conflictTxid: null,
        at: 1,
      },
    }).glyph,
  ).toBe('rewind');
  expect(copy.home.split(100_000, 0)).toBe('100,000 sats ready to send');
  expect(copy.home.split(40_000, 5_000, 55_000)).toBe(
    '40,000 sats ready to send, 5,000 sats arriving, 55,000 sats out of reach',
  );
  expect(holdVisual({ balance: balance() })).toBeNull();
  expect(onHoldSats({ balance: balance() })).toBe(0);
});

test('held money is a part of its own in the vessel', () => {
  for (const connected of [true, false]) {
    expect(vesselVisual(held(), undefined, connected)).toEqual({
      ...PLAIN,
      weight: 'swollen',
      solid: 0.1,
      onHold: 0.9,
    });
  }
  expect(unreachableSats(held())).toBe(0);
  expect(
    vesselVisual(held({ totalSats: 90_000, availableSats: 0 }), undefined),
  ).toEqual({ ...PLAIN, weight: 'swollen', solid: 0, onHold: 1 });
  const three = vesselVisual(
    held({ totalSats: 200_000, availableSats: 60_000, pendingSats: 50_000 }),
    undefined,
  );
  expect([three.solid, three.onHold, three.unreachable, three.sheen]).toEqual([
    0.3,
    0.45,
    0,
    'sweep',
  ]);
});

test('money away in another channel stays out of reach beside the held part', () => {
  const visual = vesselVisual(held({ totalSats: 130_000 }), undefined, false);
  expect(unreachableSats(held({ totalSats: 130_000 }))).toBe(30_000);
  expect([visual.reach, visual.onHold]).toEqual(['unplugged', 90_000 / 130_000]);
  expect(
    unreachableSats({
      totalSats: 503_000,
      availableSats: 0,
      pendingSats: 0,
      heldSats: 500_000,
    }),
  ).toBe(3_000);
  expect(unreachableSats(held({ totalSats: 101_000 }))).toBe(0);
});

test('while a transfer is checked its channel is drawn as held', () => {
  const snapshot = { balance: checking(), fundingHold: CHECKING };
  expect(onHoldSats(snapshot)).toBe(90_000);
  const visual = vesselVisual(
    { ...checking(), heldSats: onHoldSats(snapshot) },
    undefined,
  );
  expect([visual.solid, visual.onHold, visual.unreachable, visual.reach]).toEqual([
    0.1,
    0.9,
    0,
    null,
  ]);
  expect(
    onHoldSats({
      balance: checking({ availableSats: 40_000, pendingSats: 5_000 }),
      fundingHold: CHECKING,
    }),
  ).toBe(55_000);
});

test('the vessel names each part and respects staysOnChain', () => {
  expect(copy.home.split(10_000, 5_000, 0, 90_000)).toBe(
    '10,000 sats ready to send, 5,000 sats arriving, 90,000 sats on hold',
  );
  expect(copy.home.split(10_000, 0, 3_000, 90_000, true)).toBe(
    '10,000 sats ready to send, 90,000 sats being checked, 3,000 sats out of reach',
  );
  expect(copy.home.split(0, 0, 0, 90_000, false, 5_000)).toBe(
    '0 sats ready to send, 5,000 sats on chain, 90,000 sats on hold',
  );
  const waiting = vesselVisual(
    held({ totalSats: 130_000, pendingSats: 30_000 }),
    decided('wait', 'channel-pending'),
  );
  expect([waiting.glyph, waiting.sheen]).toEqual(['clock', 'slow']);
});

test('the tile, backdrop, Send, and Receive reflect holds cleanly', () => {
  const tile = holdVisual({ balance: held(), fundingHold: HELD });
  expect(tile?.glyph).toBe('onHold');
  expect(tile?.sats).toBe(90_000);
  expect(tile?.words).toBe(
    'A deposit was cancelled. Close the channel to get this back.',
  );

  const snapshot = {
    wallet: { id: 'w', name: 'w', network: 'mainnet' } as WalletRecord,
    activity: [],
    updatedAt: 1,
  };
  expect(
    backdropVisual({ snapshot, stale: false, backupPending: false }).tint,
  ).toBeNull();
  expect(
    backdropVisual({
      snapshot: { ...snapshot, fundingHold: HELD },
      stale: false,
      backupPending: false,
    }).tint,
  ).toBe('honey');
  expect(
    backdropVisual({
      snapshot: { ...snapshot, fundingHold: CHECKING },
      stale: false,
      backupPending: false,
    }).tint,
  ).toBe('honey');

  const refusal = Object.assign(new Error('This money is on hold.'), {
    code: 'FUNDS_HELD',
  });
  expect(
    sendFailure(refusal, {
      message: refusal.message,
      amountSats: 50_000,
      balance: held(),
      hold: HELD,
    }),
  ).toEqual({
    code: 'FUNDS_HELD',
    message: 'This money is on hold.',
    target: 'amount',
    tone: 'honey',
    glyphs: ['onHold'],
    shake: false,
    haptic: 'warning',
  });
  expect(amountTone(50_000, held())).toBe('on-hold');
  expect(amountTone(50_000, checking(), CHECKING)).toBe('being-checked');
  expect(amountWords('on-hold', 50_000, held())).toBe(
    '10,000 sats ready to send, 90,000 sats on hold.',
  );
  expect(
    failureTone(
      sendFailure(refusal, {
        message: refusal.message,
        amountSats: 50_000,
        balance: held(),
        hold: HELD,
      }),
    ),
  ).toBe('on-hold');

  expect(refusalLook('RECEIVE_UNAVAILABLE', 'held')).toEqual({
    tone: 'honey',
    glyph: 'onHold',
    haptic: 'warning',
    shake: false,
  });
  expect(refusalLook('RECEIVE_UNAVAILABLE', 'checking').glyph).toBe('checking');
});

test('Settings hold models cover closable, blocked, checking, mixed, and untold states', () => {
  expect(holdValue(undefined)).toBeNull();
  expect(holdValue(HELD)?.words).toBe('Action needed');
  expect(holdValue(STUCK)?.words).toBe('On hold');
  expect(holdValue(CHECKING)?.words).toBe('Being checked');

  const panel = heldPanel(HELD);
  expect(panel.title).toBe('Channel on hold');
  expect(panel.channels[0].close).toBe(true);
  expect(heldPanel(MIXED).partly).toContain('only a part of it');

  const untold = heldPanel(UNTOLD);
  expect(untold.figures).toEqual([
    { label: 'On hold', sats: null },
    { label: 'Cancelled deposit', sats: 60_000 },
  ]);

  const quote: ForceCloseQuote = {
    channelId: CHANNEL,
    feeSats: 1_234,
    delayBlocks: 144,
  };
  expect(closeTerms(panel.channels[0], quote)).toEqual({
    words: panel.channels[0].words,
    returns: true,
    feeSats: 1_234,
    time: '144 blocks after the close confirms (about a day)',
  });

  const refused = closeRefusal(
    Object.assign(new Error('engine text'), { code: 'FORCE_CLOSE_FAILED' }),
  );
  expect(refused).toBe(
    'The wallet did not close this channel. Nothing has changed. The reason is in Diagnostics.',
  );
  expect(
    closeRefusal(
      Object.assign(new Error('x'), { code: 'RESULT_UNCERTAIN' }),
    ),
  ).toContain('It is not known yet whether the force close started.');
});

test('every window has room for the tile between the vessel and the actions', () => {
  for (const height of [320, 340, 375, 430, 480, 568, 640, 844, 900]) {
    const room = stops(height, { top: 0 }, true).home - STATUS_ROW;
    const tight = tightHome(room, true);
    const need =
      heroBox(1, 1, tight) +
      HOME.vessel +
      HOME.row +
      (tight
        ? 2 * TIGHT_HOME.gap +
          HOLD_TILE.compact +
          TIGHT_HOME.rowTop +
          TIGHT_HOME.rowBottom
        : 2 * HOME.gap + HOLD_TILE.target + HOME.rowBottom);
    expect(room).toBeGreaterThanOrEqual(need);
  }
  expect(
    [375, 430, 844].map(height => stops(height, { top: 0 }).home),
  ).toEqual([247, 302, 422]);
  expect([239, 240, 246].map(room => tightHome(room))).toEqual([
    true,
    false,
    false,
  ]);
});

test('HeldChannel directs paired Umbrel wallets without a recovery adapter to Umbrel', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <HeldChannel
        hold={HELD}
        adapter={null}
        unit="sats"
        symbol={false}
        onRefresh={jest.fn()}
      />,
    );
  });
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain('Channel on hold');
  expect(text).toContain('Open Chicory on Umbrel to close this channel.');
  expect(text).not.toContain('Hold to force close');
  await act(async () => {
    tree.unmount();
  });
});

test('HeldChannel stays clear of staysOnChain false-promise on Home', () => {
  const onChain = held({
    totalSats: 130_000,
    availableSats: 0,
    pendingSats: 40_000,
  });
  expect(
    holdVisual({ balance: onChain, fundingHold: alone(HELD) })?.waits,
  ).toBe('It stays on chain while the channel is on hold.');
});

test('Odometer caps its outer minHeight box when maxHeroSize is set for tight Home', async () => {
  let full!: ReactTestRenderer;
  let tight!: ReactTestRenderer;
  await act(async () => {
    full = create(<Odometer sats={100_000} unit="sats" variant="hero" />);
    tight = create(
      <Odometer
        sats={100_000}
        unit="sats"
        variant="hero"
        maxHeroSize={TIGHT_HOME.figureSize}
      />,
    );
  });
  const flatMinHeight = (tree: ReactTestRenderer) => {
    const first = tree.root.children[0];
    if (typeof first === 'string') throw new Error('expected view');
    const styles = first.props.style;
    const list = Array.isArray(styles) ? styles : [styles];
    return list.find((s: Record<string, unknown> | null) => s && 'minHeight' in s)
      ?.minHeight;
  };
  expect(flatMinHeight(tight)).toBeLessThan(flatMinHeight(full));
  expect(flatMinHeight(tight)).toBe(
    heroBox(Dimensions.get('window').fontScale, PixelRatio.get(), true),
  );
  await act(async () => {
    full.unmount();
    tight.unmount();
  });
});

test('embeddedForceClose quotes opener, non-opener, anchor, and null feerate safely', async () => {
  let channels: Record<string, unknown>[] = [];
  const runtime = {
    request: jest.fn(async ({ path }: { path: string }) => {
      if (path.endsWith('/channels')) return channels;
      if (path.endsWith('/fees/estimates')) return { normal: 3 };
      throw new Error(`unexpected ${path}`);
    }),
  };
  const fc = embeddedForceClose(runtime, async () => 'w1');

  channels = [{ channelId: CHANNEL, isOpener: false, toSelfDelay: 144 }];
  expect(await fc.quoteForceClose(CHANNEL)).toEqual({
    channelId: CHANNEL,
    feeSats: 363,
    delayBlocks: 144,
  });

  channels = [
    {
      channelId: CHANNEL,
      isOpener: true,
      isAnchor: true,
      feeratePerKw: 1000,
      toSelfDelay: 144,
    },
  ];
  expect(await fc.quoteForceClose(CHANNEL)).toEqual({
    channelId: CHANNEL,
    feeSats: 363 + 1124 + 660,
    delayBlocks: 144,
  });

  channels = [
    { channelId: CHANNEL, isOpener: true, isAnchor: true, feeratePerKw: null },
  ];
  expect(await fc.quoteForceClose(CHANNEL)).toEqual({
    channelId: CHANNEL,
    feeSats: null,
    delayBlocks: null,
  });
});

test('embeddedForceClose guards stale holds and recovers from a lost response after FORCE_CLOSED', async () => {
  let channelRow: Record<string, unknown> = { channelId: CHANNEL };
  let failPost = false;
  const runtime = {
    request: jest.fn(async ({ method, path }: { method?: string; path: string }) => {
      if (path.endsWith('/channels')) return [channelRow];
      if (method === 'POST' && path.endsWith('/channel/forceclose')) {
        if (failPost) {
          channelRow = { channelId: CHANNEL, state: 'FORCE_CLOSED' };
          throw new Error('connection dropped');
        }
        return { forceClosed: true, commitmentTxid: 'ff'.repeat(32) };
      }
      throw new Error(`unexpected ${path}`);
    }),
  };
  const fc = embeddedForceClose(runtime, async () => 'w1');

  await expect(fc.executeForceClose(CHANNEL)).rejects.toMatchObject({
    code: 'FORCE_CLOSE_FAILED',
  });

  channelRow = { channelId: CHANNEL, fundingConflict: { txid: DEPOSIT } };
  expect(await fc.executeForceClose(CHANNEL)).toEqual({ txid: 'ff'.repeat(32) });

  failPost = true;
  expect(await fc.executeForceClose(CHANNEL)).toEqual({ txid: undefined });
});
