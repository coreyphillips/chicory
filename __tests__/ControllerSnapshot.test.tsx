import React from 'react';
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

test('a fresh remote wallet read uses the phone clock and ages out while the next read is pending', async () => {
  jest.useFakeTimers();
  const snapshot = await new DemoWalletClient().snapshot();
  snapshot.wallet = {
    ...snapshot.wallet,
    id: profile.walletId,
    network: profile.network,
  };
  snapshot.updatedAt = Date.now() - 60_000;
  const nextRead = jest
    .fn()
    .mockResolvedValueOnce(snapshot)
    .mockImplementation(() => new Promise(() => {}));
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
            />
          </SafeAreaProvider>
        </GestureHandlerRootView>,
      );
    });
    const canvas = () => tree!.root.findByType(Canvas);
    expect(canvas().props.stale).toBe(false);
    expect(canvas().props.snapshot.updatedAt).toBe(snapshot.updatedAt);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(46_000);
    });
    expect(canvas().props.stale).toBe(true);
  } finally {
    await act(async () => tree?.unmount());
    connection.mockRestore();
    jest.useRealTimers();
  }
});
