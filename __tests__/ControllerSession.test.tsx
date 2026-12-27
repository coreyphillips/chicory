import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { Pairing } from '../src/scenes/settings/WalletLocation';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import * as Keychain from 'react-native-keychain';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import App from '../App';
import { Scanner } from '../src/components/Scanner';
import * as Embedded from '../src/embedded/client';
import * as Iroh from '../src/services/controllerTransport';
import { Canvas } from '../src/stage/Canvas';
import { LockScreen } from '../src/scenes/phases/Locked';
import { defaultPreferences } from '../src/services/networks';
import { controllerWallet } from '../src/services/controllerWallet';
import type { ControllerProfile } from '../src/services/controllerSelection';

const location = 'com.chicory.wallet.location';
const legacy = 'com.beignet.wallet.last-session';
const host = 'a'.repeat(64);
const key = 'Z'.repeat(43) + '=';
const profile: ControllerProfile = {
  host,
  walletId: 'umbrel01',
  name: 'Kitchen wallet',
  network: 'regtest',
  deviceSecret: key,
  relay: 'https://relay.example',
  addresses: [],
  notes: { file: 'Z'.repeat(43), key },
};
const grant = {
  walletId: profile.walletId,
  name: profile.name,
  network: 'regtest',
  state: 'approved',
  permissions: { spend: true },
};
const scan =
  'chicory://pair?v=1&host=' +
  host +
  '&relay=https%3A%2F%2Frelay.example&wallet=umbrel01&network=regtest&invite=' +
  'A'.repeat(43) +
  '&expires=';

function button(tree: ReactTestRenderer, label: string) {
  return tree.root
    .findAllByProps({ accessibilityLabel: label })
    .find(item => typeof item.props.onPress === 'function')!;
}

test('pre-wallet Network settings scans and cancels a pairing without opening a phone wallet', async () => {
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  // Mobile normally attempts local setup on launch. If its network settings are
  // unavailable, that existing first-run settings surface can still pair.
  const preferences = jest
    .spyOn(Embedded, 'loadDevicePreferences')
    .mockRejectedValue(new Error('Network settings unavailable'));
  const open = jest.spyOn(Embedded, 'openDeviceWallet');
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(button(tree, 'Scan Umbrel pairing code')).toBeUndefined();
    await act(async () => {
      button(tree, 'Network settings').props.onPress();
    });
    await act(async () => {
      button(tree, 'Scan Umbrel pairing code').props.onPress();
    });
    expect(tree.root.findByType(Scanner).props.purpose).toBe('controller');
    await act(async () => {
      tree.root.findByType(Scanner).props.onCancel();
    });
    expect(tree.root.findAllByType(Scanner)).toHaveLength(0);
    expect(button(tree, 'Scan Umbrel pairing code')).toBeDefined();
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      tree?.unmount();
    });
    open.mockRestore();
    preferences.mockRestore();
  }
});

test('Settings pairs directly, resumes Umbrel on launch and returns to the existing phone wallet', async () => {
  const record = JSON.stringify({
    mode: 'device',
    network: 'mainnet',
    walletId: 'existing',
    locked: false,
  });
  const records = new Map([[legacy, record]]);
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : false,
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_user, value, options) => {
      records.set(options!.service!, value);
      return { service: options!.service! } as never;
    });
  const open = jest.spyOn(Embedded, 'openDeviceWallet');
  const preferences = jest.spyOn(Embedded, 'loadDevicePreferences');
  const generate = jest
    .spyOn(Iroh, 'generateControllerKey')
    .mockReturnValue(key);
  const snapshot = await new DemoWalletClient().snapshot();
  snapshot.wallet = {
    ...snapshot.wallet,
    name: profile.name,
    network: profile.network,
    id: profile.walletId,
  };
  // Both balances are deliberately different. The stored phone selection is reused.
  const local = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  const wallet = {
    ...snapshot.wallet,
    id: 'existing',
    network: 'mainnet' as const,
    name: 'Phone wallet',
  };
  const balance = { ...snapshot.balance, spendableSats: 123456 };
  local.listWallets = jest.fn().mockResolvedValue([wallet]);
  local.startWallet = jest.fn().mockResolvedValue(undefined);
  local.snapshot = jest
    .fn()
    .mockResolvedValue({ ...snapshot, wallet, balance });
  open.mockResolvedValue(local);
  preferences.mockResolvedValue(defaultPreferences());
  let approve!: (status: typeof grant) => void;
  let confirmed = false;
  let reachable = true;
  const request = jest.fn(async (p: { op: string; action?: string }) => {
    if (!reachable) throw new Error('Umbrel is offline.');
    if (p.op === 'claim') return { pending: true, code: '086429' };
    if (p.op === 'status')
      return confirmed
        ? grant
        : new Promise(resolve => {
            approve = resolve;
          });
    if (p.action === 'snapshot') return snapshot;
    throw new Error('Unexpected request');
  });
  const close = jest.fn(async () => {});
  const transport = jest
    .spyOn(Iroh, 'createControllerTransport')
    .mockReturnValue({ request: request as never, close });
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
      'existing',
    );
    expect(button(tree, 'Scan Umbrel pairing code')).toBeUndefined();
    expect(open).toHaveBeenCalledTimes(1);
    const localSelection = records.get(legacy);
    await act(async () => {
      button(tree, 'Settings').props.onPress();
    });
    await act(async () => {
      button(tree, 'Scan Umbrel pairing code').props.onPress();
    });
    expect(tree.root.findByType(Scanner).props.purpose).toBe('controller');
    await act(async () => {
      tree.root.findByType(Scanner).props.onCancel();
    });
    expect(button(tree, 'Scan Umbrel pairing code')).toBeDefined();
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
      'existing',
    );
    open.mockClear();
    preferences.mockClear();
    await act(async () => {
      button(tree, 'Scan Umbrel pairing code').props.onPress();
    });
    await act(async () => {
      tree.root
        .findByType(Scanner)
        .props.onDetected(scan + (Date.now() + 60000), 'camera');
    });
    const code = tree.root
      .findAllByType(Text)
      .find(item => item.props.accessibilityLabel === 'Pairing code 0 8 6 4 2 9');
    expect(code?.props).toMatchObject({
      children: '086429',
      numberOfLines: 1,
      adjustsFontSizeToFit: true,
      selectable: true,
    });
    const style = StyleSheet.flatten(code!.props.style);
    expect(style.lineHeight).toBeUndefined();
    expect(style.paddingVertical).toBeGreaterThan(0);
    expect(records.has(location)).toBe(false);
    await act(async () => {
      confirmed = true;
      approve(grant);
    });
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
      profile.walletId,
    );
    expect(JSON.parse(records.get(location)!)).toEqual({
      mode: 'umbrel',
      profile,
    });
    expect(records.get(location)).not.toContain('"invite"');
    await act(async () => {
      tree.unmount();
    });
    await act(async () => {
      tree = create(<App />);
    });
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.network).toBe(
      'regtest',
    );
    expect(request.mock.calls.filter(([p]) => p.op === 'claim')).toHaveLength(
      1,
    );
    expect(records.get(legacy)).toBe(localSelection);
    expect(open).not.toHaveBeenCalled();
    expect(preferences).not.toHaveBeenCalled();

    await act(async () => {
      tree.unmount();
    });
    reachable = false;
    await act(async () => {
      tree = create(<App />);
    });
    expect(button(tree, 'Reconnect')).toBeDefined();
    expect(open).not.toHaveBeenCalled();
    expect(preferences).not.toHaveBeenCalled();

    expect(button(tree, 'Use wallet on this phone')).toBeUndefined();
    await act(async () => button(tree, 'Settings').props.onPress());
    await act(async () => {
      button(tree, 'Use wallet on this phone').props.onPress();
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
      'existing',
    );
    expect(
      tree.root.findByType(Canvas).props.snapshot.balance.spendableSats,
    ).toBe(123456);
    expect(JSON.parse(records.get(location)!)).toEqual({
      mode: 'phone',
      profile,
    });
    await act(async () => {
      button(tree, 'Settings').props.onPress();
    });
    // Another wallet can be paired beside the one that is.
    expect(button(tree, 'Scan Umbrel pairing code')).toBeDefined();
    reachable = true;
    await act(async () => {
      button(tree, 'Open paired Umbrel wallet').props.onPress();
    });
    expect(tree.root.findByType(Canvas).props.snapshot.wallet.id).toBe(
      profile.walletId,
    );
    expect(
      request.mock.calls.filter(([message]) => message.op === 'claim'),
    ).toHaveLength(1);
  } finally {
    await act(async () => {
      tree.unmount();
    });
    transport.mockRestore();
    generate.mockRestore();
    preferences.mockRestore();
    open.mockRestore();
  }
});

test('polling resumes with the same claimed key after losing the relay or locking the phone, and a failed save can be retried', async () => {
  jest.useFakeTimers();
  const generate = jest
    .spyOn(Iroh, 'generateControllerKey')
    .mockReturnValue(key);
  const invitation = Iroh.parseControllerInvitation(
    scan + (Date.now() + 60000),
  );
  const offline = Object.assign(new Error('Relay disconnected'), {
    code: 'CONTROLLER_OFFLINE',
  });
  const request = jest
    .fn()
    .mockResolvedValueOnce({ pending: true, code: '654321' })
    .mockRejectedValueOnce(offline)
    .mockResolvedValueOnce({ ...grant, state: 'pending' })
    .mockResolvedValueOnce(grant);
  const transport = jest
    .spyOn(Iroh, 'createControllerTransport')
    .mockReturnValue({
      request,
      close: jest.fn().mockResolvedValue(undefined),
    });
  const save = jest
    .fn()
    .mockRejectedValueOnce(new Error('Keychain unavailable'))
    .mockResolvedValue(undefined);
  const render = (paused: boolean) => (
    <Pairing
      invite={invitation}
      deviceSecret={key}
      paused={paused}
      onCancel={jest.fn()}
      onApproved={save}
    />
  );
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(render(false));
    });
    expect(request.mock.calls.map(([message]) => message.op)).toEqual([
      'claim',
      'status',
    ]);
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => {
      tree.update(render(true));
    });
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => {
      tree.update(render(false));
    });
    expect(request.mock.calls.map(([message]) => message.op)).toEqual([
      'claim',
      'status',
      'status',
      'status',
    ]);
    expect(save).toHaveBeenCalledTimes(1);
    const approved = save.mock.calls[0][0];
    expect(approved).toEqual(profile);
    await act(async () => {
      button(tree, 'Retry saving pairing').props.onPress();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toBe(approved);
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => {
      tree?.unmount();
    });
    transport.mockRestore();
    generate.mockRestore();
    jest.useRealTimers();
  }
});

test('read-only controllers cannot submit payments and an ambiguous send is held without retry', async () => {
  const request = jest
    .fn()
    .mockRejectedValue(
      Object.assign(new Error('Lost reply'), { code: 'RESULT_UNCERTAIN' }),
    );
  const transport = { request, close: jest.fn() };
  const review = { id: 'quote', amountSats: 150, feeSats: 2 } as never;
  const readOnly = controllerWallet(profile, transport, () => false);
  await expect(readOnly.send(review)).rejects.toThrow('permission');
  await expect(readOnly.getRecoveryPhrase()).rejects.toThrow('Umbrel');
  expect(request).not.toHaveBeenCalled();
  const wallet = controllerWallet(profile, transport, () => true);
  await expect(wallet.send(review)).resolves.toMatchObject({
    status: 'uncertain',
    id: 'quote',
  });
  expect(request).toHaveBeenCalledTimes(1);
});

test('a locked paired launch opens its transport only after authentication', async () => {
  const records = new Map([
    ['com.beignet.wallet.lock', 'on'],
    [location, JSON.stringify({ mode: 'umbrel', profile })],
  ]);
  jest
    .mocked(Keychain.getGenericPassword)
    .mockClear()
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : false,
    );
  const open = jest.spyOn(Embedded, 'openDeviceWallet');
  const bind = jest.spyOn(Iroh, 'createControllerTransport').mockReturnValue({
    request: jest.fn().mockRejectedValue(new Error('Umbrel offline')),
    close: jest.fn(async () => {}),
  });
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);
    expect(bind).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(Keychain.getGenericPassword).not.toHaveBeenCalledWith(
      expect.objectContaining({ service: location }),
    );
    records.set('com.beignet.wallet.lock-guard', 'guard');
    await act(async () => {
      await tree.root.findByType(LockScreen).props.onUnlock();
    });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      tree.unmount();
    });
    bind.mockRestore();
    open.mockRestore();
  }
});

test('a slow or unreadable saved selection cannot start a second wallet', async () => {
  let answer!: (value: { password: string }) => void;
  const pending = new Promise<{ password: string }>(resolve => {
    answer = resolve;
  });
  let repaired = false;
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async options => {
    if (options?.service !== location) return false;
    return (
      repaired
        ? { password: JSON.stringify({ mode: 'umbrel', profile }) }
        : await pending
    ) as never;
  });
  const open = jest.spyOn(Embedded, 'openDeviceWallet');
  const bind = jest.spyOn(Iroh, 'createControllerTransport').mockReturnValue({
    request: jest.fn().mockRejectedValue(new Error('Umbrel offline')),
    close: jest.fn(async () => {}),
  });
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(<App />);
    });
    expect(open).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
    await act(async () => answer({ password: '{"mode":"umbrel"}' }));
    expect(button(tree, 'Retry')).toBeDefined();
    expect(button(tree, 'Scan Umbrel pairing code')).toBeUndefined();
    expect(bind).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    repaired = true;
    await act(async () => button(tree, 'Retry').props.onPress());
    expect(button(tree, 'Reconnect')).toBeDefined();
    expect(bind).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => tree?.unmount());
    bind.mockRestore();
    open.mockRestore();
  }
});
