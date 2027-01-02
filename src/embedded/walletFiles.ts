import { open } from '@op-engineering/op-sqlite';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import type { WalletFileDevice, WalletFiles } from '@beignet/portable-engine';
import type { StorageNamespace } from './storage';
import { secureRandomBytes } from './random';

const serviceFor = (name: StorageNamespace) =>
  'com.chicory.wallet.file-identity.' + name;
const fresh = (n: number) => Buffer.from(secureRandomBytes(n)).toString('hex');

function assertLive(live: () => boolean) {
  if (!live()) throw new Error('The device wallet storage is closed.');
}

// Requested by the engine only after an ordinary wallet exists. Keep the
// random identity separate from both SQLCipher and the wallet's own files.
export function leasedFiles(
  namespace: StorageNamespace,
  driver: Omit<
    WalletFileDevice,
    'wallet' | 'device' | 'namespace' | 'nextSlot'
  >,
) {
  const pending = new Map<string, Promise<WalletFiles>>();
  let identity: Promise<string> | undefined;
  const { live } = driver;
  async function device() {
    const service = serviceFor(namespace);
    const saved = await Keychain.getGenericPassword({ service });
    assertLive(live);
    if (saved) {
      if (!/^[a-f0-9]{64}$/.test(saved.password))
        throw new Error('Invalid device wallet identity.');
      return saved.password;
    }
    const value = fresh(32);
    if (
      !(await Keychain.setGenericPassword('wallet-files', value, {
        service,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }))
    ) {
      throw new Error('Could not save the device wallet identity.');
    }
    return value;
  }
  async function start(wallet: string) {
    const { createWalletFiles } = await import('@beignet/portable-engine');
    assertLive(live);
    identity ??= device();
    const id = await identity;
    assertLive(live);
    return createWalletFiles({
      ...driver,
      wallet,
      namespace,
      device: id,
      nextSlot: () => fresh(16),
    });
  }
  return async (wallet: string) => {
    assertLive(live);
    if (
      !/^\/wallet\/(mainnet|testnet|regtest)\.db$/.test(wallet) ||
      (namespace !== 'legacy' && wallet !== '/wallet/' + namespace + '.db')
    )
      throw new Error('Invalid device wallet path.');
    const result = pending.get(wallet) ?? start(wallet);
    pending.set(wallet, result);
    return result;
  };
}

// Erasure reads just the signer directory, never the wallet registry or keys
// for opening channels. Include staged slots as well as every archived signer.
export async function signerSlots(
  namespace: StorageNamespace,
  volumeName: string,
  keyService: string,
) {
  const key = await Keychain.getGenericPassword({ service: keyService });
  if (!key) throw new Error('The device vault is unavailable.');
  const { walletSignerPaths } = await import('@beignet/portable-engine');
  const db = open({
    name: volumeName,
    encryptionKey: key.password,
    failOnCreate: true,
    readOnly: true,
  });
  try {
    const networks =
      namespace === 'legacy' ? ['mainnet', 'regtest', 'testnet'] : [namespace];
    return networks.flatMap(net => {
      const row = db.executeSync('SELECT content FROM files WHERE path = ?', [
        `/wallet/${net}.db.opening-signer`,
      ]).rows[0];
      if (!row) return [];
      const bytes = row.content;
      if (bytes instanceof ArrayBuffer)
        return walletSignerPaths(new Uint8Array(bytes));
      if (ArrayBuffer.isView(bytes))
        return walletSignerPaths(
          new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        );
      throw new Error('Could not read device wallet storage.');
    });
  } finally {
    db.close();
  }
}
export const clearFileIdentity = (namespace: StorageNamespace) =>
  Keychain.resetGenericPassword({ service: serviceFor(namespace) });
