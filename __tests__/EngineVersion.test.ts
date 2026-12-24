import { createPortableRuntime } from '@beignet/portable-engine';

// Exercise the installed engine, rather than mocking the wallet adapter. A
// passing UI test must not hide a stale native dependency after an upgrade.
test('the installed engine reports the verified upstream release', async () => {
  const runtime = await createPortableRuntime({
    volume: {
      read: () => null,
      write: () => {
        throw new Error('No wallet should be written');
      },
      remove: () => {},
      rename: () => {},
    },
    databaseFactory: () => {
      throw new Error('No database should be opened');
    },
    socketFactory: () => {
      throw new Error('No network should be opened');
    },
  });
  try {
    // This fork shares #122's version string. Exercise the installed lifecycle
    // API that Android uses, including transitions before the node starts.
    runtime.setAppBackgrounded(true);
    runtime.setAppBackgrounded(false);
    // The redial on return (patches/@beignet+portable-engine).
    runtime.redialPrimaries();
    const config = await runtime.request({ path: '/api/config' });
    expect(config.engineVersion).toBe('0.41.0-portable');
    expect(config.offlineReceiveAvailable).toBe(true);
    expect(config.concurrentOfflineReceiveAvailable).toBe(true);
    // Ranked primaries and the channel send (coreyphillips/beignet#1924).
    expect(config.primariesAvailable).toBe(true);
    expect(config.channelSendAvailable).toBe(true);
    // A Porch link as a primary node (coreyphillips/beignet#1980).
    expect(config.porchPrimaryAvailable).toBe(true);
    // Peer-storage auto-apply and Tier 3 Quorum Guardian recovery.
    expect(config.recoveryAvailable).toBe(true);
    expect(config.recoveryAutoApplyAvailable).toBe(true);
    expect(config.recoveryGuardiansAvailable).toBe(true);
  } finally {
    await runtime.close();
  }
});
