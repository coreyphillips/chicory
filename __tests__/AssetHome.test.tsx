import React from 'react';
import { StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { DemoWalletClient, assetMessage } from '@beignet/wallet-core';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { copy } from '../src/design/copy';
import { haptics } from '../src/design/haptics';
import { Odometer } from '../src/glyphs/Odometer';
import { Vessel } from '../src/glyphs/Vessel';
import { switchVisual } from '../src/scenes/home/visual';
import { ReceiveScreen, SendScreen } from '../src/screens/Payments';
import { Canvas, useCanvasView } from '../src/stage/Canvas';
import { StageProvider, useStageStore } from '../src/stage/StageContext';
import type { StageStore } from '../src/stage/StageContext';
import {
  activityOf,
  assetUnitOf,
  conversionOf,
  hex,
  inAssetOf,
  requestOf,
  shutFor,
  snapshotOf,
} from '../test-support/fixtures';
import { mount } from '../test-support/guard';
import { enterAmount } from '../test-support/keypad';
import { allText, drawnIn, find, press, whispers } from '../test-support/query';

/**
 * A wallet that holds an asset, and one that switches between units, on Home and
 * on the stage: what it holds is drawn in its own unit and nothing of the
 * bitcoin under it, nothing leads into Send, and Receive opens in that unit
 * while the wallet can receive.
 */

const client = new DemoWalletClient();
const session: React.ComponentProps<typeof Canvas>['session'] = {
  error: '',
  switchError: '',
  refreshing: false,
  connecting: false,
  refresh: jest.fn(),
  manualRefresh: jest.fn(),
  disconnect: jest.fn(),
  switchNetwork: jest.fn(),
  eraseDevice: jest.fn(),
};

const usdt = assetUnitOf();
const euro = assetUnitOf({ assetId: hex(702), ticker: 'EURT' });
const MAINNET = { network: 'mainnet' as const };
const bitcoin = (over: Parameters<typeof snapshotOf>[0] = {}) =>
  snapshotOf({ wallet: MAINNET, ...over });

/** A wallet that holds 1,745.80 USDT. */
const inUsdt = (over: Parameters<typeof inAssetOf>[0] = {}) =>
  inAssetOf({ wallet: { ...MAINNET, assets: true }, ...over });
/** The same while its primary node is away. */
const primaryAway = () =>
  shutFor('PEER_UNREACHABLE', { wallet: { ...MAINNET, assets: true } });
/** One whose asset nobody names yet. */
const nameless = () =>
  inUsdt({ assets: { unit: 'unknown', assetBalance: null } });
/** A bitcoin wallet whose balance is being switched to USDT. */
const switching = () =>
  bitcoin({ assets: { conversion: conversionOf('confirming') } });

let stage!: StageStore;
let dispatched!: jest.SpyInstance;

function OnCanvas({
  read,
  stale = false,
}: {
  read: WalletSnapshot;
  stale?: boolean;
}) {
  const store = useStageStore();
  const [spied] = React.useState(() => jest.fn(store.dispatch));
  dispatched = spied as unknown as jest.SpyInstance;
  stage = React.useMemo(() => ({ ...store, dispatch: spied }), [store, spied]);
  const view = useCanvasView();
  return (
    <GestureHandlerRootView>
      <StageProvider value={stage}>
        <Canvas
          scene={stage.state.scene}
          overlay={stage.state.overlay}
          client={client}
          snapshot={read}
          session={session}
          stale={stale}
          backup={null}
          view={view}
        />
      </StageProvider>
    </GestureHandlerRootView>
  );
}

/** The balance as it is said, which is held to hide it. */
const balance = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onLongPress === 'function',
  )[0];

const show = async (tree: ReactTestRenderer, read: WalletSnapshot) =>
  act(async () => tree.update(<OnCanvas read={read} />));
const leave = async (tree: ReactTestRenderer) =>
  act(async () => tree.unmount());

const WHY = { name: 'settings', row: 'unit' };
const CANNOT_SEND = 'This version of Chicory cannot send USDT yet.';
const AWAY = assetMessage('PEER_UNREACHABLE');

describe('the way into Send and Receive', () => {
  const PAYS: [string, () => void][] = [
    ['Send', () => stage.actions.openSend()],
    ['Scan', () => stage.actions.openScan({ x: 0, y: 0 })],
    [
      'a link that waited for the wallet',
      () => stage.dispatch({ type: 'link', request: 'lnbcrt1late' }),
    ],
  ];
  const receive = () => stage.actions.openReceive();

  test.each<[string, WalletSnapshot, (() => void)[]]>([
    ['holds an asset', inUsdt(), PAYS.map(([, go]) => go)],
    ['cannot receive it now', primaryAway(), [receive]],
    ['switches', switching(), [...PAYS.map(([, go]) => go), receive]],
    [
      'holds an asset nobody names yet',
      nameless(),
      [...PAYS.map(([, go]) => go), receive],
    ],
  ])('leads to why while the wallet %s', async (_name, read, ways) => {
    for (const go of ways) {
      const tree = await mount(<OnCanvas read={read} />);
      await act(async () => go());
      expect(stage.state.scene).toMatchObject(WHY);
      expect(stage.state.overlay).toBeNull();
      expect(tree.root.findAllByType(SendScreen)).toEqual([]);
      expect(tree.root.findAllByType(ReceiveScreen)).toEqual([]);
      await leave(tree);
    }
  });

  test('is open to Receive in an asset, which reads none of its bitcoin', async () => {
    const tree = await mount(<OnCanvas read={inUsdt()} />);
    await press(tree, copy.home.receive);
    expect(stage.state.scene.name).toBe('receive');
    const { props } = tree.root.findByType(ReceiveScreen);
    expect(props).toMatchObject({ asset: usdt, receivableUnits: '50000' });
    expect(props).not.toHaveProperty('receivableSats');
    expect(props).not.toHaveProperty('offlineReceivableSats');
    expect(props).not.toHaveProperty('walletId');
    await leave(tree);
  });

  test('takes an open Send away, which never reads the new wallet', async () => {
    const tree = await mount(<OnCanvas read={bitcoin()} />);
    await act(async () => stage.actions.openSend());
    await show(tree, inUsdt());
    expect(stage.state.scene.name).toBe('home');
    await leave(tree);
  });

  test.each([
    ['a switch', switching()],
    [
      'a switch from its asset',
      inUsdt({ assets: { conversion: conversionOf('confirming') } }),
    ],
    ['an asset that nobody names any more', nameless()],
  ])('takes an open Receive away for %s', async (_name, read) => {
    const from = read.unit ? inUsdt() : bitcoin();
    const tree = await mount(<OnCanvas read={from} />);
    await act(async () => receive());
    expect(stage.state.scene.name).toBe('receive');
    await show(tree, read);
    expect(stage.state.scene.name).toBe('home');
    await leave(tree);
  });

  /** What is typed in Receive, as it is read out. */
  const typed = (tree: ReactTestRenderer) =>
    tree.root.findAll(
      node =>
        /^Amount in /.test(node.props.accessibilityLabel ?? '') &&
        typeof node.type === 'string',
    )[0].props.accessibilityValue.text;

  test('leaves a Receive that is open while its reason passes by itself', async () => {
    const tree = await mount(<OnCanvas read={inUsdt()} />);
    await act(async () => receive());
    await enterAmount(tree, '12.5', 'Amount in USDT');
    const { key } = stage.state.scene;
    await show(tree, primaryAway());
    expect(stage.state.scene).toMatchObject({ name: 'receive', key });
    expect(typed(tree)).toBe('12.5 USDT');
    // How much could arrive is not known then, and nothing is over it.
    expect(
      tree.root.findByType(ReceiveScreen).props.receivableUnits,
    ).toBeNull();
    await show(tree, inUsdt());
    expect(stage.state.scene).toMatchObject({ name: 'receive', key });
    expect(typed(tree)).toBe('12.5 USDT');
    // Left, it stays closed for as long as the primary is away.
    await show(tree, primaryAway());
    await act(async () => stage.actions.back());
    expect(stage.state.scene.name).toBe('home');
    await press(tree, copy.home.receive);
    expect(stage.state.scene).toMatchObject(WHY);
    await leave(tree);
  });

  test('starts a Receive afresh for a wallet that came back in another unit', async () => {
    const tree = await mount(<OnCanvas read={bitcoin()} />);
    await act(async () => receive());
    await enterAmount(tree, '1250');
    expect(typed(tree)).toBe('1,250 sats');
    await show(tree, inUsdt());
    expect(typed(tree)).toBe('0 USDT');
    await enterAmount(tree, '12.5', 'Amount in USDT');
    await show(tree, inUsdt({ assets: { unit: euro } }));
    expect(typed(tree)).toBe('0 EURT');
    await show(tree, bitcoin());
    expect(typed(tree)).toBe('0 sats');
    await leave(tree);
  });

  test('opens again with the read that has no reason, wherever the stage is', async () => {
    const circle = (tree: ReactTestRenderer) =>
      find(tree, copy.home.receive)!.props;
    const tree = await mount(<OnCanvas read={inUsdt()} />);
    expect(circle(tree).accessibilityHint).toBe(copy.home.receiveHint);
    await show(tree, primaryAway());
    expect(circle(tree).accessibilityValue).toEqual({ text: AWAY });
    expect(circle(tree).accessibilityHint).toBe(copy.home.opensSettings);
    await show(tree, inUsdt());
    expect(circle(tree).accessibilityValue).not.toEqual({ text: AWAY });
    expect(circle(tree).accessibilityHint).toBe(copy.home.receiveHint);
    // The same while Settings is open on the reason it was refused for.
    await show(tree, primaryAway());
    await press(tree, copy.home.receive);
    expect(stage.state.scene).toMatchObject(WHY);
    expect(allText(tree)).toContain(AWAY);
    await show(tree, inUsdt());
    expect(stage.state.scene).toMatchObject(WHY);
    expect(allText(tree)).not.toContain(AWAY);
    await act(async () => stage.actions.back());
    expect(stage.state.scene.name).toBe('home');
    expect(circle(tree).accessibilityHint).toBe(copy.home.receiveHint);
    await press(tree, copy.home.receive);
    expect(stage.state.scene.name).toBe('receive');
    await leave(tree);
  });

  test('keeps a payment that is out, on the wallet it was made in', async () => {
    const before = bitcoin();
    const tree = await mount(<OnCanvas read={before} />);
    await act(async () => stage.actions.openSend());
    await act(async () => stage.actions.setBusy(true));
    await show(tree, inUsdt());
    expect(stage.state.scene.name).toBe('send');
    expect(tree.root.findByType(SendScreen).props.balance).toBe(before.balance);
    await act(async () => stage.actions.setBusy(false));
    expect(stage.state.scene.name).toBe('activity');
    await leave(tree);
  });

  test('opens again once the wallet is back in bitcoin', async () => {
    const tree = await mount(<OnCanvas read={switching()} />);
    expect(stage.state.closed).toEqual({ send: true, receive: true });
    await show(tree, bitcoin());
    expect(stage.state.closed).toEqual({ send: false, receive: false });
    await act(async () => stage.actions.openSend());
    expect(stage.state.scene.name).toBe('send');
    await leave(tree);
  });

  test('leaves of an old request the record, while nothing can pay it', async () => {
    const request = activityOf('request', 'pending', {
      receiveRequest: requestOf({ expiresAt: Date.now() + 60_000 }),
    });
    const activity = [request];
    const tree = await mount(<OnCanvas read={bitcoin({ activity })} />);
    await act(async () => stage.actions.openDetail(request));
    const share = () => allText(tree).includes(copy.receive.shareOriginal);
    expect(share()).toBe(true);
    await show(
      tree,
      bitcoin({
        activity,
        assets: { conversion: conversionOf('confirming') },
      }),
    );
    expect(stage.state.scene.name).toBe('detail');
    expect(share()).toBe(false);
    await show(tree, inUsdt({ activity }));
    expect(share()).toBe(false);
    await show(tree, bitcoin({ activity }));
    expect(share()).toBe(true);
    await leave(tree);
  });

  test.each<[string, true | undefined, boolean]>([
    ['is offered to a wallet in bitcoin alone', undefined, true],
    ['is not offered to one that can hold an asset', true, false],
  ])('while the wallet is closed %s', async (_name, assets, offered) => {
    const config = await client.getConfig();
    const asked = jest
      .spyOn(client, 'getConfig')
      .mockResolvedValue({ ...config, offlineReceiveAvailable: true });
    const tree = await mount(
      <OnCanvas read={bitcoin({ wallet: { ...MAINNET, assets } })} />,
    );
    await press(tree, copy.home.receive);
    expect(tree.root.findAllByType(ReceiveScreen)).toHaveLength(1);
    expect(!!find(tree, copy.receive.offline)).toBe(offered);
    await leave(tree);
    asked.mockRestore();
  });

  test('is never touched for a wallet in bitcoin', async () => {
    const tree = await mount(<OnCanvas read={bitcoin()} />);
    await show(tree, bitcoin({ wallet: { ...MAINNET, assets: true } }));
    await show(
      tree,
      bitcoin({ assets: { unit: null, assetBalance: null, conversion: null } }),
    );
    expect(dispatched).not.toHaveBeenCalled();
    expect(find(tree, copy.home.send)).toBeDefined();
    await leave(tree);
  });
});

describe('the balance', () => {
  const home = (read: WalletSnapshot) => mount(<OnCanvas read={read} />);
  const total = (tree: ReactTestRenderer) =>
    tree.root.findAll(node => node.props.testID === 'home-total')[0];

  test('is in units, and nothing on the page tells of bitcoin', async () => {
    const tree = await home(inUsdt());
    const said = 'Total balance 1,745.80 USDT';
    expect(balance(tree, said)).toBeDefined();
    expect(drawnIn(total(tree))).toContain('USDT');
    expect(total(tree).findByType(Odometer).props).toMatchObject({
      sats: { unit: usdt, units: '174580' },
      stale: false,
    });
    expect(tree.root.findByType(Vessel).props).toMatchObject({
      availableSats: { unit: usdt, units: '170000' },
      pendingSats: { unit: usdt, units: '0' },
      totalSats: { unit: usdt, units: '174580' },
      stale: false,
    });
    expect(allText(tree)).not.toMatch(/₿|\bsats\b|\bBTC\b/);
    await leave(tree);
  });

  test('has one face, so a tap on it does nothing and it is no button', async () => {
    const tree = await home(inUsdt());
    const { props } = balance(tree, 'Total balance 1,745.80 USDT');
    expect(props.onPress).toBeUndefined();
    expect(props.accessibilityRole).toBe('text');
    expect(props.accessibilityHint).toBeUndefined();
    // Held, it is hidden as a bitcoin balance is.
    await act(async () => props.onLongPress());
    expect(balance(tree, copy.home.balanceHidden)).toBeDefined();
    expect(allText(tree)).not.toMatch(/USDT|1,745|174580|1745/);
    await leave(tree);
  });

  test.each<[string, Parameters<typeof snapshotOf>[0], string]>([
    [
      'whose units nobody has read yet',
      {
        assets: {
          assetBalance: null,
          assetError: { code: 'NOT_READY', message: 'Not ready yet.' },
        },
      },
      'Total balance an unknown amount of USDT',
    ],
    [
      'of an asset nobody names yet',
      {
        assets: {
          unit: 'unknown',
          assetBalance: null,
          assetError: { code: 'NOT_READY', message: 'Not ready yet.' },
        },
      },
      'Total balance an unknown amount of an asset',
    ],
  ])('%s is a dash, drawn as an old one is', async (_name, over, said) => {
    const tree = await home(inUsdt(over));
    expect(balance(tree, said).props.accessibilityValue).toEqual({
      text: 'Not ready yet.',
    });
    expect(total(tree).findByType(Odometer).props.stale).toBe(true);
    expect(tree.root.findByType(Vessel).props.stale).toBe(true);
    expect(drawnIn(total(tree))).toMatch(/^-/);
    expect(allText(tree)).not.toMatch(/₿|\bsats\b|\bBTC\b/);
    await leave(tree);
  });

  test('of an asset with no name goes by its short ID', async () => {
    const bare = assetUnitOf({ name: null, ticker: null, decimals: null });
    const tree = await home(inUsdt({ assets: { unit: bare } }));
    expect(
      balance(tree, `Total balance 174,580 asset ${bare.shortId}`),
    ).toBeDefined();
    expect(drawnIn(total(tree))).toContain('#');
    await leave(tree);
  });

  /** All that a tree draws and says, with how each part is drawn. */
  const everything = (tree: ReactTestRenderer) =>
    tree.root
      .findAll(node => typeof node.type === 'string')
      .map(({ type, props }) => [
        type,
        StyleSheet.flatten(props.style),
        Object.entries(props).filter(([name]) => /^accessibility/.test(name)),
      ]);

  test('of a bitcoin wallet is drawn as before, whatever else the wallet can', async () => {
    const plain = await home(bitcoin());
    const before = everything(plain);
    await leave(plain);
    for (const over of [
      { wallet: { ...MAINNET, assets: true as const } },
      { assets: { unit: null, assetBalance: null, conversion: null } },
      {
        assets: {
          unit: null,
          assetBalance: null,
          assetError: { code: 'NOT_READY', message: 'Not ready yet.' },
        },
      },
      { assets: { assetsOnChain: [{ unit: usdt, units: '5' }] } },
    ]) {
      const tree = await home(bitcoin(over));
      expect(everything(tree)).toEqual(before);
      await leave(tree);
    }
  });
});

describe('the circles for what cannot be done now', () => {
  const NAMES = [copy.home.send, copy.home.scan, copy.home.receive];
  const TIMEOUT = assetMessage('ASSETS_TIMEOUT');
  const switched = conversionOf('confirming').message;

  test.each<[string, WalletSnapshot, (string | null)[]]>([
    ['an asset', inUsdt(), [CANNOT_SEND, CANNOT_SEND, null]],
    [
      'an asset and a primary that is away',
      primaryAway(),
      [CANNOT_SEND, CANNOT_SEND, AWAY],
    ],
    ['an asset nobody names', nameless(), [TIMEOUT, TIMEOUT, TIMEOUT]],
    ['a switch', switching(), [switched, switched, switched]],
    ['bitcoin', bitcoin(), [null, null, null]],
  ])('say why with %s, and lead there', async (_name, read, why) => {
    const tree = await mount(<OnCanvas read={read} />);
    NAMES.forEach((name, at) => {
      const circle = find(tree, name)!;
      if (why[at]) {
        expect(circle.props.accessibilityValue).toEqual({ text: why[at] });
        expect(circle.props.accessibilityHint).toBe(copy.home.opensSettings);
      } else {
        expect(circle.props.accessibilityHint).not.toBe(
          copy.home.opensSettings,
        );
      }
      // It acts, so it is not said to be out of use.
      expect(circle.props.accessibilityState).toEqual({ disabled: false });
    });
    for (const reason of new Set(why)) {
      expect(
        whispers(tree).filter(({ label, on }) => on && label === reason),
      ).toHaveLength(
        reason === null
          ? 0
          : why.filter(one => one === reason).length +
              (read.conversion ? 1 : 0),
      );
    }
    for (const [at, name] of NAMES.entries()) {
      if (!why[at]) continue;
      await press(tree, name);
      expect(stage.state.scene).toMatchObject(WHY);
      await act(async () => stage.actions.back());
    }
    await leave(tree);
  });

  test('name no asset of a hidden balance', async () => {
    const tree = await mount(<OnCanvas read={inUsdt()} />);
    await act(async () =>
      balance(tree, 'Total balance 1,745.80 USDT').props.onLongPress(),
    );
    expect(find(tree, copy.home.send)!.props.accessibilityValue).toEqual({
      text: 'This version of Chicory cannot send this asset yet.',
    });
    await leave(tree);
  });

  test('lead there with an old balance too, which a refresh would not open', async () => {
    const tree = await mount(<OnCanvas read={primaryAway()} stale />);
    for (const name of [copy.home.send, copy.home.receive]) {
      await press(tree, name);
      expect(stage.state.scene).toMatchObject(WHY);
      await act(async () => stage.actions.back());
    }
    expect(session.manualRefresh).not.toHaveBeenCalled();
    await leave(tree);
  });

  test('refresh an old balance first where the way itself is open', async () => {
    const tree = await mount(<OnCanvas read={inUsdt()} stale />);
    await press(tree, copy.home.receive);
    expect(stage.state.scene.name).toBe('home');
    expect(session.manualRefresh).toHaveBeenCalledTimes(1);
    await leave(tree);
  });
});

describe('a switch under way', () => {
  test('keeps the old balance over the slow meter, which leads to it', async () => {
    const tree = await mount(<OnCanvas read={switching()} />);
    expect(balance(tree, 'Total balance 261,500 sats')).toBeDefined();
    const pill = find(tree, 'Switching')!;
    expect(pill.props.accessibilityRole).toBe('button');
    expect(pill.props.accessibilityValue).toEqual({
      text: conversionOf('confirming').message,
    });
    expect(tree.root.findByType(Vessel).props.look).toEqual(
      switchVisual(conversionOf('confirming')),
    );
    await press(tree, 'Switching');
    expect(stage.state.scene).toMatchObject({ name: 'settings', row: 'unit' });
    // It was asked for, not refused.
    expect(stage.state.scene).not.toHaveProperty('refused');
    await leave(tree);
  });

  test.each([
    ['in bitcoin', switching(), 'Total balance 261,500 sats'],
    [
      'in an asset',
      inUsdt({
        assets: {
          conversion: conversionOf('agreeing', {
            gives: { unit: usdt, units: '174580' },
            gets: { unit: null, sats: 90_000 },
          }),
        },
      }),
      'Total balance 1,745.80 USDT',
    ],
  ])('tells no amount of a hidden balance %s', async (_name, read, said) => {
    const tree = await mount(<OnCanvas read={read} />);
    const { props } = balance(tree, said);
    await act(async () => props.onLongPress());
    expect(find(tree, 'Switching')).toBeDefined();
    expect(allText(tree)).not.toMatch(/\d,\d{3}|\d\.\d|\d{4}|USDT|sats/);
    await leave(tree);
  });

  test('is felt and said once as it begins, and again as it stops', async () => {
    const warned = jest.spyOn(haptics, 'warning');
    const ticked = jest.spyOn(haptics, 'tick');
    const tree = await mount(<OnCanvas read={bitcoin()} />);
    warned.mockClear();
    ticked.mockClear();
    await show(tree, switching());
    expect(ticked).toHaveBeenCalledTimes(1);
    await show(
      tree,
      bitcoin({ assets: { conversion: conversionOf('confirming') } }),
    );
    expect(ticked).toHaveBeenCalledTimes(1);
    expect(warned).not.toHaveBeenCalled();
    await show(
      tree,
      bitcoin({ assets: { conversion: conversionOf('stuck') } }),
    );
    expect(warned).toHaveBeenCalledTimes(1);
    expect(ticked).toHaveBeenCalledTimes(1);
    expect(tree.root.findByType(Vessel).props.look.tone).toBe('honey');
    expect(find(tree, 'Switch needs attention')).toBeDefined();
    await leave(tree);
  });
});
