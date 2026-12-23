import { Buffer } from 'buffer';
import { NativeModules } from 'react-native';
import {
  openMobileBackup,
  sealMobileBackup,
} from '../embedded/fullBackup';
import type { MobileBackupPayload } from '../embedded/fullBackup';

interface NativeBackupFileModule {
  save(filename: string, base64: string): Promise<boolean>;
  pick(): Promise<string | null>;
}

function nativeBackupModule(): NativeBackupFileModule | null {
  const mod = (NativeModules as { ChicoryBackupFile?: NativeBackupFileModule })
    .ChicoryBackupFile;
  return mod && typeof mod.save === 'function' && typeof mod.pick === 'function'
    ? mod
    : null;
}

export function mobileFileBackupAvailable(): boolean {
  return nativeBackupModule() !== null;
}

/**
 * Encrypts a Chicory backup payload under `passphrase` and hands the .chicory
 * file to the OS document picker so the user can save it to iCloud Drive,
 * Google Drive, Nextcloud, or local Files without any cloud SDK.
 */
export async function exportMobileBackupFile(
  payload: MobileBackupPayload,
  passphrase: string,
): Promise<boolean> {
  const mod = nativeBackupModule();
  if (!mod) {
    throw new Error('Encrypted file backup is not available on this device.');
  }
  const archive = sealMobileBackup(payload, passphrase);
  const stamp = payload.createdAt.replace(/[:.]/g, '-');
  const filename = `chicory-backup-${stamp}.chicory`;
  return mod.save(filename, archive.toString('base64'));
}

/**
 * Opens the OS document picker so the user can choose a .chicory backup from
 * local Files, iCloud Drive, Google Drive, or Nextcloud, then decrypts and
 * validates it locally under `passphrase`.
 */
export async function pickAndOpenMobileBackupFile(
  passphrase: string,
): Promise<MobileBackupPayload | null> {
  const mod = nativeBackupModule();
  if (!mod) {
    throw new Error('Encrypted file backup is not available on this device.');
  }
  const base64 = await mod.pick();
  if (!base64) return null;
  const archive = Buffer.from(base64, 'base64');
  return openMobileBackup(archive, passphrase);
}
