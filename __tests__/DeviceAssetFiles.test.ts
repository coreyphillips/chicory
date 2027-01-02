import { open } from '@op-engineering/op-sqlite';
import * as Keychain from 'react-native-keychain';
import { secureRandomBytes } from '../src/embedded/random';
import {
  openEncryptedDeviceStorage,
  safeDatabaseName,
  eraseDeviceStorage,
} from '../src/embedded/storage';

jest.mock('@op-engineering/op-sqlite', () => ({
  isSQLCipher: () => true,
  open: jest.fn(),
}));
jest.mock('../src/embedded/random', () => ({ secureRandomBytes: jest.fn() }));
const wallet = '/wallet/regtest.db';
const signer = wallet + '.opening-signer';
const name = (path: string) => safeDatabaseName(path, 'regtest');
const key = 'a'.repeat(64);
const read = { fileMustExist: true, readonly: true, timeout: 0 };
const mockValues = new Map<string, string>();
const mockFiles = new Map<string, Uint8Array>();
const deleted: string[] = [];
let fault = '';
let opened: string[];
let sequence = 0;
beforeEach(() => {
  jest.clearAllMocks();
  deleted.length = 0;
  fault = '';
  opened = [];
  mockValues.clear();
  mockFiles.clear();
  jest
    .mocked(secureRandomBytes)
    .mockImplementation(n => new Uint8Array(n).fill(++sequence));
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async options => {
    const password = mockValues.get(options!.service!);
    return password ? ({ password } as never) : false;
  });
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_, password, options) => {
      mockValues.set(options!.service!, password);
      return { service: options!.service } as never;
    });
  mockValues.set('com.beignet.wallet.embedded.database-key.regtest', key);
  jest.mocked(open).mockImplementation(
    options =>
      ({
        executeSync(sql: string, params: unknown[] = []) {
          opened.push(sql);
          if (fault === 'locked' && sql === 'BEGIN EXCLUSIVE')
            throw new Error('busy');
          if (fault === 'directory' && sql.startsWith('SELECT content'))
            throw new Error('read failed');
          if (sql.startsWith('INSERT INTO files'))
            mockFiles.set(String(params[0]), params[1] as Uint8Array);
          const content = mockFiles.get(String(params[0]));
          const rows =
            sql === 'PRAGMA cipher_version'
              ? [{ version: 'fixture' }]
              : sql === 'PRAGMA synchronous'
              ? [{ value: 2 }]
              : sql.includes('wal_checkpoint')
              ? [{ busy: 0 }]
              : sql.startsWith('SELECT content') && content
              ? [{ content }]
              : [];
          return { rows };
        },
        close: jest.fn(),
        walletFile: (file: string, remove: boolean) => {
          expect(options.name).toBe('beignet-runtime-lease.sqlite');
          expect(opened.lastIndexOf('BEGIN EXCLUSIVE')).toBeGreaterThan(
            opened.lastIndexOf('ROLLBACK'),
          );
          if (!remove) return file === name('device-volume');
          if (fault === 'signer' && file.includes('opening-'))
            throw new Error('unlink failed');
          deleted.push(file);
          return true;
        },
      } as never),
  );
});
test('only an explicit request under the lease creates a separate device identity', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
    const [one, two] = await Promise.all([
      storage.walletFiles(wallet),
      storage.walletFiles(wallet),
    ]);
    expect(one).toBe(two);
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
    expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
      expect.any(String),
      expect.not.stringMatching(key),
      expect.objectContaining({
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }),
    );
    await expect(storage.walletFiles('/wallet/other.db')).rejects.toThrow();
    const db = one.open(wallet, read);
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: name(wallet),
        readOnly: true,
        failOnCreate: true,
        encryptionKey: key,
      }),
    );
    db.close();
  } finally {
    storage.close();
  }
  await expect(storage.walletFiles(wallet)).rejects.toThrow();
});
test('lease closure blocks old file adapters and storage factories', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await storage.walletFiles(wallet);
    storage.close();
    expect(() => files.identity(wallet)).toThrow();
    expect(() => storage.databaseFactory(wallet)).toThrow();
  } finally {
    storage.close();
  }
});
test('a device ID must be saved before the wallet can enroll', async () => {
  jest.mocked(Keychain.setGenericPassword).mockResolvedValueOnce(false);
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    await expect(storage.walletFiles(wallet)).rejects.toThrow();
    expect(mockFiles.size).toBe(0);
  } finally {
    storage.close();
  }
});
test('the wallet stays closed while a slot directory is being erased', async () => {
  const erasing = eraseDeviceStorage();
  await expect(openEncryptedDeviceStorage('regtest')).rejects.toThrow(
    'already open',
  );
  await erasing;
});
test('another runtime holding the exclusive lease prevents every erase operation', async () => {
  fault = 'locked';
  await expect(eraseDeviceStorage()).rejects.toThrow('already open');
  expect(Keychain.getGenericPassword).not.toHaveBeenCalled();
  expect(Keychain.resetGenericPassword).not.toHaveBeenCalled();
  expect(deleted).toEqual([]);
  expect(open).toHaveBeenCalledTimes(1);
});
test.each(['directory', 'signer'])(
  'erase after %s failure preserves its vault and retries even without a device ID',
  async failure => {
    const storage = await openEncryptedDeviceStorage('regtest');
    try {
      const files = await storage.walletFiles(wallet);
      files.create(signer);
      files.sync(signer);
    } finally {
      storage.close();
    }
    mockValues.delete('com.chicory.wallet.file-identity.regtest');
    fault = failure;
    await expect(eraseDeviceStorage()).rejects.toThrow('could not be removed');
    expect(deleted).not.toContain(name('device-volume'));
    expect(Keychain.resetGenericPassword).not.toHaveBeenCalledWith({
      service: 'com.beignet.wallet.embedded.database-key.regtest',
    });
    expect(Keychain.resetGenericPassword).not.toHaveBeenCalledWith({
      service: 'com.chicory.wallet.file-identity.regtest',
    });
    expect(opened.at(-1)).toBe('ROLLBACK');
    fault = '';
    await eraseDeviceStorage();
    const removed = deleted.findIndex(path => path.includes('opening-'));
    expect(removed).toBeGreaterThanOrEqual(0);
    expect(deleted.indexOf(name('device-volume'))).toBeGreaterThan(removed);
    expect(deleted).not.toContain('beignet-runtime-lease.sqlite');
    expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
      service: 'com.beignet.wallet.embedded.database-key.regtest',
    });
  },
);
test('failed signer cleanup keeps its staged slot until the next lease', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await storage.walletFiles(wallet);
    files.create(signer);
    files.sync(signer);
    fault = 'signer';
    expect(() => files.remove(signer)).toThrow('unlink failed');
    expect(() => files.exists(signer)).toThrow();
  } finally {
    storage.close();
  }
  fault = '';
  const retry = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await retry.walletFiles(wallet);
    expect(files.exists(signer)).toBe(false);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toContain('opening-');
  } finally {
    retry.close();
  }
});
test('an unreadable device ID cannot be replaced silently', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    mockValues.set('com.chicory.wallet.file-identity.regtest', 'malformed');
    await expect(storage.walletFiles(wallet)).rejects.toThrow(
      'Invalid device wallet identity',
    );
    expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
  } finally {
    storage.close();
  }
});
test('an interrupted creation is cleaned up before a new signer is made', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await storage.walletFiles(wallet);
    files.create(signer);
    expect(opened).toContain('PRAGMA busy_timeout = 0');
  } finally {
    storage.close();
  }
  const again = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await again.walletFiles(wallet);
    expect(files.exists(signer)).toBe(false);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toContain('opening-');
    expect(deleted[0]).not.toBe(name(wallet));
  } finally {
    again.close();
  }
});
test('app restarts keep the identity and erasing includes staged and archived slots', async () => {
  const storage = await openEncryptedDeviceStorage('regtest');
  let id: string;
  try {
    const files = await storage.walletFiles(wallet);
    files.create(signer);
    id = files.identity(signer);
    files.sync(signer);
  } finally {
    storage.close();
  }
  const again = await openEncryptedDeviceStorage('regtest');
  try {
    const files = await again.walletFiles(wallet);
    expect(files.identity(signer)).toEqual(id);
    files.rename(signer, signer + '.1');
    files.create(signer);
  } finally {
    again.close();
  }
  await eraseDeviceStorage();
  expect(
    deleted.filter(path =>
      path.startsWith(name('/wallet/opening-').replace('.sqlite', '')),
    ),
  ).toHaveLength(2);
  expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
    service: 'com.chicory.wallet.file-identity.regtest',
  });
});
