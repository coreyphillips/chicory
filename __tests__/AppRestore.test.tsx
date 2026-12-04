import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { AppState, FlatList, Text } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { DemoWalletClient, EmbeddedWalletClient } from '@beignet/wallet-core';
import type { Activity, WalletSnapshot } from '@beignet/wallet-core';
import App from '../App';
import * as DeviceWallet from '../src/embedded/client';
import { defaultPreferences } from '../src/services/networks';
import { Transit } from '../src/scenes/phases/Transit';
import { NetworkSettings } from '../src/screens/NetworkSettings';
import { SettingsScreen } from '../src/screens/Settings';
import { eraseDeviceStorage } from '../src/embedded/storage';
import type { Phase } from '../src/stage/phase';
import {
  clearDiagnostics,
  recentDiagnostics,
} from '../src/services/diagnosticLog';
import { activityOf, receiptOf } from '../test-support/fixtures';
import {
  allText,
  componentName,
  meaning,
  visibleText,
} from '../test-support/query';
import { activePhase, activeScene } from '../test-support/scene';
jest.mock('../src/embedded/storage', () => ({
  eraseDeviceStorage: jest.fn().mockResolvedValue(undefined),
}));
const SESSION = 'com.beignet.wallet.last-session';
const SNAPSHOT = 'com.beignet.wallet.last-snapshot';
const PROFILES = 'com.beignet.wallet.network-profiles';
let records: Map<string, string>;
beforeEach(() => {
  jest.clearAllMocks();
  records = new Map([
    ['com.chicory.wallet.location', JSON.stringify({ mode: 'phone' })],
  ]);
  const prefs = defaultPreferences();
  prefs.legacyNetwork = null;
  prefs.profiles.regtest.electrum = {
    host: 'localhost',
    port: 60001,
    tls: false,
  };
  // These fixtures exercise the regtest wallet being created and reopened, so
  // the profile carries the primary node a real regtest setup would have. The
  // shipped default has none, because there is no node to guess at.
  prefs.profiles.regtest.primaryUri = `03${'a'.repeat(64)}@127.0.0.1:9735`;
  records.set(PROFILES, JSON.stringify(prefs));
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async options =>
      records.has(options?.service || '')
        ? ({ password: records.get(options?.service || '') } as never)
        : false,
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_name, value, options) => {
      records.set(options?.service || '', value);
      return { service: options?.service } as never;
    });
  jest.mocked(Keychain.getAllGenericPasswordServices).mockResolvedValue([]);
});
afterEach(() => {
  jest.restoreAllMocks();
  // A test that stopped short of putting the clock back must not hand fake
  // timers to the next one, nor a foregrounded app whose poll then runs.
  jest.useRealTimers();
  Object.defineProperty(AppState, 'currentState', {
    value: undefined,
    configurable: true,
  });
});
function text(tree: ReactTestRenderer) {
  return tree.root
    .findAllByType(Text)
    .map(item =>
      typeof item.props.children === 'string' ? item.props.children : '',
    )
    .join(' ');
}
function label(tree: ReactTestRenderer, value: string) {
  return tree.root
    .findAllByProps({ accessibilityLabel: value })
    .find(item => typeof item.props.onPress === 'function')!;
}
function device() {
  const client = new EmbeddedWalletClient({
    runtime: { request: jest.fn(), close: jest.fn() },
  });
  client.listWallets = jest.fn().mockResolvedValue([
    {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'stopped',
    },
  ]);
  client.startWallet = jest
    .fn()
    .mockRejectedValue(new Error('Network is offline'));
  client.snapshot = jest
    .fn()
    .mockRejectedValue(new Error('Network is offline'));
  client.createWallet = jest.fn().mockResolvedValue({
    id: 'new-regtest',
    name: 'My wallet',
    network: 'regtest',
    status: 'running',
    mnemonic: 'fixture words never shown',
  });
  return client;
}
test('fresh mount restores the exact saved device network and wallet even when startup is offline', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  // Stale host credentials must not override the last device choice.
  records.set(
    'com.beignet.wallet.connection',
    JSON.stringify({ host: 'https://unused.example', token: 'fixture' }),
  );
  const client = device();
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(opened).toHaveBeenCalledWith(
    expect.objectContaining({ network: 'regtest' }),
    expect.any(Function),
    { existingOnly: true },
  );
  expect(client.connection.walletId).toBe('saved-regtest');
  expect(activePhase(tree)).toBe('offline');
  expect(meaning(tree)).toContain('My saved wallet');
  expect(meaning(tree)).toContain('Balances are unavailable');
  // The network editor, the recovery phrase and the lock wait behind the cog.
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  expect(label(tree, 'Change network or Bitcoin server')).toBeDefined();
  expect(label(tree, 'Reveal recovery phrase')).toBeDefined();
  expect(client.createWallet).not.toHaveBeenCalled();
  await act(async () => {
    await label(tree, 'Lock device wallet').props.onPress();
  });
  expect(JSON.parse(records.get(SESSION)!)).toEqual({
    mode: 'device',
    network: 'regtest',
    walletId: 'saved-regtest',
    locked: true,
  });
  await act(async () => {
    tree.unmount();
  });
  await act(async () => {
    tree = create(<App />);
  });
  expect(label(tree, 'Open device wallet')).toBeDefined();
  expect(opened).toHaveBeenCalledTimes(1);
  expect(activePhase(tree)).toBe('saved');
  expect(meaning(tree)).toContain('Open device wallet');
  await act(async () => {
    tree.unmount();
  });
});
test('legacy installation offers its existing device wallet without opening or creating storage at startup', async () => {
  jest
    .mocked(Keychain.getAllGenericPasswordServices)
    .mockResolvedValue(['com.beignet.wallet.embedded.database-key']);
  const opened = jest.spyOn(DeviceWallet, 'openDeviceWallet');
  const preferences = jest.spyOn(DeviceWallet, 'loadDevicePreferences');
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(label(tree, 'Open device wallet')).toBeDefined();
  expect(opened).not.toHaveBeenCalled();
  expect(preferences).not.toHaveBeenCalled();
  await act(async () => {
    tree.unmount();
  });
});
test.each([true, false])(
  'legacy discovery resumes the original encrypted vault, empty=%s, without inventing backup state',
  async empty => {
    jest
      .mocked(Keychain.getAllGenericPasswordServices)
      .mockResolvedValue(['com.beignet.wallet.embedded.database-key']);
    const preferences = JSON.parse(records.get(PROFILES)!);
    preferences.selectedNetwork = 'regtest';
    jest
      .spyOn(DeviceWallet, 'loadDevicePreferences')
      .mockResolvedValue(preferences);
    const client = device();
    if (empty) client.listWallets = jest.fn().mockResolvedValue([]);
    const opened = jest
      .spyOn(DeviceWallet, 'openDeviceWallet')
      .mockResolvedValue(client);
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    expect(opened).not.toHaveBeenCalled();
    await act(async () => {
      label(tree, 'Open device wallet').props.onPress();
    });
    expect(opened).toHaveBeenCalledWith(
      preferences.profiles.regtest,
      expect.any(Function),
      { existingOnly: true, allowEmpty: true },
    );
    const session = JSON.parse(records.get(SESSION)!);
    if (empty) {
      // An empty vault gets its wallet from the defaults, and only that new
      // wallet carries a pending backup.
      expect(client.createWallet).toHaveBeenCalledTimes(1);
      expect(session.backupPending).toBe(true);
      expect(session.prepared).toBeUndefined();
      // Said by the shield tile over the phase, not written on it.
      expect(meaning(tree)).toContain('Save your recovery phrase.');
      expect(text(tree)).not.toContain('Save your recovery phrase.');
    } else {
      expect(session.backupPending).toBeUndefined();
      expect(client.createWallet).not.toHaveBeenCalled();
      expect(text(tree)).toContain('My saved wallet');
      expect(session.walletId).toBe('saved-regtest');
      expect(session.prepared).toBeUndefined();
    }
    await act(async () => {
      tree.unmount();
    });
  },
);
test('a remembered wallet identity never resumes an empty vault as fresh setup', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  client.listWallets = jest.fn().mockResolvedValue([]);
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(opened).toHaveBeenCalledWith(
    expect.objectContaining({ network: 'regtest' }),
    expect.any(Function),
    { existingOnly: true },
  );
  expect(activePhase(tree)).toBe('saved');
  expect(meaning(tree)).toContain('No new wallet was created');
  expect(label(tree, 'Create a wallet')).toBeUndefined();
  expect(client.createWallet).not.toHaveBeenCalled();
  expect(JSON.parse(records.get(SESSION)!).walletId).toBe('saved-regtest');
  await act(async () => {
    tree.unmount();
  });
});
test('restore storage errors stay visible and never fall back to creating an empty wallet', async () => {
  const saved = {
    mode: 'device',
    network: 'regtest',
    walletId: 'saved-regtest',
    locked: false,
  };
  records.set(SESSION, JSON.stringify(saved));
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockRejectedValue(new Error('Saved encryption key unavailable'));
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('saved');
  expect(meaning(tree)).toContain('Saved encryption key unavailable');
  expect(label(tree, 'Open device wallet')).toBeDefined();
  expect(
    tree.root.findAllByProps({ accessibilityLabel: 'Create a wallet' }),
  ).toHaveLength(0);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(JSON.parse(records.get(SESSION)!)).toEqual(saved);
  await act(async () => {
    tree.unmount();
  });
});

test('locking serializes secure-store writes and closure against captured wallet actions', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  const lock = label(tree, 'Lock device wallet').props.onPress;
  let finishSave!: () => void;
  let finishClose!: () => void;
  jest.mocked(Keychain.setGenericPassword).mockImplementationOnce(
    (_name, value, options) =>
      new Promise(resolve => {
        finishSave = () => {
          records.set(options!.service!, value);
          resolve({ service: 'fixture' } as never);
        };
      }),
  );
  const close = jest.spyOn(client, 'close').mockImplementation(
    () =>
      new Promise(resolve => {
        finishClose = resolve;
      }),
  );
  const savesBefore = jest.mocked(Keychain.setGenericPassword).mock.calls
    .length;
  await act(async () => {
    lock();
    lock();
  });
  expect(jest.mocked(Keychain.setGenericPassword).mock.calls.length).toBe(
    savesBefore + 1,
  );
  expect(close).not.toHaveBeenCalled();
  expect(activePhase(tree)).toBe('transit');
  expect(meaning(tree)).toContain('Closing your wallet');
  // The bloom starts in the tone of the network being left.
  expect(tree.root.findByType(Transit).props.network).toBe('regtest');
  expect(label(tree, 'Lock device wallet')).toBeUndefined();
  await act(async () => {
    finishSave();
  });
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => {
    lock();
  });
  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => {
    finishClose();
  });
  expect(label(tree, 'Open device wallet')).toBeDefined();
  expect(JSON.parse(records.get(SESSION)!).walletId).toBe('saved-regtest');
  await act(async () => {
    tree.unmount();
  });
});

test('an unmounted pending restore closes its runtime instead of committing an orphan wallet', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  const close = jest.spyOn(client, 'close');
  let finishOpen!: (value: EmbeddedWalletClient) => void;
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockImplementation(
    () =>
      new Promise(resolve => {
        finishOpen = resolve;
      }),
  );
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    tree.unmount();
  });
  await act(async () => {
    finishOpen(client);
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(client.startWallet).not.toHaveBeenCalled();
  expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
});

test('a failed close preserves the wallet and permits retrying the durable close', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  const close = jest
    .spyOn(client, 'close')
    .mockRejectedValueOnce(new Error('Storage flush failed'))
    .mockResolvedValueOnce();
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await act(async () => {
    label(tree, 'Lock device wallet').props.onPress();
  });
  expect(meaning(tree)).toContain('Storage flush failed');
  expect(meaning(tree)).toContain('My saved wallet');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  expect(label(tree, 'Lock device wallet')).toBeDefined();
  await act(async () => {
    label(tree, 'Lock device wallet').props.onPress();
  });
  expect(close).toHaveBeenCalledTimes(2);
  expect(label(tree, 'Open device wallet')).toBeDefined();
  await act(async () => {
    tree.unmount();
  });
});

test('an empty prepared setup can resume after lock and relaunch without claiming a saved wallet', async () => {
  const prefs = JSON.parse(records.get(PROFILES)!);
  prefs.selectedNetwork = 'regtest';
  jest.spyOn(DeviceWallet, 'loadDevicePreferences').mockResolvedValue(prefs);
  // A vault the defaults cannot fill: creation is refused, so the empty
  // vault stays prepared and the manual way in is shown with the reason.
  const empty = () => {
    const client = device();
    client.listWallets = jest.fn().mockResolvedValue([]);
    client.createWallet = jest
      .fn()
      .mockRejectedValue(new Error('Add a primary node for regtest.'));
    return client;
  };
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty());
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  // Nothing is tapped: with nothing saved and no vault, the launch opens the
  // wallet itself.
  expect(opened).toHaveBeenLastCalledWith(
    prefs.profiles.regtest,
    expect.any(Function),
    {
      existingOnly: false,
      allowEmpty: true,
    },
  );
  expect(label(tree, 'Create a wallet')).toBeDefined();
  expect(activePhase(tree)).toBe('picker');
  expect(meaning(tree)).toContain('Add a primary node for regtest.');
  expect(JSON.parse(records.get(SESSION)!).prepared).toBe(true);
  await act(async () => {
    label(tree, 'Lock device wallet').props.onPress();
  });
  await act(async () => {
    tree.unmount();
  });
  await act(async () => {
    tree = create(<App />);
  });
  expect(opened).toHaveBeenCalledTimes(1);
  expect(label(tree, 'Open device wallet')).toBeUndefined();
  // A lock is a deliberate close, so this relaunch waits to be asked.
  await act(async () => {
    label(tree, 'Try again').props.onPress();
  });
  expect(opened).toHaveBeenLastCalledWith(
    prefs.profiles.regtest,
    expect.any(Function),
    {
      existingOnly: true,
      allowEmpty: true,
    },
  );
  expect(label(tree, 'Create a wallet')).toBeDefined();
  await act(async () => {
    tree.unmount();
  });
});

test('a wallet created during interrupted setup returns with an explicit backup reminder', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      locked: true,
      prepared: true,
    }),
  );
  const client = device();
  client.getRecoveryPhrase = jest
    .fn()
    .mockResolvedValue('test fixture words only');
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Try again').props.onPress();
  });
  // The shield tile over the phase says it, and opens the phrase.
  expect(meaning(tree)).toContain('Save your recovery phrase.');
  expect(client.getRecoveryPhrase).not.toHaveBeenCalled();
  expect(JSON.parse(records.get(SESSION)!).backupPending).toBe(true);
  await act(async () => {
    label(tree, 'Save your recovery phrase.').props.onPress();
  });
  await act(async () => {
    label(tree, 'Reveal recovery phrase').props.onPress();
  });
  await act(async () => {
    label(tree, 'I saved my recovery phrase').props.onPress();
  });
  expect(JSON.parse(records.get(SESSION)!).backupPending).toBe(false);
  expect(records.get(SESSION)).not.toContain('fixture words');
  await act(async () => {
    tree.unmount();
  });
});

const savedSnapshot = {
  wallet: {
    id: 'saved-regtest',
    name: 'My saved wallet',
    network: 'regtest',
    status: 'running',
  },
  balance: {
    totalSats: 123456,
    availableSats: 100000,
    pendingSats: 23456,
    receivableSats: 50000,
  },
  activity: [],
  primary: { uri: 'node', connected: true, setup: 'ready' },
  notes: [],
  updatedAt: Date.now() - 60000,
  demo: false,
};

test('a returning wallet opens on the wallet page with its last figures while the engine starts', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  records.set(
    SNAPSHOT,
    JSON.stringify({
      version: 1,
      walletId: 'saved-regtest',
      snapshot: savedSnapshot,
    }),
  );
  const client = device();
  let finish!: () => void;
  client.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  client.snapshot = jest.fn().mockResolvedValue({
    ...savedSnapshot,
    balance: { ...savedSnapshot.balance, totalSats: 200000 },
    updatedAt: Date.now(),
  });
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  // The wallet page, with the cached total, and none of the offline controls.
  const before = meaning(tree);
  expect(before).toContain('Total balance');
  expect(before).toContain('123,456');
  expect(allText(tree)).not.toContain('Balances are unavailable');
  expect(label(tree, 'Retry connection')).toBeUndefined();
  // A cached figure is old by definition, so it cannot be spent against,
  // but the live one is on its way: Send and Receive stay open, and wait
  // inside for it rather than refuse. The page does not ask to be
  // refreshed either.
  expect(allText(tree)).not.toContain('Pull to refresh');
  for (const action of ['Send', 'Receive'])
    expect(
      label(tree, action).props.accessibilityState?.disabled ??
        label(tree, action).props.disabled ??
        false,
    ).toBe(false);
  await act(async () => {
    finish();
  });
  // The live snapshot lands a few promise hops after the engine reports.
  for (let i = 0; i < 50 && !meaning(tree).includes('200,000'); i++) {
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
    });
  }
  expect(meaning(tree)).toContain('200,000');
  expect(allText(tree)).not.toContain('123,456');
  // Written to this wallet's own slot. One shared slot meant switching
  // networks threw away the other network's figures.
  expect(
    JSON.parse(records.get(`${SNAPSHOT}.saved-regtest`)!).snapshot.balance
      .totalSats,
  ).toBe(200000);
  await act(async () => {
    tree.unmount();
  });
});

/**
 * The regtest run from #21, as the engine answered it: receives of 50,000,
 * 50,000 and 25,000 over saved requests, sends of 90,001 and 24,371, and a
 * 10,298 sweep from a force close that landed on the 25,000 request's
 * address. Then the reads that lost rows: the sends gone, a receive read as
 * an expired request and the 25,000 receive as a partial of the sweep, and
 * none completed at all.
 */
const run = (() => {
  const receive1 = activityOf('received', 'completed', {
    seed: 1,
    amountSats: 50_000,
  });
  const receive2 = activityOf('received', 'completed', {
    seed: 2,
    amountSats: 50_000,
  });
  const receive3 = activityOf('received', 'completed', {
    seed: 3,
    amountSats: 25_000,
  });
  const send1 = activityOf('sent', 'completed', {
    seed: 4,
    amountSats: 90_001,
  });
  const send2 = activityOf('sent', 'completed', {
    seed: 5,
    amountSats: 24_371,
  });
  const sweep = activityOf('received', 'completed', {
    seed: 6,
    rail: 'chain',
    amountSats: 10_298,
  });
  const expired = (row: Activity): Activity => ({
    ...row,
    kind: 'request',
    title: 'Payment request',
    status: 'expired',
    receiveStatus: receiptOf('waiting'),
  });
  const partial: Activity = {
    ...receive3,
    title: 'Partial payment received',
    amountSats: 10_298,
    status: 'pending',
    txid: sweep.txid,
    receiveStatus: receiptOf('partial', { txid: sweep.txid }),
  };
  return {
    full: [receive1, receive2, receive3, send1, send2, sweep],
    short: [
      [receive1, receive2, receive3, sweep],
      [expired(receive1), receive2, partial],
      [expired(receive1), expired(receive2), partial],
    ],
  };
})();

const regtestWallet = {
  id: 'saved-regtest',
  name: 'My saved wallet',
  network: 'regtest' as const,
  status: 'running',
};

/** The wallet as the canvas draws it: the snapshot the stage hands it. */
function onPage(tree: ReactTestRenderer): WalletSnapshot | undefined {
  return tree.root.findAll(
    node =>
      typeof node.type !== 'string' && componentName(node.type) === 'Canvas',
  )[0]?.props.snapshot;
}
const completedRows = (rows: readonly Activity[]) =>
  rows.filter(row => row.status === 'completed');
/** The completed rows by id, in order; a read rebuilds each row's object. */
const completedIds = (rows: readonly Activity[]) =>
  completedRows(rows).map(row => row.id);
/** Whether the staleness gate holds Send back, read from the live control. */
const gated = (tree: ReactTestRenderer): boolean =>
  label(tree, 'Send').props.accessibilityState?.disabled ??
  label(tree, 'Send').props.disabled ??
  false;
/** What the live Send control says of the balance's age, if anything. */
const staleWords = (tree: ReactTestRenderer): string =>
  label(tree, 'Send').props.accessibilityValue?.text ?? '';
/** How many rows the page draws as completed, by their labels. */
const drawnCompleted = (tree: ReactTestRenderer) =>
  tree.root.findAll(
    node =>
      typeof node.type === 'string' &&
      /, Completed$/.test(String(node.props.accessibilityLabel ?? '')),
  ).length;
/** Lets one poll fire and whatever it started land. */
async function poll() {
  await act(async () => {
    jest.advanceTimersByTime(12000);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

test('a wallet with more rows than a page reopens on every one of them', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const rows = Array.from({ length: 25 }, (_, seed) =>
    activityOf('received', 'completed', { seed }),
  );
  records.set(
    `${SNAPSHOT}.saved-regtest`,
    JSON.stringify({
      version: 1,
      walletId: 'saved-regtest',
      snapshot: { ...savedSnapshot, activity: rows },
    }),
  );
  const client = device();
  client.startWallet = jest.fn(() => new Promise<void>(() => {}));
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(onPage(tree)!.activity).toHaveLength(25);
  expect(onPage(tree)!.activity.map(row => row.id)).toEqual(
    rows.map(row => row.id),
  );
  await act(async () => tree.unmount());
});

test('the rows known of one wallet never appear on another after a switch', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const previous = device();
  previous.startWallet = jest.fn().mockResolvedValue(undefined);
  previous.snapshot = jest.fn().mockResolvedValue({
    ...savedSnapshot,
    wallet: regtestWallet,
    activity: run.full,
    updatedAt: Date.now(),
  });
  const mainnetWallet = {
    id: 'saved-mainnet',
    name: 'Mainnet wallet',
    network: 'mainnet' as const,
    status: 'running',
  };
  const arrived = activityOf('received', 'completed', { seed: 40 });
  const next = device();
  next.listWallets = jest
    .fn()
    .mockResolvedValue([{ ...mainnetWallet, status: 'stopped' }]);
  next.startWallet = jest.fn().mockResolvedValue(undefined);
  next.snapshot = jest.fn().mockResolvedValue({
    ...savedSnapshot,
    wallet: mainnetWallet,
    activity: [arrived],
    updatedAt: Date.now(),
  });
  jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(completedRows(onPage(tree)!.activity)).toHaveLength(6);
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  const mainnet = { ...defaultPreferences().profiles.mainnet };
  await act(async () => {
    await tree.root
      .findByType(SettingsScreen)
      .props.onNetwork(mainnet)
      .catch(() => {});
  });
  for (let i = 0; i < 50 && onPage(tree)?.wallet.id !== 'saved-mainnet'; i++) {
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
    });
  }
  const page = onPage(tree)!;
  expect(page.wallet.id).toBe('saved-mainnet');
  expect(page.activity.map(row => row.id)).toEqual([arrived.id]);
  expect(drawnCompleted(tree)).toBe(1);
  await act(async () => tree.unmount());
});

test('a returning wallet with nothing cached shows a quiet opening page, not the offline controls', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  let finish!: () => void;
  client.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  client.snapshot = jest.fn().mockResolvedValue(savedSnapshot);
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('loading');
  const opening = meaning(tree);
  expect(opening).toContain('Opening…');
  expect(opening).toContain('My saved wallet');
  expect(opening).not.toContain('Balances are unavailable');
  expect(label(tree, 'Retry connection')).toBeUndefined();
  expect(label(tree, 'Retry wallet setup')).toBeUndefined();
  expect(label(tree, 'Reveal recovery phrase')).toBeUndefined();
  await act(async () => {
    finish();
  });
  for (let i = 0; i < 50 && !meaning(tree).includes('123,456'); i++) {
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
    });
  }
  expect(meaning(tree)).toContain('123,456');
  await act(async () => {
    tree.unmount();
  });
});

test('erasing the wallet closes the engine, removes storage and returns to a fresh start', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn().mockResolvedValue(savedSnapshot);
  const closed = jest.spyOn(client, 'close').mockResolvedValue(undefined);
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await act(async () => {
    label(tree, 'Erase wallet from this phone').props.onPress();
  });
  expect(text(tree)).toContain('funds are lost');
  expect(eraseDeviceStorage).not.toHaveBeenCalled();
  await act(async () => {
    await label(tree, 'Erase wallet').props.onPress();
  });
  expect(closed).toHaveBeenCalledTimes(1);
  expect(eraseDeviceStorage).toHaveBeenCalledTimes(1);
  const cleared = jest
    .mocked(Keychain.resetGenericPassword)
    .mock.calls.map(call => call[0]?.service);
  expect(cleared).toEqual(
    expect.arrayContaining([
      SESSION,
      SNAPSHOT,
      'com.beignet.wallet.device-seed-source',
    ]),
  );
  // Back at the beginning: a fresh start, not a wallet to welcome back, and
  // no question about where the next one should live.
  expect(activePhase(tree)).toBe('welcome');
  const fresh = meaning(tree);
  expect(fresh).toContain('Bitcoin, with less to think about.');
  expect(fresh).not.toContain('Welcome back');
  expect(fresh).not.toContain('On this device');
  expect(fresh).not.toContain('Connect a host');
  await act(async () => {
    tree.unmount();
  });
});

test('a pending backup is a shield pinned above Activity, and opens Settings', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      locked: true,
      prepared: true,
    }),
  );
  const client = device();
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn().mockResolvedValue({
    wallet: {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'running',
    },
    balance: {
      totalSats: 0,
      availableSats: 0,
      pendingSats: 0,
      receivableSats: 0,
    },
    activity: [],
    primary: { uri: 'node', connected: true, setup: 'ready' },
    notes: [],
    updatedAt: Date.now(),
    demo: false,
  });
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Try again').props.onPress();
  });
  expect(meaning(tree)).toContain('Save your recovery phrase.');
  await act(async () => {
    label(tree, 'Activity').props.onPress();
  });
  // Activity has no title on screen; the stage says it is showing.
  expect(activeScene(tree)).toBe('activity');
  expect(tree.root.findAllByType(FlatList)).toHaveLength(1);
  // The list keeps the shield, which says what it is only to a screen
  // reader; the phrase and its words stay in Settings.
  expect(label(tree, 'Save your recovery phrase.')).toBeDefined();
  expect(label(tree, 'Reveal recovery phrase')).toBeUndefined();
  expect(visibleText(tree)).not.toContain('Save your recovery phrase.');
  await act(async () => {
    label(tree, 'Save your recovery phrase.').props.onPress();
  });
  expect(activeScene(tree)).toBe('settings');
  expect(label(tree, 'Reveal recovery phrase')).toBeDefined();
  await act(async () => {
    tree.unmount();
  });
});

test('saving the device server waits for close and returns to Settings with the same wallet', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const previous = device();
  const next = device();
  const snapshot = {
    wallet: {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'running',
    },
    balance: {
      totalSats: 1000,
      availableSats: 1000,
      pendingSats: 0,
      receivableSats: 0,
    },
    activity: [],
    primary: {
      uri: 'fixture-primary',
      connected: false,
      setup: 'failed',
      setupError: 'Liquidity provider is unavailable.',
    },
    notes: [],
    updatedAt: Date.now(),
    demo: false,
  };
  for (const client of [previous, next]) {
    client.startWallet = jest.fn().mockResolvedValue(undefined);
    client.snapshot = jest.fn().mockResolvedValue(snapshot);
  }
  let resolveClose!: () => void;
  previous.close = jest.fn().mockImplementation(
    () =>
      new Promise<void>(resolve => {
        resolveClose = resolve;
      }),
  );
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  // The setup's failure is the Primary node row's value; its reason is in
  // the row.
  await act(async () => {
    label(tree, 'Primary node').props.onPress();
  });
  expect(text(tree)).toContain('Liquidity provider is unavailable.');
  // The servers are behind Network & servers, then Edit servers.
  await act(async () => {
    label(tree, 'Change network or Bitcoin server').props.onPress();
  });
  await act(async () => {
    label(tree, 'Edit servers').props.onPress();
  });
  const preferences = defaultPreferences();
  const profile = {
    ...preferences.profiles.regtest,
    electrum: { host: 'new-electrum', port: 60401, tls: false },
  };
  let applying!: Promise<void>;
  await act(async () => {
    applying = tree.root.findByType(NetworkSettings).props.onApply(profile);
  });
  expect(activePhase(tree)).toBe('transit');
  expect(meaning(tree)).toContain('Closing this wallet');
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveClose();
    await applying;
  });
  expect(opened).toHaveBeenCalledTimes(2);
  expect(activeScene(tree)).toBe('settings');
  expect(text(tree)).toContain('My saved wallet');
  expect(next.connection.walletId).toBe('saved-regtest');
  expect(next.createWallet).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

test('a first run takes no taps: the defaults create the wallet and the page opens with the backup banner', async () => {
  const prefs = JSON.parse(records.get(PROFILES)!);
  jest.spyOn(DeviceWallet, 'loadDevicePreferences').mockResolvedValue(prefs);
  const client = device();
  client.listWallets = jest.fn().mockResolvedValue([]);
  client.createWallet = jest.fn().mockResolvedValue({
    id: 'new-mainnet',
    name: 'My wallet',
    network: 'mainnet',
    status: 'running',
    mnemonic: 'fixture words never shown',
  });
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet: {
      id: 'new-mainnet',
      name: 'My wallet',
      network: 'mainnet',
      status: 'running',
    },
    demo: false,
  });
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  // No tap and no form in between: the saved defaults open the vault and fill it.
  expect(opened).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenLastCalledWith(
    prefs.profiles.mainnet,
    expect.any(Function),
    {
      existingOnly: false,
      allowEmpty: true,
    },
  );
  expect(client.createWallet).toHaveBeenCalledWith({
    name: 'My wallet',
    network: 'mainnet',
    primaryUri: prefs.profiles.mainnet.primaryUri,
  });
  const shown = meaning(tree);
  expect(shown).toContain('Total balance');
  expect(shown).toContain('Save your recovery phrase.');
  expect(allText(tree)).not.toContain('fixture words never shown');
  const session = JSON.parse(records.get(SESSION)!);
  expect(session.walletId).toBe('new-mainnet');
  expect(session.backupPending).toBe(true);
  await act(async () => {
    tree.unmount();
  });
});

test('a switch whose open fails keeps the previous network and says why, without a form', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const previous = device();
  previous.startWallet = jest.fn().mockResolvedValue(undefined);
  previous.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet: {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'running',
    },
    demo: false,
  });
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(previous)
    .mockRejectedValueOnce(new Error('The Electrum server did not answer.'));
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  const target = { ...defaultPreferences().profiles.mainnet };
  await act(async () => {
    await tree.root
      .findByType(SettingsScreen)
      .props.onNetwork(target)
      .catch(() => {});
  });
  expect(opened).toHaveBeenCalledTimes(2);
  expect(activePhase(tree)).toBe('saved');
  const shown = meaning(tree);
  // The reason survives the full-page wait that replaced the screen it was
  // started from, and the phone is still described as being on regtest.
  expect(shown).toContain('The Electrum server did not answer.');
  expect(shown).not.toContain('Bitcoin, with less to think about.');
  expect(label(tree, 'Default Electrum server')).toBeUndefined();
  // The wallet is still on the phone, and this is the way back into it.
  expect(shown).toContain('This wallet is still on your phone');
  expect(label(tree, 'Open device wallet')).toBeDefined();
  // The phone is still on the network it was already on. Claiming the one that
  // just refused to open would send the next launch straight back into it.
  await act(async () => {
    label(tree, 'Change network or Bitcoin server').props.onPress();
  });
  expect(tree.root.findByType(NetworkSettings).props.initialNetwork).toBe(
    'regtest',
  );
  await act(async () => tree.unmount());
});

test('a close that fails still releases the vault, so the next switch works', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const previous = device();
  previous.startWallet = jest.fn().mockResolvedValue(undefined);
  previous.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet: {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'running',
    },
    demo: false,
  });
  previous.close = jest
    .fn()
    .mockRejectedValue(new Error('The wallet engine did not finish closing.'));
  const next = device();
  next.startWallet = jest.fn().mockResolvedValue(undefined);
  next.snapshot = jest.fn().mockResolvedValue({
    ...(await new DemoWalletClient().snapshot()),
    wallet: {
      id: 'saved-regtest',
      name: 'My saved wallet',
      network: 'regtest',
      status: 'running',
    },
    demo: false,
  });
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  const mainnet = { ...defaultPreferences().profiles.mainnet };
  await act(async () => {
    await tree.root
      .findByType(SettingsScreen)
      .props.onNetwork(mainnet)
      .catch(() => {});
  });
  expect(activePhase(tree)).toBe('saved');
  expect(meaning(tree)).toContain('did not finish closing');
  await act(async () => {
    label(tree, 'Change network or Bitcoin server').props.onPress();
  });
  const regtest = JSON.parse(records.get(PROFILES)!).profiles.regtest;
  // The failed close must not have taken the vault with it. A second switch in
  // the same process is the whole point: before this, the storage lease leaked
  // and every later open answered "the device wallet is already open".
  await act(async () => {
    await tree.root
      .findByType(NetworkSettings)
      .props.onApply(regtest)
      .catch(() => {});
  });
  expect(opened).toHaveBeenCalledTimes(2);
  expect(text(tree)).toContain('My saved wallet');
  await act(async () => tree.unmount());
});

/*
 * The ways out of a wallet while its engine is still starting. The page is
 * up from the first moment and Settings with it, but a cold start over Tor
 * takes tens of seconds and has no limit, so a lock, an erase or a switch
 * made during it must be done at once, not refused until the start ends.
 */

/** The phase the stage is in, whole, where `activePhase` gives its kind. */
function phaseOf(tree: ReactTestRenderer): Phase | undefined {
  return tree.root.findAll(
    node =>
      typeof node.type !== 'string' && componentName(node.type) === 'Stage',
  )[0]?.props.phase;
}

/** Waits, a few promise hops at a time, for `done`, for a second at most. */
/**
 * Chooses `network` in Settings > Network & servers, opening the row first
 * when its networks are not drawn: a row draws what it holds only while it
 * is open, and Settings drawn again after a switch opens with none open.
 */
async function choose(tree: ReactTestRenderer, network: string) {
  if (!label(tree, network)) {
    await act(async () => {
      label(tree, 'Change network or Bitcoin server').props.onPress();
    });
  }
  await act(async () => {
    label(tree, network).props.onPress();
  });
}

async function until(done: () => boolean) {
  for (let i = 0; i < 50 && !done(); i++) {
    await act(async () => {
      await new Promise<void>(resolve => setTimeout(() => resolve(), 20));
    });
  }
}

/** Lets whatever a settled promise set going land, all of it. */
const drain = () =>
  act(async () => {
    await new Promise<void>(resolve => setTimeout(() => resolve(), 50));
  });

/** How many times anything was written to the secure store. */
const secureWrites = () =>
  jest.mocked(Keychain.setGenericPassword).mock.calls.length;

const mainnetWallet = {
  id: 'saved-mainnet',
  name: 'Mainnet wallet',
  network: 'mainnet' as const,
  status: 'running',
};

/** A mainnet wallet that opens and starts at once. */
function mainnetDevice() {
  const client = device();
  client.listWallets = jest
    .fn()
    .mockResolvedValue([{ ...mainnetWallet, status: 'stopped' }]);
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn().mockResolvedValue({
    ...savedSnapshot,
    wallet: mainnetWallet,
    updatedAt: Date.now(),
  });
  return client;
}

/**
 * A returning wallet whose engine start does not answer until the test lets
 * it, with its last figures cached so the wallet page and Settings are up
 * while it runs. Its close waits for the test too, as the engine's stop
 * waits for the start it interrupts. What the late start reads is a figure
 * the page must never show.
 */
function startingWallet() {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  records.set(
    `${SNAPSHOT}.saved-regtest`,
    JSON.stringify({
      version: 1,
      walletId: 'saved-regtest',
      snapshot: savedSnapshot,
    }),
  );
  const client = device();
  const engine = { finishStart: () => {}, finishClose: () => {} };
  client.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        engine.finishStart = resolve;
      }),
  );
  client.snapshot = jest.fn().mockResolvedValue({
    ...savedSnapshot,
    balance: { ...savedSnapshot.balance, totalSats: 999_999 },
    updatedAt: Date.now(),
  });
  const close = jest.spyOn(client, 'close').mockImplementation(
    () =>
      new Promise<void>(resolve => {
        engine.finishClose = resolve;
      }),
  );
  return { client, close, engine };
}

test('the wallet can be erased while its engine is still starting, and the start that ends later writes nothing', async () => {
  const { client, close, engine } = startingWallet();
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('wallet');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await act(async () => {
    label(tree, 'Erase wallet from this phone').props.onPress();
  });
  let erasing!: Promise<void>;
  await act(async () => {
    erasing = label(tree, 'Erase wallet').props.onPress();
  });
  expect(activePhase(tree)).toBe('transit');
  expect(meaning(tree)).toContain('Erasing your wallet from this phone');
  expect(close).toHaveBeenCalledTimes(1);
  expect(eraseDeviceStorage).not.toHaveBeenCalled();
  await act(async () => {
    engine.finishClose();
    await erasing;
  });
  expect(eraseDeviceStorage).toHaveBeenCalledTimes(1);
  // A fresh start, and not one still opening: the open the erase replaced
  // can no longer stand its own wait down.
  expect(phaseOf(tree)).toMatchObject({
    kind: 'welcome',
    opening: false,
    error: '',
  });
  const writes = secureWrites();
  await act(async () => {
    engine.finishStart();
  });
  await drain();
  expect(client.snapshot).toHaveBeenCalledTimes(1);
  expect(secureWrites()).toBe(writes);
  expect(phaseOf(tree)).toMatchObject({
    kind: 'welcome',
    opening: false,
    error: '',
  });
  await act(async () => tree.unmount());
});

test('switching networks while the engine is still starting closes it and opens the other network', async () => {
  const { client, close, engine } = startingWallet();
  const next = mainnetDevice();
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(client)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('wallet');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await choose(tree, 'mainnet');
  await act(async () => {
    label(tree, 'Switch to mainnet').props.onPress();
  });
  // The switching page, toward the network chosen, while the engine stops.
  expect(activePhase(tree)).toBe('transit');
  expect(tree.root.findByType(Transit).props.switchTarget).toBe('mainnet');
  expect(meaning(tree)).toContain('Closing this wallet and opening mainnet');
  expect(close).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => {
    engine.finishClose();
  });
  await until(() => onPage(tree)?.wallet.id === 'saved-mainnet');
  expect(opened).toHaveBeenCalledTimes(2);
  expect(opened).toHaveBeenLastCalledWith(
    expect.objectContaining({ network: 'mainnet' }),
    expect.any(Function),
    { existingOnly: false, allowEmpty: true },
  );
  expect(phaseOf(tree)).toEqual({ kind: 'wallet', error: '' });
  expect(JSON.parse(records.get(SESSION)!)).toMatchObject({
    network: 'mainnet',
    walletId: 'saved-mainnet',
    locked: false,
  });
  // The start the switch replaced ends at last, with nothing to say.
  await act(async () => {
    engine.finishStart();
  });
  await drain();
  expect(client.snapshot).toHaveBeenCalledTimes(1);
  expect(phaseOf(tree)).toEqual({ kind: 'wallet', error: '' });
  expect(onPage(tree)!.wallet.id).toBe('saved-mainnet');
  await act(async () => tree.unmount());
});

test('a second switch made while the first one’s wallet starts keeps its switching page', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const regtest = device();
  regtest.startWallet = jest.fn().mockResolvedValue(undefined);
  regtest.snapshot = jest
    .fn()
    .mockResolvedValue({ ...savedSnapshot, updatedAt: Date.now() });
  // The first switch's wallet: its last figures are cached, so its page and
  // Settings are up while it starts, and the start waits for the test.
  records.set(
    `${SNAPSHOT}.saved-mainnet`,
    JSON.stringify({
      version: 1,
      walletId: 'saved-mainnet',
      snapshot: { ...savedSnapshot, wallet: mainnetWallet },
    }),
  );
  const mainnet = mainnetDevice();
  let finishStart!: () => void;
  mainnet.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finishStart = resolve;
      }),
  );
  let finishClose!: () => void;
  const mainnetClose = jest.spyOn(mainnet, 'close').mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finishClose = resolve;
      }),
  );
  const back = device();
  back.startWallet = jest.fn().mockResolvedValue(undefined);
  back.snapshot = jest
    .fn()
    .mockResolvedValue({ ...savedSnapshot, updatedAt: Date.now() });
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(regtest)
    .mockResolvedValueOnce(mainnet)
    .mockResolvedValueOnce(back);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await until(() => onPage(tree)?.wallet.id === 'saved-regtest');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await choose(tree, 'mainnet');
  await act(async () => {
    label(tree, 'Switch to mainnet').props.onPress();
  });
  await until(() => onPage(tree)?.wallet.id === 'saved-mainnet');
  expect(mainnet.startWallet).toHaveBeenCalledTimes(1);
  expect(activeScene(tree)).toBe('settings');
  // While that wallet starts, the second switch.
  await choose(tree, 'regtest');
  await act(async () => {
    label(tree, 'Switch to regtest').props.onPress();
  });
  expect(activePhase(tree)).toBe('transit');
  expect(tree.root.findByType(Transit).props.switchTarget).toBe('regtest');
  expect(mainnetClose).toHaveBeenCalledTimes(1);
  // The first switch's start ends, and the first switch with it. Its clean-up
  // must not take down the page the second one is waiting on.
  await act(async () => {
    finishStart();
  });
  await drain();
  expect(activePhase(tree)).toBe('transit');
  expect(tree.root.findByType(Transit).props.switchTarget).toBe('regtest');
  expect(meaning(tree)).toContain('Closing this wallet and opening regtest');
  expect(opened).toHaveBeenCalledTimes(2);
  await act(async () => {
    finishClose();
  });
  await until(() => onPage(tree)?.wallet.network === 'regtest');
  expect(opened).toHaveBeenCalledTimes(3);
  expect(opened).toHaveBeenLastCalledWith(
    expect.objectContaining({ network: 'regtest' }),
    expect.any(Function),
    { existingOnly: false, allowEmpty: true },
  );
  expect(phaseOf(tree)).toEqual({ kind: 'wallet', error: '' });
  await act(async () => tree.unmount());
});

test('locking during a retry on the offline page leaves nothing turning', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  const again = device();
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(client)
    .mockResolvedValueOnce(again);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('offline');
  // The retry asks the engine to start again, and it does not answer.
  let finishRetry!: () => void;
  client.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finishRetry = resolve;
      }),
  );
  await act(async () => {
    label(tree, 'Retry connection').props.onPress();
  });
  expect(label(tree, 'Retry connection').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  const lock = label(tree, 'Lock device wallet');
  expect(lock.props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
  await act(async () => {
    await lock.props.onPress();
  });
  expect(activePhase(tree)).toBe('saved');
  expect(JSON.parse(records.get(SESSION)!).locked).toBe(true);
  expect(label(tree, 'Open device wallet').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
  // The retry the lock replaced answers late, and leaves nothing behind.
  await act(async () => {
    finishRetry();
  });
  await drain();
  expect(phaseOf(tree)).toEqual({ kind: 'saved', error: '' });
  // Opened again, the wallet is offline as before, and its retry is not
  // still turning from the one the lock replaced.
  await act(async () => {
    label(tree, 'Open device wallet').props.onPress();
  });
  await until(() => activePhase(tree) === 'offline');
  expect(opened).toHaveBeenCalledTimes(2);
  expect(label(tree, 'Retry connection').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
  await act(async () => tree.unmount());
});

test('a wallet whose close failed is closed again, and waited for, before the next open claims the vault', async () => {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const previous = device();
  previous.startWallet = jest.fn().mockResolvedValue(undefined);
  previous.snapshot = jest
    .fn()
    .mockResolvedValue({ ...savedSnapshot, updatedAt: Date.now() });
  // The engine ran past the close deadline, as it does when a cold start is
  // still holding it: the storage is released, the engine's claim is not.
  let settle!: () => void;
  const close = jest
    .spyOn(previous, 'close')
    .mockRejectedValueOnce(
      new Error(
        'The wallet engine did not finish closing. Its storage was released.',
      ),
    )
    .mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          settle = resolve;
        }),
    );
  const next = device();
  next.startWallet = jest.fn().mockResolvedValue(undefined);
  next.snapshot = jest
    .fn()
    .mockResolvedValue({ ...savedSnapshot, updatedAt: Date.now() });
  const opened = jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce(next);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  await until(() => onPage(tree)?.wallet.id === 'saved-regtest');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  await act(async () => {
    await tree.root
      .findByType(SettingsScreen)
      .props.onNetwork({ ...defaultPreferences().profiles.mainnet })
      .catch(() => {});
  });
  expect(activePhase(tree)).toBe('saved');
  expect(meaning(tree)).toContain('did not finish closing');
  expect(close).toHaveBeenCalledTimes(1);
  // The next open asks the old wallet to close again, which waits on the
  // engine's own close, and claims the vault only once that has settled.
  await act(async () => {
    label(tree, 'Open device wallet').props.onPress();
  });
  expect(close).toHaveBeenCalledTimes(2);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(label(tree, 'Open device wallet').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });
  await act(async () => {
    settle();
  });
  await until(() => onPage(tree)?.wallet.id === 'saved-regtest');
  expect(opened).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(phaseOf(tree)).toEqual({ kind: 'wallet', error: '' });
  await act(async () => tree.unmount());
});

test('figures that have aged out are recovered by the app, not by asking the user', async () => {
  jest.useFakeTimers();
  // Under jest this is undefined, and the poll only runs for a foregrounded
  // app, so say so.
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
  });
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const wallet = {
    id: 'saved-regtest',
    name: 'My saved wallet',
    network: 'regtest' as const,
    status: 'running',
  };
  const client = device();
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  const refreshWallet = jest.fn().mockResolvedValue(undefined);
  client.refreshWallet = refreshWallet as never;
  // Every reading it gives back is already older than the staleness gate, so
  // the wallet page is gated from the moment it opens and stays that way.
  client.snapshot = jest.fn(async () => ({
    ...(await new DemoWalletClient().snapshot()),
    wallet,
    demo: false,
    updatedAt: Date.now() - 120000,
  })) as never;
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  // Opening does its own start; the recovery is what comes after.
  const startedOnOpen = jest.mocked(client.startWallet).mock.calls.length;
  expect(refreshWallet).not.toHaveBeenCalled();
  expect(text(tree)).not.toContain('Pull to refresh');
  // One poll later, the app asks the engine to start and resync on its own.
  await act(async () => {
    jest.advanceTimersByTime(12000);
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(refreshWallet).toHaveBeenCalled();
  expect(jest.mocked(client.startWallet).mock.calls.length).toBeGreaterThan(
    startedOnOpen,
  );
  await act(async () => tree.unmount());
  jest.useRealTimers();
});

/*
 * The tests from here on run on fake timers, as the one above does, and
 * they stay together at the end of the file: a fake-timer test followed by
 * one on real timers leaves the next fake-timer test hanging in its first
 * act, and that holds for the test above too, whatever runs in between.
 */

/**
 * A wallet whose every reading is already older than the staleness gate, as
 * in the test above, so the poll escalates to a recovery on its first tick.
 * `startWallet` answers the open; what the recovery's calls do is the test's.
 * What the engine answers a read with is `answer`, which a test moves on
 * once the wallet is open: old figures, fresh ones, or less than it had. A
 * read can also be held open, so the moment a deadline falls on a poll can
 * be seen with that poll's read still in flight.
 */
function agedWallet() {
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const client = device();
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.refreshWallet = jest.fn().mockResolvedValue(undefined) as never;
  const engine = {
    client,
    answer: 'old' as 'old' | 'fresh' | 'less',
    holding: false,
    release: () => {},
  };
  client.snapshot = jest.fn(async () => {
    const demo = await new DemoWalletClient().snapshot();
    const reading = {
      ...demo,
      wallet: regtestWallet,
      demo: false,
      updatedAt: Date.now() - (engine.answer === 'fresh' ? 0 : 120000),
      // Mid-resync the engine has less than it had: no balance, and one
      // completed row where there were three.
      ...(engine.answer === 'less'
        ? {
            balance: {
              totalSats: 0,
              availableSats: 0,
              pendingSats: 0,
              receivableSats: 0,
            },
            activity: demo.activity
              .filter(row => row.status === 'completed')
              .slice(0, 1),
          }
        : {}),
    };
    if (!engine.holding) return reading;
    return new Promise<typeof reading>(resolve => {
      engine.release = () => resolve(reading);
    });
  }) as never;
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  return engine;
}
const never = () => new Promise<void>(() => {});
const readCount = (client: EmbeddedWalletClient) =>
  jest.mocked(client.snapshot).mock.calls.length;
const recoveryLines = () =>
  recentDiagnostics().filter(entry => entry.phase === 'recovery');
const failedRefreshes = () =>
  recentDiagnostics().filter(entry => entry.code === 'REFRESH_FAILED');

describe('a recovery the engine does not answer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearDiagnostics();
    Object.defineProperty(AppState, 'currentState', {
      value: 'active',
      configurable: true,
    });
  });

  test('does not hold the plain read back: a fresh reading opens the gate, and no second resync is sent', async () => {
    const engine = agedWallet();
    const refreshWallet = jest.fn(never);
    engine.client.refreshWallet = refreshWallet as never;
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    expect(staleWords(tree)).toBe('Balance not confirmed recently.');
    expect(gated(tree)).toBe(true);
    const opened = readCount(engine.client);
    // The first poll starts the recovery, which waits on the engine.
    await poll();
    expect(refreshWallet).toHaveBeenCalledTimes(1);
    expect(readCount(engine.client)).toBe(opened);
    // The next poll still reads the wallet, and its reading opens the gate.
    engine.answer = 'fresh';
    await poll();
    expect(readCount(engine.client)).toBe(opened + 1);
    expect(staleWords(tree)).toBe('');
    expect(gated(tree)).toBe(false);
    await poll();
    await poll();
    expect(readCount(engine.client)).toBe(opened + 3);
    expect(refreshWallet).toHaveBeenCalledTimes(1);
    // Nothing is wrong yet, so nothing is written down.
    expect(recoveryLines()).toEqual([]);
    await act(async () => tree.unmount());
  });

  test('is written down past its deadline with the step and how long it ran, logged once as a failed refresh, and the poll goes on', async () => {
    const engine = agedWallet();
    const refreshWallet = jest.fn(never);
    engine.client.refreshWallet = refreshWallet as never;
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    const before = onPage(tree)!;
    const opened = readCount(engine.client);
    await poll();
    expect(refreshWallet).toHaveBeenCalledTimes(1);
    // Four plain reads while the resync hangs, and nothing written down.
    for (let i = 0; i < 4; i++) await poll();
    expect(readCount(engine.client)).toBe(opened + 4);
    expect(recoveryLines()).toEqual([]);
    expect(failedRefreshes()).toEqual([]);
    // The deadline, five polls on, falls on the same moment as a poll, whose
    // read is still out when it does.
    engine.holding = true;
    await poll();
    expect(readCount(engine.client)).toBe(opened + 5);
    expect(recoveryLines().map(entry => entry.message)).toEqual([
      'refreshWallet still running after 60.0s',
    ]);
    expect(failedRefreshes()).toHaveLength(1);
    expect(failedRefreshes()[0].message).toContain('refreshWallet');
    await act(async () => {
      engine.release();
    });
    engine.holding = false;
    // The poll goes on, the engine call is still held, and the last figures
    // are still on the page.
    await poll();
    await poll();
    expect(readCount(engine.client)).toBe(opened + 7);
    expect(refreshWallet).toHaveBeenCalledTimes(1);
    expect(recoveryLines()).toHaveLength(1);
    expect(failedRefreshes()).toHaveLength(1);
    expect(onPage(tree)!.balance).toEqual(before.balance);
    expect(completedIds(onPage(tree)!.activity)).toEqual(
      completedIds(before.activity),
    );
    await act(async () => tree.unmount());
  });

  test('names the start when that is the step it is stuck in', async () => {
    const engine = agedWallet();
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    engine.client.startWallet = jest.fn(never);
    const opened = readCount(engine.client);
    await poll();
    expect(engine.client.startWallet).toHaveBeenCalledTimes(1);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    for (let i = 0; i < 4; i++) await poll();
    expect(readCount(engine.client)).toBe(opened + 4);
    engine.holding = true;
    await poll();
    expect(recoveryLines().map(entry => entry.message)).toEqual([
      'startWallet still running after 60.0s',
    ]);
    expect(failedRefreshes()).toHaveLength(1);
    expect(failedRefreshes()[0].message).toContain('startWallet');
    await act(async () => {
      engine.release();
    });
    engine.holding = false;
    await poll();
    expect(readCount(engine.client)).toBe(opened + 6);
    expect(engine.client.startWallet).toHaveBeenCalledTimes(1);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('a successful read whose figures are already past the gate is written down once for each stretch the gate stays closed', async () => {
    const engine = agedWallet();
    const noted = () =>
      recentDiagnostics()
        .filter(entry => entry.phase === 'balance')
        .map(entry => entry.message)
        .filter(message => message.startsWith('read answered with figures'));
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    const opened = readCount(engine.client);
    // The reading the wallet opened on, then two more as old: one line.
    await poll();
    await poll();
    expect(readCount(engine.client)).toBeGreaterThan(opened);
    expect(noted()).toHaveLength(1);
    expect(noted()[0]).toMatch(
      /^read answered with figures already 120s old, updatedAt \d{4}-\d{2}-\d{2}T/,
    );
    // A fresh reading ends the stretch; the next old one starts another.
    engine.answer = 'fresh';
    await poll();
    expect(gated(tree)).toBe(false);
    engine.answer = 'old';
    await poll();
    await poll();
    expect(gated(tree)).toBe(true);
    expect(noted()).toHaveLength(2);
    await act(async () => tree.unmount());
  });

  test('keeps the last figures through a read taken while it runs that answers with less, and past its deadline', async () => {
    const engine = agedWallet();
    engine.client.refreshWallet = jest.fn(never) as never;
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    const before = onPage(tree)!;
    expect(before.balance.totalSats).toBeGreaterThan(0);
    expect(completedRows(before.activity)).toHaveLength(3);
    const opened = readCount(engine.client);
    engine.answer = 'less';
    await poll();
    await poll();
    expect(readCount(engine.client)).toBe(opened + 1);
    const during = onPage(tree)!;
    expect(during.balance).toEqual(before.balance);
    expect(completedIds(during.activity)).toEqual(
      completedIds(before.activity),
    );
    expect(gated(tree)).toBe(true);
    for (let i = 0; i < 5; i++) await poll();
    expect(recoveryLines()).toHaveLength(1);
    const after = onPage(tree)!;
    expect(after.balance).toEqual(before.balance);
    expect(completedIds(after.activity)).toEqual(completedIds(before.activity));
    expect(gated(tree)).toBe(true);
    await act(async () => tree.unmount());
  });
});

/**
 * The app moving to `state` as the system moves it: the state is set and
 * every AppState listener still subscribed hears the one event, together,
 * as they do on a phone.
 */
async function appGoes(state: 'background' | 'active') {
  Object.defineProperty(AppState, 'currentState', {
    value: state,
    configurable: true,
  });
  const add = jest.mocked(AppState.addEventListener);
  await act(async () => {
    add.mock.calls.forEach(([event, listener], at) => {
      const subscription = add.mock.results[at]?.value;
      if (
        event === 'change' &&
        !jest.mocked(subscription.remove).mock.calls.length
      )
        (listener as (next: string) => void)(state);
    });
  });
}

/**
 * Ten minutes away. The phone suspends the app, so no timer runs while it is
 * gone; the ones that came due fire on its return, as here.
 */
async function longStayAway() {
  await appGoes('background');
  jest.setSystemTime(Date.now() + 10 * 60_000);
  await appGoes('active');
  await act(async () => {
    jest.advanceTimersByTime(0);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe('a return from a long stay in the background', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearDiagnostics();
    Object.defineProperty(AppState, 'currentState', {
      value: 'active',
      configurable: true,
    });
  });
  const staleFelt = () =>
    recentDiagnostics().filter(entry => entry.code === 'STALE');

  test('reads the wallet at once rather than resyncing it, and a fresh read means nothing is warned about', async () => {
    const engine = agedWallet();
    engine.answer = 'fresh';
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    expect(gated(tree)).toBe(false);
    const before = readCount(engine.client);
    await longStayAway();
    // The figures on the page went old while the app was away. The return
    // asks the engine for new ones, and does not start a resync that never
    // redials the primary and fails on the connections the phone let go.
    expect(readCount(engine.client)).toBeGreaterThan(before);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    expect(staleWords(tree)).toBe('');
    expect(gated(tree)).toBe(false);
    // Like a cached launch, it waited for that read rather than warning.
    expect(staleFelt()).toEqual([]);
    await poll();
    await poll();
    expect(staleFelt()).toEqual([]);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  test('warns once the first read is 15s overdue, and resyncs only once the figures stay old for 45s in front', async () => {
    const engine = agedWallet();
    engine.answer = 'fresh';
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    expect(gated(tree)).toBe(false);
    // From here the engine answers, but only with figures already old.
    engine.answer = 'old';
    await longStayAway();
    expect(staleFelt()).toEqual([]);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    // The launch's grace runs out at 15s: the old balance is felt, once.
    await poll();
    expect(staleFelt()).toEqual([]);
    await poll();
    expect(staleFelt()).toHaveLength(1);
    expect(gated(tree)).toBe(true);
    // Still asking only the plain question at 36s in front.
    await poll();
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    // Past 45s of old figures in front, the app resyncs on its own, as it
    // does for figures that stop arriving while it is open.
    await poll();
    await poll();
    expect(engine.client.refreshWallet).toHaveBeenCalled();
    expect(staleFelt()).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test('a short trip away is no return on old figures: nothing waits and nothing resyncs', async () => {
    const engine = agedWallet();
    engine.answer = 'fresh';
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<App />);
    });
    const before = readCount(engine.client);
    await appGoes('background');
    jest.setSystemTime(Date.now() + 5_000);
    await appGoes('active');
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(readCount(engine.client)).toBe(before + 1);
    expect(engine.client.refreshWallet).not.toHaveBeenCalled();
    expect(gated(tree)).toBe(false);
    expect(staleFelt()).toEqual([]);
    await act(async () => tree.unmount());
  });
});

test('a read that answers with fewer rows shrinks neither the page nor the cache, and a relaunch opens on every row', async () => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
  });
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  const reads = [run.full, ...run.short];
  const totals = [20_926, 20_900, 21_000, 21_500];
  // Which of the run's reads the engine answers with; the test moves it on.
  let at = 0;
  const readingOf = () => ({
    ...savedSnapshot,
    wallet: regtestWallet,
    activity: reads[at],
    balance: { ...savedSnapshot.balance, totalSats: totals[at] },
    updatedAt: Date.now(),
  });
  const client = device();
  client.startWallet = jest.fn().mockResolvedValue(undefined);
  client.snapshot = jest.fn(async () => readingOf()) as never;
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(client);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(completedRows(onPage(tree)!.activity)).toHaveLength(6);
  expect(drawnCompleted(tree)).toBe(6);
  const every = run.full.map(row => row.id).sort();
  for (at = 1; at < reads.length; at++) {
    const answered = jest.mocked(client.snapshot).mock.calls.length;
    await poll();
    expect(client.snapshot).toHaveBeenCalledTimes(answered + 1);
    // The page keeps every completed row while the balance follows the read.
    const page = onPage(tree)!;
    expect(
      completedRows(page.activity)
        .map(row => row.id)
        .sort(),
    ).toEqual(every);
    expect(page.balance.totalSats).toBe(totals[at]);
    expect(drawnCompleted(tree)).toBe(6);
    // And so does the cache the next launch opens on.
    const cached: WalletSnapshot = JSON.parse(
      records.get(`${SNAPSHOT}.saved-regtest`)!,
    ).snapshot;
    expect(completedRows(cached.activity)).toHaveLength(6);
    expect(cached.balance.totalSats).toBe(totals[at]);
  }
  // A read that fails leaves the last figures where they were.
  jest
    .mocked(client.snapshot)
    .mockRejectedValueOnce(new Error('Network is offline'));
  await poll();
  expect(onPage(tree)!.balance.totalSats).toBe(21_500);
  expect(completedRows(onPage(tree)!.activity)).toHaveLength(6);
  await act(async () => tree.unmount());
  // A relaunch opens on every row before the engine answers, with the last
  // balance seen, and a short first read after the open still shows them.
  const again = device();
  let finish!: () => void;
  again.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  at = reads.length - 1;
  again.snapshot = jest.fn(async () => readingOf()) as never;
  jest.spyOn(DeviceWallet, 'openDeviceWallet').mockResolvedValue(again);
  await act(async () => {
    tree = create(<App />);
  });
  expect(again.snapshot).not.toHaveBeenCalled();
  expect(completedRows(onPage(tree)!.activity)).toHaveLength(6);
  expect(onPage(tree)!.balance.totalSats).toBe(21_500);
  expect(drawnCompleted(tree)).toBe(6);
  await act(async () => {
    finish();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(again.snapshot).toHaveBeenCalled();
  expect(completedRows(onPage(tree)!.activity)).toHaveLength(6);
  expect(drawnCompleted(tree)).toBe(6);
  await act(async () => tree.unmount());
  jest.useRealTimers();
  // Two launches and a run of polls, so it has twice the usual budget.
}, 40000);

test('a start that ends after a switch replaced it never lets the new wallet be read before its own start ends', async () => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
  });
  records.set(
    SESSION,
    JSON.stringify({
      mode: 'device',
      network: 'regtest',
      walletId: 'saved-regtest',
      locked: false,
    }),
  );
  records.set(
    `${SNAPSHOT}.saved-regtest`,
    JSON.stringify({
      version: 1,
      walletId: 'saved-regtest',
      snapshot: savedSnapshot,
    }),
  );
  const first = device();
  let finishFirst!: () => void;
  first.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finishFirst = resolve;
      }),
  );
  first.snapshot = jest
    .fn()
    .mockResolvedValue({ ...savedSnapshot, updatedAt: Date.now() });
  // Nothing of it is cached, so a tick asks for a plain read rather than a
  // recovery, which is the read a start must hold back.
  const second = mainnetDevice();
  let finishSecond!: () => void;
  second.startWallet = jest.fn(
    () =>
      new Promise<void>(resolve => {
        finishSecond = resolve;
      }),
  );
  jest
    .spyOn(DeviceWallet, 'openDeviceWallet')
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<App />);
  });
  expect(activePhase(tree)).toBe('wallet');
  await act(async () => {
    label(tree, 'Settings').props.onPress();
  });
  let switching!: Promise<void>;
  await act(async () => {
    switching = tree.root
      .findByType(SettingsScreen)
      .props.onNetwork({ ...defaultPreferences().profiles.mainnet });
  });
  expect(second.startWallet).toHaveBeenCalledTimes(1);
  expect(activePhase(tree)).toBe('loading');
  // The first start ends long after the switch replaced it, and a poll
  // follows. The new wallet's start is still running, so it is not read.
  await act(async () => {
    finishFirst();
  });
  await poll();
  await poll();
  expect(second.snapshot).not.toHaveBeenCalled();
  expect(activePhase(tree)).toBe('loading');
  // Its own start ends, and its first read is the one that follows it.
  await act(async () => {
    finishSecond();
    await switching;
  });
  expect(second.snapshot).toHaveBeenCalledTimes(1);
  expect(onPage(tree)!.wallet.id).toBe('saved-mainnet');
  await act(async () => tree.unmount());
  jest.useRealTimers();
});
