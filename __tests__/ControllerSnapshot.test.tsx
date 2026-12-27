import React from 'react';
import { Alert, AppState, RefreshControl } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { OpeningWallet } from '../src/scenes/phases/Loading';
import {
  clearControllerSnapshot,
  loadControllerSnapshot,
  saveControllerSnapshot,
} from '../src/services/controllerSnapshot';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DemoWalletClient } from '@beignet/wallet-core';
import { ControllerWallet } from '../src/screens/ControllerWallet';
import * as Iroh from '../src/services/controllerTransport';
import { controllerStatus } from '../src/services/controllerWallet';
import type { ControllerProfile } from '../src/services/controllerSelection';
import { Canvas } from '../src/stage/Canvas';

const profile: ControllerProfile = {
  host: 'a'.repeat(64),
  relay: 'https://relay.example',
  walletId: 'paired',
  name: 'Umbrel',
  network: 'regtest',
  deviceSecret: 'A'.repeat(43) + '=',
};
const status = {
  walletId: profile.walletId,
  network: profile.network,
  name: profile.name,
  state: 'approved',
  permissions: { spend: true },
};

test.each(['approved', 'pending'])(
  'rejects an invalid name in a %s pairing status',
  async state => {
    const transport = {
      request: jest.fn().mockResolvedValue({ ...status, state, name: {} }),
      close: jest.fn(),
    };
    await expect(controllerStatus(profile, transport)).rejects.toMatchObject({
      code: 'SCOPE_MISMATCH',
    });
  },
);

test('paired Settings polls quietly, ages a pending read on the phone clock, and shows a manual pull', async () => {
  jest.useFakeTimers();
  const snapshot = await new DemoWalletClient().snapshot();
  snapshot.wallet = {
    ...snapshot.wallet,
    id: profile.walletId,
    network: profile.network,
  };
  snapshot.updatedAt = Date.now() - 60_000;
  let finishRead!: (value: typeof snapshot) => void;
  const nextRead = jest
    .fn()
    .mockResolvedValueOnce(snapshot)
    .mockImplementation(
      () =>
        new Promise(resolve => {
          finishRead = resolve;
        }),
    );
  const transport = {
    request: jest.fn(async command =>
      command.op === 'status' ? status : nextRead(),
    ),
    close: jest.fn(async () => {}),
  };
  const connection = jest
    .spyOn(Iroh, 'createControllerTransport')
    .mockReturnValue(transport);
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => {
      tree = create(
        <GestureHandlerRootView>
          <SafeAreaProvider>
            <ControllerWallet
              profile={profile}
              choose={jest.fn()}
              forget={jest.fn()}
              scan={jest.fn()}
              pairings={[]}
              pairingOpen={false}
            />
          </SafeAreaProvider>
        </GestureHandlerRootView>,
      );
    });
    const canvas = () => tree!.root.findByType(Canvas);
    expect(canvas().props.stale).toBe(false);
    expect(canvas().props.snapshot.updatedAt).toBe(snapshot.updatedAt);
    const settings = tree!.root
      .findAllByProps({ accessibilityLabel: 'Settings' })
      .find(item => typeof item.props.onPress === 'function')!;
    await act(async () => settings.props.onPress());
    const pull = () => tree!.root.findByType(RefreshControl);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(nextRead).toHaveBeenCalledTimes(2);
    expect(pull().props.refreshing).toBe(false);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(36_000);
    });
    expect(canvas().props.stale).toBe(true);
    await act(async () => {
      pull().props.onRefresh();
    });
    expect(pull().props.refreshing).toBe(true);
    expect(nextRead).toHaveBeenCalledTimes(2);
    await act(async () => finishRead(snapshot));
    expect(pull().props.refreshing).toBe(false);
  } finally {
    await act(async () => tree?.unmount());
    connection.mockRestore();
    jest.useRealTimers();
  }
});

test('cold reconnect shows the wallet skeleton and keeps management under Settings until the first authenticated balance arrives', async () => {
  const snapshot = await new DemoWalletClient().snapshot();
  snapshot.wallet = {
    ...snapshot.wallet,
    id: profile.walletId,
    network: profile.network,
  };
  let approve!: (grant: typeof status) => void;
  let finish!: (value: typeof snapshot) => void;
  const grant = new Promise<typeof status>(resolve => {
    approve = resolve;
  });
  const request = jest.fn(async command =>
    command.op === 'status' ? grant : snapshot,
  );
  const transport = jest
    .spyOn(Iroh, 'createControllerTransport')
    .mockReturnValue({
      request: request as never,
      close: jest.fn(async () => {}),
    });
  let tree!: ReactTestRenderer;
  const button = (name: string) =>
    tree.root
      .findAllByProps({ accessibilityLabel: name })
      .find(node => typeof node.props.onPress === 'function');
  try {
    await act(async () => {
      tree = create(
        <GestureHandlerRootView>
          <SafeAreaProvider>
            <ControllerWallet
              profile={profile}
              choose={jest.fn()}
              forget={jest.fn()}
              scan={jest.fn()}
              pairings={[]}
              pairingOpen={false}
            />
          </SafeAreaProvider>
        </GestureHandlerRootView>,
      );
    });
    expect(tree.root.findByType(OpeningWallet)).toBeDefined();
    expect(button('Use wallet on this phone')).toBeUndefined();
    expect(button('Forget pairing')).toBeUndefined();
    await act(async () => button('Settings')!.props.onPress());
    expect(button('Forget pairing')).toBeDefined();
    await act(async () => button('Close')!.props.onPress());
    expect(tree.root.findByType(OpeningWallet)).toBeDefined();
    await act(async () => approve(status));
    const original = tree.root.findByType(Canvas);
    expect(original.props.stale).toBe(false);
    expect(
      request.mock.calls.filter(([command]) => command.action === 'snapshot'),
    ).toHaveLength(1);
    // Returning to an already open wallet keeps its canvas while permission
    // and the live snapshot are checked again.
    const nextSnapshot = new Promise<typeof snapshot>(resolve => {
      finish = resolve;
    });
    request.mockImplementation(async command =>
      command.op === 'status' ? status : nextSnapshot,
    );
    const change = (state: 'background' | 'active') =>
      act(async () => {
        jest
          .mocked(AppState.addEventListener)
          .mock.calls.filter(([event]) => event === 'change')
          .forEach(([, notify]) => notify(state));
      });
    await change('background');
    await change('active');
    expect(tree.root.findByType(Canvas)).toBe(original);
    expect(original.props.stale).toBe(true);
    expect(tree.root.findAllByType(OpeningWallet)).toHaveLength(0);
    await act(async () => finish(snapshot));
    expect(original.props.stale).toBe(false);
  } finally {
    await act(async () => tree?.unmount());
    transport.mockRestore();
  }
});

test('cached overview is scoped, read-only and erased on revocation; Settings can forget the unreachable pairing', async () => {
  const paired = {
    ...profile,
    notes: { file: 'receipt-fixture', key: 'unused' },
  };
  const entries = new Map<string, string>();
  const get = jest
    .spyOn(Keychain, 'getGenericPassword')
    .mockImplementation(async options => {
      const password = entries.get(options!.service!);
      return password ? ({ password } as never) : false;
    });
  const save = jest
    .spyOn(Keychain, 'setGenericPassword')
    .mockImplementation(async (_name, password, options) => {
      entries.set(options!.service!, password);
      return {} as never;
    });
  const erase = jest
    .spyOn(Keychain, 'resetGenericPassword')
    .mockImplementation(async options => {
      entries.delete(options!.service!);
      return {} as never;
    });
  const snapshot = await new DemoWalletClient().snapshot();
  snapshot.wallet = {
    ...snapshot.wallet,
    id: profile.walletId,
    network: profile.network,
  };
  snapshot.demo = false;
  snapshot.activity = Array.from({ length: 51 }, (_, i) => ({
    ...snapshot.activity[0],
    id: 'activity-' + i,
    reference: 'excluded request',
  }));
  const forget = jest.fn(async () => {});
  let reject!: (error: Error) => void;
  const delayed = new Promise<never>((_, fail) => {
    reject = fail;
  });
  const request = jest.fn(async () => delayed);
  const transport = jest
    .spyOn(Iroh, 'createControllerTransport')
    .mockReturnValue({ request, close: jest.fn(async () => {}) });
  const confirm = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let tree!: ReactTestRenderer;
  const button = (name: string) =>
    tree.root
      .findAllByProps({ accessibilityLabel: name })
      .find(node => typeof node.props.onPress === 'function');
  try {
    await saveControllerSnapshot(paired, snapshot);
    expect((await loadControllerSnapshot(paired))!.activity).toHaveLength(50);
    expect([...entries.values()][0]).not.toContain('excluded request');
    expect(
      await loadControllerSnapshot({ ...paired, host: 'b'.repeat(64) }),
    ).toBeNull();
    expect(
      await loadControllerSnapshot({
        ...paired,
        notes: { ...paired.notes, file: 'different' },
      }),
    ).toBeNull();
    await act(async () => {
      tree = create(
        <GestureHandlerRootView>
          <SafeAreaProvider>
            <ControllerWallet
              profile={paired}
              choose={jest.fn()}
              forget={forget}
              scan={jest.fn()}
              pairings={[]}
              pairingOpen={false}
            />
          </SafeAreaProvider>
        </GestureHandlerRootView>,
      );
    });
    const canvas = tree.root.findByType(Canvas);
    expect(canvas.props.stale).toBe(true);
    expect(canvas.props.snapshot.balance.totalSats).toBe(
      snapshot.balance.totalSats,
    );
    await expect(canvas.props.client.prepareSend({})).rejects.toThrow(
      'permission',
    );
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () =>
      reject(
        Object.assign(new Error('Pair again'), { code: 'DEVICE_NOT_PAIRED' }),
      ),
    );
    expect(tree.root.findAllByType(Canvas)).toHaveLength(0);
    expect(await loadControllerSnapshot(paired)).toBeNull();
    expect(button('Forget pairing')).toBeUndefined();
    expect(button('Reconnect')).toBeDefined();
    await act(async () => button('Settings')!.props.onPress());
    await act(async () => button('Forget pairing')!.props.onPress());
    await act(async () =>
      confirm.mock.calls[0][2]!.find(
        action => action.text === 'Forget on phone',
      )!.onPress!(),
    );
    expect(forget).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
    await clearControllerSnapshot(paired);
    confirm.mockRestore();
    transport.mockRestore();
    erase.mockRestore();
    save.mockRestore();
    get.mockRestore();
  }
});
