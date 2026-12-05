import React from 'react';
import { Text } from 'react-native';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import App from '../App';
import * as DeviceWallet from '../src/embedded/client';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import { defaultPreferences } from '../src/services/networks';
import HapticFeedback from 'react-native-haptic-feedback';
import { haptics } from '../src/design/haptics';
import { WhisperProvider } from '../src/glyphs/Whisper';
import { setHapticsEnabled } from '../src/services/haptics';
import {
  AUTO_PAY_OFF,
  autoPayNow,
  setAutoPayPreference,
} from '../src/services/autoPayPreference';
import { LockScreen } from '../src/scenes/phases/Locked';
import { Canvas } from '../src/stage/Canvas';
import { SceneSlot } from '../src/stage/panes/SceneSlot';
import { meaning } from '../test-support/query';
import { activePhase } from '../test-support/scene';

const LOCATION = 'com.chicory.wallet.location';
const SESSION = 'com.beignet.wallet.last-session';
const LOCK = 'com.beignet.wallet.lock';
const GUARD = 'com.beignet.wallet.lock-guard';
const HAPTICS = 'com.beignet.wallet.haptics';
const AUTO_PAY = 'com.beignet.wallet.auto-pay';

function strings(children: unknown, out: string[] = []): string[] {
  if (typeof children === 'string' || typeof children === 'number')
    out.push(String(children));
  else if (Array.isArray(children)) children.forEach(c => strings(c, out));
  else if (children && typeof children === 'object')
    strings(
      (children as { props?: { children?: unknown } }).props?.children,
      out,
    );
  return out;
}
const text = (tree: ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .flatMap(node => strings(node.props.children))
    .join(' | ');
const label = (tree: ReactTestRenderer, value: string) =>
  tree.root
    .findAllByProps({ accessibilityLabel: value })
    .find(node => typeof node.props.onPress === 'function');

let records: Map<string, string>;

beforeEach(() => {
  jest.clearAllMocks();
  records = new Map();
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : (false as never),
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_u, value, options) => {
      records.set((options as { service: string }).service, value as string);
      return { service: 'test' } as never;
    });
  jest.mocked(Keychain.getAllGenericPasswordServices).mockResolvedValue([]);
});

function deviceClient() {
  const client = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  const wallet = {
    id: 'saved-regtest',
    name: 'My saved wallet',
    network: 'regtest' as const,
    status: 'running',
  };
  client.listWallets = jest.fn().mockResolvedValue([wallet]);
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn(async () => ({
    ...(await new DemoWalletClient().snapshot()),
    wallet,
    demo: false,
  }));
  return client;
}

test('an enabled lock holds the wallet back until it is unlocked', async () => {
  records.set(LOCK, 'on');
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(deviceClient());
  jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(defaultPreferences());
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    // The lock screen shows, and nothing about the wallet is on it or
    // spoken from it.
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(meaning(tree)).toContain('Locked');
    expect(meaning(tree)).not.toContain('My saved wallet');
    // A long press can summon a whisper here too.
    expect(
      tree.root.findByType(WhisperProvider).findAllByType(LockScreen),
    ).toHaveLength(1);
    // The lock is drawn last, over whatever arrives as it opens, and no
    // phase and no canvas is drawn under it.
    const lock = tree.root.findByType(LockScreen);
    const drawn = lock.parent!.children;
    expect(drawn[drawn.length - 1]).toBe(lock);
    expect(tree.root.findAllByType(SceneSlot)).toHaveLength(0);
    expect(tree.root.findAllByType(Canvas)).toHaveLength(0);
    // Crucially the vault is never opened, so no engine runs for someone who
    // has not authenticated.
    expect(opened).not.toHaveBeenCalled();

    // Authenticating releases it: the guard read now succeeds.
    records.set(GUARD, 'guard');
    await act(async () => {
      await label(tree, 'Unlock')!.props.onPress();
    });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(activePhase(tree)).not.toBe('locked');
    expect(meaning(tree)).not.toContain('Chicory is locked.');
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(0);
  } finally {
    await act(async () => tree?.unmount());
    jest.restoreAllMocks();
  }
});

test('haptics turned off in Settings stay off from launch', async () => {
  records.set(HAPTICS, 'off');
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    haptics.tick();
    expect(HapticFeedback.trigger).not.toHaveBeenCalled();
    await act(async () => tree!.unmount());
    tree = undefined;

    // Nothing saved means on. They are still off from the launch before, so
    // only a launch that reads the store and applies what it finds there can
    // turn them back on.
    records.delete(HAPTICS);
    haptics.tick();
    expect(HapticFeedback.trigger).not.toHaveBeenCalled();
    await act(async () => {
      tree = create(<App />);
    });
    expect(Keychain.getGenericPassword).toHaveBeenCalledWith(
      expect.objectContaining({ service: HAPTICS }),
    );
    haptics.tick();
    expect(HapticFeedback.trigger).toHaveBeenCalledTimes(1);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    setHapticsEnabled(true);
    jest.restoreAllMocks();
  }
});

test('Auto-pay is read as the app opens, before Settings is ever shown', async () => {
  records.set(AUTO_PAY, JSON.stringify({ on: true, share: 30 }));
  let tree: ReactTestRenderer | undefined;
  try {
    expect(autoPayNow()).toEqual({ on: false, share: 50, tapToPay: false });
    await act(async () => {
      tree = create(<App />);
    });
    expect(autoPayNow()).toEqual({ on: true, share: 30, tapToPay: false });
    // Nothing saved reads as off at the next launch.
    await act(async () => tree!.unmount());
    tree = undefined;
    records.delete(AUTO_PAY);
    await act(async () => {
      tree = create(<App />);
    });
    expect(autoPayNow()).toEqual({ on: false, share: 50, tapToPay: false });
  } finally {
    if (tree) await act(async () => tree!.unmount());
    await setAutoPayPreference(AUTO_PAY_OFF);
    jest.restoreAllMocks();
  }
});

test('a refused unlock keeps the wallet closed and says so', async () => {
  records.set(LOCK, 'on');
  const opened = jest.spyOn(DeviceWallet, 'openDeviceWallet');
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    await act(async () => {
      await label(tree, 'Unlock')!.props.onPress();
    });
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(meaning(tree)).toContain('stays locked until this is confirmed');
    expect(opened).not.toHaveBeenCalled();
  } finally {
    await act(async () => tree?.unmount());
    jest.restoreAllMocks();
  }
});

test.each([
  ['an existing installation without a pairing preference', undefined],
  ['a saved phone selection', { mode: 'phone' }],
  ['the old wallet chooser', { mode: 'choose' }],
])(
  '%s opens straight into the saved local wallet',
  async (_case, selection) => {
    if (selection) records.set(LOCATION, JSON.stringify(selection));
    records.set(
      SESSION,
      JSON.stringify({
        mode: 'device',
        network: 'regtest',
        walletId: 'saved-regtest',
        locked: false,
      }),
    );
    jest
      .spyOn(DeviceWallet, 'openDeviceWallet')
      .mockResolvedValue(deviceClient());
    jest
      .spyOn(DeviceWallet, 'loadDevicePreferences')
      .mockResolvedValue(defaultPreferences());
    let tree!: ReactTestRenderer;
    try {
      await act(async () => {
        tree = create(<App />);
      });
      expect(text(tree)).not.toContain('Chicory is locked.');
      expect(meaning(tree)).toContain('Total balance');
      expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
        'saved-regtest',
      );
      expect(label(tree, 'Scan Umbrel pairing code')).toBeUndefined();
      expect(label(tree, 'Choose wallet')).toBeUndefined();
    } finally {
      await act(async () => tree?.unmount());
      jest.restoreAllMocks();
    }
  },
);

test('a saved wallet that fails to open offers itself back, not first-run setup', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(defaultPreferences());
  jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockRejectedValue(new Error('Electrum is offline.'));
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(activePhase(tree)).toBe('saved');
    const shown = meaning(tree);
    // The wallet is here; offering to choose where a wallet should live is the
    // wrong question, and was what the app used to fall back to.
    expect(shown).toContain('could not be opened just now');
    expect(shown).toContain('Electrum is offline.');
    expect(shown).not.toContain('Bitcoin, with less to think about.');
    expect(label(tree, 'Open device wallet')).toBeDefined();
    expect(label(tree, 'Explore a preview')).toBeUndefined();
    expect(label(tree, 'Choose wallet')).toBeUndefined();
    expect(label(tree, 'Scan Umbrel pairing code')).toBeUndefined();
  } finally {
    await act(async () => tree?.unmount());
    jest.restoreAllMocks();
  }
});
