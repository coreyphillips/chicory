import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import App from '../App';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import * as DeviceWallet from '../src/embedded/client';
import { defaultPreferences, defaultProfile } from '../src/services/networks';
import { SettingsScreen } from '../src/screens/Settings';
import { SendScreen } from '../src/screens/Payments';
import { Scanner } from '../src/components/Scanner';
import { activePhase } from '../test-support/scene';

function label(tree: ReactTestRenderer, value: string) {
  return tree.root
    .findAllByProps({ accessibilityLabel: value })
    .find(item => typeof item.props.onPress === 'function')!;
}

test('a fresh install chooses the wallet location before opening a device wallet', async () => {
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  const open = jest.spyOn(DeviceWallet, 'openDeviceWallet');
  const prefs = jest.spyOn(DeviceWallet, 'loadDevicePreferences');
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(label(tree, 'Scan Umbrel pairing code')).toBeDefined();
    expect(label(tree, 'Use wallet on this phone')).toBeDefined();
    expect(open).not.toHaveBeenCalled();
    expect(prefs).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      tree.unmount();
    });
    open.mockRestore();
    prefs.mockRestore();
  }
});

/**
 * A regtest vault holding two wallets, which the launch opens on the picker.
 * The engine start a selection runs does not answer until the test lets it.
 */
async function twoWallets() {
  const wallets = [
    {
      id: 'a',
      name: 'First wallet',
      network: 'regtest' as const,
      status: 'stopped',
    },
    {
      id: 'b',
      name: 'Second wallet',
      network: 'regtest' as const,
      status: 'running',
    },
  ];
  const preferences = defaultPreferences();
  preferences.legacyNetwork = null;
  preferences.selectedNetwork = 'regtest';
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async options =>
    options?.service === 'com.chicory.wallet.location'
      ? ({ password: JSON.stringify({ mode: 'phone' }) } as never)
      : options?.service === 'com.beignet.wallet.last-session'
      ? ({
          service: 'test',
          username: 'beignet-session',
          password: JSON.stringify({
            mode: 'device',
            network: 'regtest',
            locked: false,
          }),
        } as never)
      : options?.service === 'com.beignet.wallet.network-profiles'
      ? ({
          service: 'test',
          username: 'beignet-networks',
          password: JSON.stringify(preferences),
        } as never)
      : false,
  );
  const engine = { finish: () => {} };
  const device = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  device.listWallets = jest.fn().mockResolvedValue(wallets);
  const selected = jest.spyOn(device, 'selectWallet');
  const started = jest.fn(
    () =>
      new Promise<void>(resolve => {
        engine.finish = resolve;
      }),
  );
  device.startWallet = started as never;
  const sample = new DemoWalletClient();
  const value = await sample.snapshot();
  const snapshot = jest
    .fn()
    .mockResolvedValue({ ...value, wallet: wallets[0], demo: false });
  device.snapshot = snapshot as never;
  const loaded = jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(preferences);
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(device);
  return {
    engine,
    selected,
    started,
    snapshot,
    restore: () => {
      loaded.mockRestore();
      opened.mockRestore();
      selected.mockRestore();
    },
  };
}

test('a pending wallet start refuses a second selection, and keeps its lock live', async () => {
  const { engine, selected, started, snapshot, restore } = await twoWallets();
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    const openA = label(tree, 'Open First wallet').props.onPress;
    const openB = label(tree, 'Open Second wallet').props.onPress;
    expect(activePhase(tree)).toBe('picker');
    await act(async () => {
      openA();
    });
    expect(started).toHaveBeenCalledTimes(1);
    // The chosen wallet is opening, so the picker has given way to its page.
    expect(activePhase(tree)).toBe('loading');
    expect(
      tree.root.findAllByProps({ accessibilityLabel: 'Open Second wallet' }),
    ).toHaveLength(0);
    // A wallet that never answers must still be closable.
    expect(label(tree, 'Lock device wallet').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    // Also exercise an already-captured handler: a second selection is
    // refused while the first one's wallet starts.
    await act(async () => {
      openB();
    });
    expect(selected).toHaveBeenCalledTimes(1);
    expect(selected).toHaveBeenCalledWith('a');
    await act(async () => {
      engine.finish();
    });
    expect(activePhase(tree)).toBe('wallet');
    expect(snapshot).toHaveBeenCalled();
  } finally {
    await act(async () => {
      tree?.unmount();
    });
    restore();
  }
});

test('a wallet chosen in the picker locks while its engine starts', async () => {
  const { engine, snapshot, restore } = await twoWallets();
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    await act(async () => {
      label(tree, 'Open First wallet').props.onPress();
    });
    expect(activePhase(tree)).toBe('loading');
    await act(async () => {
      await label(tree, 'Lock device wallet').props.onPress();
    });
    expect(activePhase(tree)).toBe('saved');
    const sessions = jest
      .mocked(Keychain.setGenericPassword)
      .mock.calls.filter(([, , options]) =>
        options?.service === 'com.chicory.wallet.location'
          ? ({ password: JSON.stringify({ mode: 'phone' }) } as never)
          : options?.service === 'com.beignet.wallet.last-session',
      )
      .map(([, value]) => JSON.parse(value));
    expect(sessions[sessions.length - 1]).toEqual({
      mode: 'device',
      network: 'regtest',
      walletId: 'a',
      locked: true,
    });
    expect(label(tree, 'Open device wallet').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    // The start the lock replaced ends, and its reading goes nowhere.
    await act(async () => {
      engine.finish();
    });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(activePhase(tree)).toBe('saved');
  } finally {
    await act(async () => {
      tree?.unmount();
    });
    restore();
  }
});

test('network switching waits for local engine closure before opening a different wallet namespace', async () => {
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      options?.service === 'com.chicory.wallet.location'
        ? ({ password: JSON.stringify({ mode: 'phone' }) } as never)
        : false,
    );
  const preferences = defaultPreferences();
  preferences.legacyNetwork = null;
  const target = {
    ...defaultProfile('regtest'),
    electrum: { host: 'localhost', port: 60001, tls: false },
  };
  const wallet = {
    id: 'local-mainnet',
    name: 'Local mainnet',
    network: 'mainnet' as const,
    status: 'running',
  };
  let closeFinished!: () => void;
  const close = jest.fn(
    () =>
      new Promise<void>(resolve => {
        closeFinished = resolve;
      }),
  );
  const local = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close },
  });
  local.listWallets = jest.fn().mockResolvedValue([wallet]);
  local.startWallet = jest.fn().mockResolvedValue(undefined);
  local.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet,
    demo: false,
  });
  const next = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  next.listWallets = jest.fn().mockResolvedValue([]);
  const loaded = jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(preferences);
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(local)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    // Nothing is tapped to get here: the launch opens the wallet itself.
    await act(async () => {
      label(tree, 'Settings').props.onPress();
    });
    let switching!: Promise<void>;
    await act(async () => {
      switching = tree.root.findByType(SettingsScreen).props.onNetwork(target);
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(wallet.network).toBe('mainnet');
    await act(async () => {
      closeFinished();
      await switching;
    });
    expect(opened).toHaveBeenLastCalledWith(target, expect.any(Function), {
      existingOnly: false,
      allowEmpty: true,
    });
    // Regtest has no primary node in its profile, so no wallet is invented for
    // it: the shared client refuses one without a node, and the picker is
    // where a wallet gets made once the node is set.
    expect(activePhase(tree)).toBe('picker');
    expect(label(tree, 'Create a wallet')).toBeDefined();
    expect(
      tree.root.findAllByProps({ accessibilityLabel: 'Open Local mainnet' }),
    ).toHaveLength(0);
  } finally {
    await act(async () => {
      tree?.unmount();
    });
    loaded.mockRestore();
    opened.mockRestore();
  }
});

test('a paid or abandoned request never greets the next Send, and a code scanned from home opens Send with it', async () => {
  const wallet = {
    id: 'scan-wallet',
    name: 'Scan wallet',
    network: 'regtest' as const,
    status: 'running',
  };
  const preferences = defaultPreferences();
  preferences.legacyNetwork = null;
  preferences.selectedNetwork = 'regtest';
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async options =>
    options?.service === 'com.chicory.wallet.location'
      ? ({ password: JSON.stringify({ mode: 'phone' }) } as never)
      : options?.service === 'com.beignet.wallet.last-session'
      ? ({
          password: JSON.stringify({
            mode: 'device',
            network: 'regtest',
            walletId: 'scan-wallet',
            locked: false,
          }),
        } as never)
      : options?.service === 'com.beignet.wallet.network-profiles'
      ? ({ password: JSON.stringify(preferences) } as never)
      : false,
  );
  const device = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  device.listWallets = jest.fn().mockResolvedValue([wallet]);
  device.startWallet = jest.fn().mockResolvedValue(undefined);
  device.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet,
    demo: false,
  });
  device.send = jest.fn();
  const loaded = jest
    .spyOn(DeviceWallet, 'loadDevicePreferences')
    .mockResolvedValue(preferences);
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(device);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  // A scanned code or a tapped link only prefills Send. The camera opens
  // over home, and what it reads opens Send.
  await act(async () => {
    label(tree, 'Scan a payment request').props.onPress();
  });
  expect(tree.root.findAllByType(Scanner)).toHaveLength(1);
  await act(async () => {
    tree.root.findByType(Scanner).props.onDetected('lnbc-scanned');
  });
  expect(tree.root.findAllByType(Scanner)).toHaveLength(0);
  expect(
    tree.root
      .findAllByProps({ accessibilityLabel: 'Payment request or address' })
      .find(item => typeof item.props.onChangeText === 'function')!.props.value,
  ).toBe('lnbc-scanned');
  // Leaving through "View activity" clears the request like closing does.
  await act(async () => {
    tree.root.findByType(SendScreen).props.onActivity();
  });
  await act(async () => {
    label(tree, 'Close').props.onPress();
  });
  await act(async () => {
    label(tree, 'Send').props.onPress();
  });
  expect(tree.root.findByType(SendScreen).props.initialRequest).toBe('');
  expect(tree.root.findAllByType(Scanner)).toHaveLength(0);
  expect(device.send).not.toHaveBeenCalled();
  await act(async () => {
    tree.unmount();
  });
  loaded.mockRestore();
  opened.mockRestore();
});
