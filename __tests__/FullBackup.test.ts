import { Buffer } from 'buffer';
import { NativeModules } from 'react-native';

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
        lfbw: { primaryUri: `02${'11'.repeat(32)}@primary.example:9735` },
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
    },
  ],
};

test('sealMobileBackup and openMobileBackup round-trip CHICORYFULL1 and refuse wrong passphrases or tampering', () => {
  expect(() =>
    sealMobileBackup(SAMPLE_PAYLOAD, 'too short', {
      kdf: { logN: 14, r: 8, p: 1 },
    }),
  ).toThrow(/at least 12 characters/);

  const archive = sealMobileBackup(
    SAMPLE_PAYLOAD,
    'correct horse battery staple',
    { kdf: { logN: 14, r: 8, p: 1 } },
  );
  expect(Buffer.from(archive.subarray(0, MAGIC.length)).equals(MAGIC)).toBe(
    true,
  );

  const opened = openMobileBackup(archive, 'correct horse battery staple');
  expect(opened.wallets[0].mnemonic).toBe(SAMPLE_PAYLOAD.wallets[0].mnemonic);
  expect(opened.wallets[0].record.recovery?.mode).toBe('quorum');
  expect(opened.wallets[0].record.recovery?.guardians).toHaveLength(3);

  expect(() =>
    openMobileBackup(archive, 'wrong passphrase here'),
  ).toThrow(/does not open/);

  const tampered = Buffer.from(archive);
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] + 1) % 256;
  expect(() =>
    openMobileBackup(tampered, 'correct horse battery staple'),
  ).toThrow(/damaged or was modified/);
});

test('mobile file backup service bridges OS document picker save and pick without cloud SDKs', async () => {
  const saved: Array<{ filename: string; base64: string }> = [];
  (NativeModules as Record<string, unknown>).ChicoryBackupFile = {
    save: jest.fn(async (filename: string, base64: string) => {
      saved.push({ filename, base64 });
      return true;
    }),
    pick: jest.fn(async () => saved[0]?.base64 ?? null),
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
  } finally {
    delete (NativeModules as Record<string, unknown>).ChicoryBackupFile;
  }
});
