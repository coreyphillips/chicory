import { Buffer } from 'buffer';
import { NativeModules } from 'react-native';
import * as Keychain from 'react-native-keychain';

jest.mock('../src/embedded/random', () => ({
  secureRandomBytes: (size: number) => {
    const nodeCrypto = require('crypto') as {
      randomBytes: (n: number) => Uint8Array;
    };
    return Uint8Array.from(nodeCrypto.randomBytes(size));
  },
}));
import {
  MAGIC,
  openMobileBackup,
  sealMobileBackup,
} from '../src/embedded/fullBackup';
import type { MobileBackupPayload } from '../src/embedded/fullBackup';
import {
  exportMobileBackupFile,
  mobileFileBackupAvailable,
  pickAndOpenMobileBackupFile,
} from '../src/services/fullBackup';
import {
  disableMobileCloudBackup,
  enableFilesCloudBackup,
  loadMobileCloudBackupStatus,
  syncMobileCloudBackup,
} from '../src/services/cloudBackup';

const SAMPLE_PAYLOAD: MobileBackupPayload = {
  kind: 'chicory-full-backup',
  format: 1,
  databaseEncoding: 'mobile-bundle',
  createdAt: '2026-12-23T12:00:00.000Z',
  wallets: [
    {
      id: 'mobile-wallet-1',
      record: {
        id: 'mobile-wallet-1',
        name: 'Phone wallet',
        network: 'mainnet',
        lfbw: {
          primaryUri: `02${'11'.repeat(32)}@primary.example:9735`,
          primaries: [
            {
              uri: `02${'11'.repeat(32)}@primary.example:9735`,
              fallbackUri: `02${'11'.repeat(32)}@fallback.onion:9735`,
              trusted: true,
            },
          ],
        },
        recovery: {
          mode: 'quorum',
          guardians: [
            `${'aa'.repeat(32)}@https://g1.example`,
            `${'bb'.repeat(32)}@https://g2.example`,
            `${'cc'.repeat(32)}@bolt8://02${'22'.repeat(32)}@g3.example:9735`,
          ],
        },
      },
      mnemonic:
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      scb: 'beignet-scb-v1:sample',
      recoveryGuardianEntries: [
        {
          guardianId: 'aa'.repeat(32),
          url: 'https://g1.example',
          auth: { type: 'bearer', token: 'secret-tok' },
        },
        { guardianId: 'bb'.repeat(32), url: 'https://g2.example' },
        {
          guardianId: 'cc'.repeat(32),
          url: `bolt8://02${'22'.repeat(32)}@g3.example:9735`,
        },
      ],
    },
  ],
};

test('sealMobileBackup and openMobileBackup round-trip CHICORYFULL1 asynchronously and refuse wrong passphrases or tampering', async () => {
  await expect(
    sealMobileBackup(SAMPLE_PAYLOAD, 'too short', {
      kdf: { logN: 14, r: 8, p: 1 },
    }),
  ).rejects.toThrow(/at least 12 characters/);

  const archive = await sealMobileBackup(
    SAMPLE_PAYLOAD,
    'correct horse battery staple',
    { kdf: { logN: 14, r: 8, p: 1 } },
  );
  expect(Buffer.from(archive.subarray(0, MAGIC.length)).equals(MAGIC)).toBe(
    true,
  );

  const opened = await openMobileBackup(
    archive,
    'correct horse battery staple',
  );
  expect(opened.wallets[0].mnemonic).toBe(SAMPLE_PAYLOAD.wallets[0].mnemonic);
  expect(opened.wallets[0].record.recovery?.mode).toBe('quorum');
  expect(opened.wallets[0].record.recovery?.guardians).toHaveLength(3);
  expect(opened.wallets[0].recoveryGuardianEntries?.[0].auth?.token).toBe(
    'secret-tok',
  );

  await expect(
    openMobileBackup(archive, 'wrong passphrase here'),
  ).rejects.toThrow(/does not open/);

  const tampered = Buffer.from(archive);
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] + 1) % 256;
  await expect(
    openMobileBackup(tampered, 'correct horse battery staple'),
  ).rejects.toThrow(/damaged or was modified/);
});

test('mobile file backup and opt-in OS cloud file sync bridge document picker without cloud SDKs', async () => {
  const keychainStore = new Map<string, string>();
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_user, pass, opts) => {
      const svc = typeof opts === 'object' && opts?.service ? opts.service : 'default';
      keychainStore.set(svc, pass);
      return { service: svc, storage: 'Keychain' } as never;
    });
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async opts => {
      const svc = typeof opts === 'object' && opts?.service ? opts.service : 'default';
      const val = keychainStore.get(svc);
      return val ? ({ username: 'cloud-backup', password: val, service: svc } as never) : false;
    });
  jest
    .mocked(Keychain.resetGenericPassword)
    .mockImplementation(async opts => {
      const svc = typeof opts === 'object' && opts?.service ? opts.service : 'default';
      keychainStore.delete(svc);
      return true;
    });

  const saved: Array<{ filename: string; base64: string }> = [];
  const persisted = new Map<string, string>();
  (NativeModules as Record<string, unknown>).ChicoryBackupFile = {
    save: jest.fn(async (filename: string, base64: string) => {
      saved.push({ filename, base64 });
      return true;
    }),
    pick: jest.fn(async () => saved[0]?.base64 ?? null),
    pickCloudDestination: jest.fn(async (filename: string, base64: string) => {
      const handle = 'content://com.google.android.apps.docs.storage/chicory';
      persisted.set(handle, base64);
      return { handle, label: filename };
    }),
    writePersisted: jest.fn(async (handle: string, base64: string) => {
      persisted.set(handle, base64);
      return true;
    }),
  };
  try {
    expect(mobileFileBackupAvailable()).toBe(true);
    const ok = await exportMobileBackupFile(
      SAMPLE_PAYLOAD,
      'strong mobile passphrase',
    );
    expect(ok).toBe(true);
    expect(saved[0].filename).toMatch(/^chicory-backup-.*\.chicory$/);

    const picked = await pickAndOpenMobileBackupFile(
      'strong mobile passphrase',
    );
    expect(picked?.wallets[0].id).toBe('mobile-wallet-1');
    expect(picked?.wallets[0].scb).toBe('beignet-scb-v1:sample');

    // Opt-in OS cloud file sync persists handle and updates silently.
    const enabled = await enableFilesCloudBackup(
      SAMPLE_PAYLOAD,
      'strong cloud passphrase',
      true,
    );
    expect(enabled?.enabled).toBe(true);
    expect(enabled?.provider).toBe('files');
    expect(enabled?.fileLabel).toBe('chicory-cloud-backup.chicory');

    const synced = await syncMobileCloudBackup(SAMPLE_PAYLOAD);
    expect(synced.enabled).toBe(true);
    expect(synced.lastSyncAt).toBeTruthy();

    const loaded = await loadMobileCloudBackupStatus();
    expect(loaded.enabled).toBe(true);

    const disabled = await disableMobileCloudBackup();
    expect(disabled.enabled).toBe(false);
  } finally {
    delete (NativeModules as Record<string, unknown>).ChicoryBackupFile;
  }
});
