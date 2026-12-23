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
  SEED_MAGIC,
  cloudFilenameForWallet,
  cloudWalletTag,
  isPassphraseBackupArchive,
  isSeedBackupArchive,
  openMobileBackup,
  openSeedBackup,
  sealMobileBackup,
  sealSeedBackup,
} from '../src/embedded/fullBackup';
import type {
  MobileBackupPayload,
  SeedBackupPayload,
} from '../src/embedded/fullBackup';
import {
  exportSeedBackupFile,
  mobileFileBackupAvailable,
  pickAndOpenSeedBackupFile,
} from '../src/services/fullBackup';
import {
  disableMobileCloudBackup,
  downloadAndOpenWebDavSeedBackup,
  enableFilesCloudBackup,
  enableWebDavCloudBackup,
  loadMobileCloudBackupStatus,
  setMobileCloudAutoSync,
  syncMobileCloudBackup,
  syncMobileCloudBackupIfChanged,
} from '../src/services/cloudBackup';

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_MNEMONIC =
  'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';

const SAMPLE_SEED_PAYLOAD: SeedBackupPayload = {
  kind: 'chicory-seed-backup',
  format: 1,
  createdAt: '2026-12-23T12:00:00.000Z',
  wallet: {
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
};

const SAMPLE_FULL_PAYLOAD: MobileBackupPayload = {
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
        lfbw: SAMPLE_SEED_PAYLOAD.wallet.lfbw,
        recovery: SAMPLE_SEED_PAYLOAD.wallet.recovery,
      },
      mnemonic: TEST_MNEMONIC,
      scb: 'beignet-scb-v1:sample',
      recoveryGuardianEntries: SAMPLE_SEED_PAYLOAD.wallet.recoveryGuardianEntries,
    },
  ],
};

test('sealSeedBackup and openSeedBackup derive encryption key from recovery phrase, omit mnemonic, and match Node HKDF', () => {
  // Even if caller passes a mnemonic property inside wallet, sealSeedBackup strips it.
  const payloadWithMnemonic = {
    ...SAMPLE_SEED_PAYLOAD,
    wallet: {
      ...SAMPLE_SEED_PAYLOAD.wallet,
      mnemonic: TEST_MNEMONIC,
    } as SeedBackupPayload['wallet'],
  };
  const archive = sealSeedBackup(payloadWithMnemonic, `  ${TEST_MNEMONIC.toUpperCase()}  `);
  expect(Buffer.from(archive.subarray(0, SEED_MAGIC.length)).equals(SEED_MAGIC)).toBe(true);
  expect(isSeedBackupArchive(archive)).toBe(true);
  expect(isPassphraseBackupArchive(archive)).toBe(false);

  const opened = openSeedBackup(archive, TEST_MNEMONIC);
  expect(opened.wallet.name).toBe('Phone wallet');
  expect(opened.wallet.recovery?.mode).toBe('quorum');
  expect(opened.wallet.recoveryGuardianEntries?.[0].auth?.token).toBe('secret-tok');
  expect(opened.wallet.scb).toBe('beignet-scb-v1:sample');
  expect((opened.wallet as unknown as Record<string, unknown>).mnemonic).toBeUndefined();

  expect(() => openSeedBackup(archive, OTHER_MNEMONIC)).toThrow(/does not unlock/);

  const tampered = Buffer.from(archive);
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] + 1) % 256;
  expect(() => openSeedBackup(tampered, TEST_MNEMONIC)).toThrow(/does not unlock/);

  // Deterministic privacy-preserving filename tag matches Node's crypto.hkdfSync + HMAC-SHA256.
  const nodeCrypto = require('crypto') as {
    hkdfSync: (
      digest: string,
      ikm: Uint8Array,
      salt: Uint8Array,
      info: Uint8Array,
      keylen: number,
    ) => ArrayBuffer;
    createHmac: (
      alg: string,
      key: Uint8Array,
    ) => { update: (data: string) => { digest: (enc: 'hex') => string } };
  };
  const tagKey = Buffer.from(
    nodeCrypto.hkdfSync(
      'sha256',
      Buffer.from(TEST_MNEMONIC, 'utf8'),
      Buffer.from('chicory-seed-backup-v1', 'utf8'),
      Buffer.from('chicory-cloud-tag-v1', 'utf8'),
      32,
    ),
  );
  const expectedTag = nodeCrypto
    .createHmac('sha256', tagKey)
    .update('mainnet')
    .digest('hex')
    .slice(0, 16);
  expect(cloudWalletTag(TEST_MNEMONIC, 'mainnet')).toBe(expectedTag);
  expect(cloudFilenameForWallet(TEST_MNEMONIC, 'mainnet')).toBe(
    `chicory-backup-${expectedTag}.chicory`,
  );
});

test('sealMobileBackup and openMobileBackup still open legacy Desktop/Umbrel CHICORYFULL1 archives', async () => {
  await expect(
    sealMobileBackup(SAMPLE_FULL_PAYLOAD, 'too short', {
      kdf: { logN: 14, r: 8, p: 1 },
    }),
  ).rejects.toThrow(/at least 12 characters/);

  const archive = await sealMobileBackup(
    SAMPLE_FULL_PAYLOAD,
    'correct horse battery staple',
    { kdf: { logN: 14, r: 8, p: 1 } },
  );
  expect(Buffer.from(archive.subarray(0, MAGIC.length)).equals(MAGIC)).toBe(true);
  expect(isPassphraseBackupArchive(archive)).toBe(true);

  const opened = await openMobileBackup(
    archive,
    'correct horse battery staple',
  );
  expect(opened.wallets[0].mnemonic).toBe(TEST_MNEMONIC);
  expect(opened.wallets[0].record.recovery?.mode).toBe('quorum');
  expect(opened.wallets[0].recoveryGuardianEntries?.[0].auth?.token).toBe('secret-tok');

  await expect(
    openMobileBackup(archive, 'wrong passphrase here'),
  ).rejects.toThrow(/does not open/);
});

test('mobile seed-encrypted file backup, OS cloud file sync, and WebDAV sync work without a separate password', async () => {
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

  const webdavFiles = new Map<string, Uint8Array>();
  const origFetch = globalThis.fetch;
  globalThis.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'PUT') {
      webdavFiles.set(url, new Uint8Array(init?.body as Uint8Array));
      return { ok: true, status: 201 } as Response;
    }
    const found = webdavFiles.get(url);
    if (!found) return { ok: false, status: 404 } as Response;
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () =>
        found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength),
    } as Response;
  }) as unknown as typeof fetch;

  try {
    expect(mobileFileBackupAvailable()).toBe(true);
    const expectedName = cloudFilenameForWallet(TEST_MNEMONIC, 'mainnet');

    const ok = await exportSeedBackupFile(SAMPLE_SEED_PAYLOAD, TEST_MNEMONIC);
    expect(ok).toBe(true);
    expect(saved[0].filename).toBe(expectedName);

    const picked = await pickAndOpenSeedBackupFile(TEST_MNEMONIC);
    expect(picked?.wallet.id).toBe('mobile-wallet-1');
    expect(picked?.wallet.scb).toBe('beignet-scb-v1:sample');

    // Opt-in OS cloud file sync persists handle and updates silently with no extra password.
    const enabled = await enableFilesCloudBackup(
      SAMPLE_SEED_PAYLOAD,
      TEST_MNEMONIC,
      true,
    );
    expect(enabled?.enabled).toBe(true);
    expect(enabled?.provider).toBe('files');
    expect(enabled?.fileLabel).toBe(expectedName);

    const synced = await syncMobileCloudBackup(SAMPLE_SEED_PAYLOAD, TEST_MNEMONIC);
    expect(synced.enabled).toBe(true);
    expect(synced.lastSyncAt).toBeTruthy();

    // Unchanged payload skips redundant writes; structural change (new SCB) syncs automatically.
    const writePersistedMock = (
      NativeModules.ChicoryBackupFile as { writePersisted: jest.Mock }
    ).writePersisted;
    const writesBefore = writePersistedMock.mock.calls.length;
    const skipped = await syncMobileCloudBackupIfChanged(
      SAMPLE_SEED_PAYLOAD,
      TEST_MNEMONIC,
    );
    expect(skipped).toBeNull();
    expect(writePersistedMock.mock.calls.length).toBe(writesBefore);

    const updatedPayload: SeedBackupPayload = {
      ...SAMPLE_SEED_PAYLOAD,
      wallet: {
        ...SAMPLE_SEED_PAYLOAD.wallet,
        scb: 'beignet-scb-v1:after-channel-open',
      },
    };
    const autoSynced = await syncMobileCloudBackupIfChanged(
      updatedPayload,
      TEST_MNEMONIC,
    );
    expect(autoSynced?.enabled).toBe(true);
    expect(writePersistedMock.mock.calls.length).toBe(writesBefore + 1);

    // Opt-in WebDAV cloud sync uploads under deterministic tag filename and restores by seed alone.
    const davStatus = await enableWebDavCloudBackup(
      SAMPLE_SEED_PAYLOAD,
      TEST_MNEMONIC,
      {
        url: 'https://cloud.example/dav/Chicory',
        username: 'alice',
        password: 'app-password',
      },
    );
    expect(davStatus.enabled).toBe(true);
    expect(davStatus.provider).toBe('webdav');
    expect(davStatus.webdavUrl).toBe('https://cloud.example/dav/Chicory/');
    expect(webdavFiles.has(`https://cloud.example/dav/Chicory/${expectedName}`)).toBe(true);

    const restored = await downloadAndOpenWebDavSeedBackup({
      url: 'https://cloud.example/dav/Chicory/',
      username: 'alice',
      password: 'app-password',
      mnemonic: TEST_MNEMONIC,
      network: 'mainnet',
    });
    expect(restored.wallet.name).toBe('Phone wallet');
    expect(restored.wallet.recoveryGuardianEntries?.[0].auth?.token).toBe('secret-tok');

    const loaded = await loadMobileCloudBackupStatus();
    expect(loaded.enabled).toBe(true);
    expect(loaded.autoSync).toBe(true);

    const manualOnly = await setMobileCloudAutoSync(false);
    expect(manualOnly.enabled).toBe(true);
    expect(manualOnly.autoSync).toBe(false);

    const disabled = await disableMobileCloudBackup();
    expect(disabled.enabled).toBe(false);
  } finally {
    globalThis.fetch = origFetch;
    delete (NativeModules as Record<string, unknown>).ChicoryBackupFile;
  }
});
