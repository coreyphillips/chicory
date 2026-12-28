import React from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { CreateWalletScreen } from '../src/scenes/settings/CreateWallet';
import { ChannelRecoveryPanel } from '../src/scenes/settings/ChannelRecovery';
import type {
  ChannelRecoveryAdapter,
  DetailedRecoveryStatus,
} from '../src/services/recovery';
import type { WalletAdapter } from '../src/services/wallet';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

function byLabel(tree: ReactTestRenderer, text: string) {
  return tree.root.find(
    node =>
      node.props?.accessibilityLabel === text &&
      typeof node.props?.onPress === 'function',
  );
}

function fieldByLabel(tree: ReactTestRenderer, text: string) {
  return tree.root.find(
    node =>
      node.props?.accessibilityLabel === text &&
      typeof node.props?.onChangeText === 'function',
  );
}

test('seed restore passes recoveryAutoApply when the engine advertises peer-storage auto-apply', async () => {
  const createWallet = jest.fn().mockResolvedValue({
    id: 'restored-1',
    name: 'Everyday wallet',
    network: 'regtest',
    status: 'running',
  });
  const onCreated = jest.fn().mockResolvedValue(undefined);
  const client = {
    connection: { url: 'embedded://wallet', token: 'local' },
    getConfig: jest.fn().mockResolvedValue({
      hasDefaultElectrum: true,
      recoveryAvailable: true,
      recoveryAutoApplyAvailable: true,
    }),
    createWallet,
  } as unknown as WalletAdapter;

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <CreateWalletScreen
        client={client}
        initialRestoring
        profile={{
          network: 'regtest',
          primaryUri: `02${'11'.repeat(32)}@primary.example:9735`,
          electrum: { host: 'localhost', port: 60001, tls: false },
          transport: 'native',
          relayUrl: '',
          relayToken: '',
        }}
        onCreated={onCreated}
        onBusy={jest.fn()}
      />,
    );
  });

  await act(async () => {
    fieldByLabel(tree, 'Recovery phrase').props.onChangeText(PHRASE);
  });
  await act(async () => {
    await byLabel(tree, 'Restore regtest wallet').props.onPress();
  });

  expect(createWallet).toHaveBeenCalledWith(
    expect.objectContaining({
      network: 'regtest',
      mnemonic: PHRASE,
      recoveryAutoApply: true,
    }),
  );

  await act(async () => {
    tree.unmount();
  });
});

test('ChannelRecoveryPanel adopts capsule guardians and runs live guardian restore on hold confirmation', async () => {
  const status: DetailedRecoveryStatus = {
    mode: 'peer-storage',
    state: 'running',
    importPending: true,
    importComplete: false,
    autoApply: { enabled: true, phase: 'refused', lastReason: 'Capsule names guardians' },
    capsules: {
      candidates: 1,
      best: {
        fromPeer: `02${'11'.repeat(32)}`,
        channelCount: 1,
        writerEpoch: '2',
        latestSequence: '14',
        guardians: [
          { guardianId: 'aa'.repeat(32), transports: [{ type: 'https', url: 'https://g1.example' }] },
          { guardianId: 'bb'.repeat(32), transports: [{ type: 'https', url: 'https://g2.example' }] },
          { guardianId: 'cc'.repeat(32), transports: [{ type: 'https', url: 'https://g3.example' }] },
        ],
      },
    },
    guardians: [],
    channels: [],
    heldChannels: [],
    revokedChannels: [],
  };

  const adoptCapsuleGuardians = jest.fn().mockResolvedValue(undefined);
  const restoreFromGuardians = jest
    .fn()
    .mockResolvedValue({ exact: true, framesApplied: 14, epoch: '3' });
  const adapter: ChannelRecoveryAdapter = {
    getDetailedRecoveryStatus: jest.fn().mockResolvedValue(status),
    adoptCapsuleGuardians,
    restoreFromGuardians,
    restoreFromCapsule: jest.fn(),
    updateRecoverySettings: jest.fn(),
    quoteSelfClose: jest.fn(),
    executeSelfClose: jest.fn(),
    quoteForceClose: jest.fn(),
    executeForceClose: jest.fn(),
  };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<ChannelRecoveryPanel adapter={adapter} />);
  });

  const hold = tree.root.find(
    node =>
      node.props?.accessibilityLabel === 'Hold to restore live channels' &&
      typeof node.props?.onAccessibilityAction === 'function',
  );
  await act(async () => {
    hold.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } });
  });

  expect(adoptCapsuleGuardians).toHaveBeenCalledWith('quorum');
  expect(restoreFromGuardians).toHaveBeenCalledTimes(1);

  await act(async () => {
    tree.unmount();
  });
});
