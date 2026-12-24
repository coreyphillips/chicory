import { Buffer } from 'buffer';
import { NativeModules } from 'react-native';
import {
  MIN_PASSPHRASE,
  cloudFilenameForWallet,
  openMobileBackup,
  openSeedBackup,
  sealMobileBackup,
  sealSeedBackup,
} from '../embedded/fullBackup';
import type {
  MobileBackupPayload,
  SeedBackupPayload,
} from '../embedded/fullBackup';

export const FULL_BACKUP_MIN_PASSPHRASE = MIN_PASSPHRASE;

export interface CloudFileDestination {
  handle: string;
  label: string;
}

interface NativeBackupFileModule {
  save(filename: string, base64: string): Promise<boolean>;
  pick(): Promise<string | null>;
  pickCloudDestination?(filename: string, base64: string): Promise<CloudFileDestination | null>;
  writePersisted?(handle: string, base64: string): Promise<boolean>;
  readPersisted?(handle: string): Promise<string | null>;
}

export function nativeBackupFileModule(): NativeBackupFileModule | null {
  const mod = NativeModules.ChicoryBackupFile as NativeBackupFileModule | undefined;
  return mod && typeof mod.save === 'function' && typeof mod.pick === 'function' ? mod : null;
}

export function mobileFileBackupAvailable(): boolean {
  return nativeBackupFileModule() !== null;
}

export function mobileCloudFileSyncAvailable(): boolean {
  const mod = nativeBackupFileModule();
  return !!(
    mod &&
    typeof mod.pickCloudDestination === 'function' &&
    typeof mod.writePersisted === 'function'
  );
}

export async function exportSeedBackupFile(
  payload: SeedBackupPayload,
  mnemonic: string,
): Promise<boolean> {
  const mod = nativeBackupFileModule();
  if (!mod) {
    throw new Error('Encrypted file backup is unavailable on this build.');
  }
  const archive = sealSeedBackup(payload, mnemonic);
  const filename = cloudFilenameForWallet(mnemonic, payload.wallet.network);
  return mod.save(filename, archive.toString('base64'));
}

export async function pickBackupFileBytes(): Promise<Buffer | null> {
  const mod = nativeBackupFileModule();
  if (!mod) {
    throw new Error('Encrypted file restore is unavailable on this build.');
  }
  const base64 = await mod.pick();
  if (!base64) return null;
  return Buffer.from(base64, 'base64');
}

export async function pickAndOpenSeedBackupFile(
  mnemonic: string,
): Promise<SeedBackupPayload | null> {
  const bytes = await pickBackupFileBytes();
  if (!bytes) return null;
  return openSeedBackup(bytes, mnemonic);
}

export async function exportMobileBackupFile(
  payload: MobileBackupPayload,
  passphrase: string,
): Promise<boolean> {
  const mod = nativeBackupFileModule();
  if (!mod) {
    throw new Error('Encrypted file backup is unavailable on this build.');
  }
  const archive = await sealMobileBackup(payload, passphrase);
  const stamp = payload.createdAt.replace(/[:.]/g, '-');
  const filename = `chicory-backup-${stamp}.chicory`;
  return mod.save(filename, archive.toString('base64'));
}

export async function pickAndOpenMobileBackupFile(
  passphrase: string,
): Promise<MobileBackupPayload | null> {
  const bytes = await pickBackupFileBytes();
  if (!bytes) return null;
  return openMobileBackup(bytes, passphrase);
}
