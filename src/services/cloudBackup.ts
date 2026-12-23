import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2';
import * as Keychain from 'react-native-keychain';
import {
  cloudFilenameForWallet,
  sealSeedBackup,
} from '../embedded/fullBackup';
import type { SeedBackupPayload } from '../embedded/fullBackup';
import { nativeBackupFileModule } from './fullBackup';

const BACKUP_SERVICE = 'com.chicory.cloud-backup.v2';
const LEGACY_BACKUP_SERVICE = 'com.chicory.cloud-backup.v1';

interface StoredFileBackupConfig {
  enabled: boolean;
  fileHandle?: string;
  fileLabel?: string;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastSyncedHash?: string | null;
  lastError: string | null;
}

export interface MobileCloudBackupStatus {
  enabled: boolean;
  fileLabel: string;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export function hashSeedBackupPayload(payload: SeedBackupPayload): string {
  const bytes = Uint8Array.from(
    Buffer.from(JSON.stringify(payload.wallet), 'utf8'),
  );
  return Buffer.from(sha256(bytes)).toString('hex');
}

function defaultStored(): StoredFileBackupConfig {
  return {
    enabled: false,
    autoSync: true,
    lastSyncAt: null,
    lastError: null,
  };
}

function toPublicStatus(cfg: StoredFileBackupConfig): MobileCloudBackupStatus {
  return {
    enabled: cfg.enabled === true && Boolean(cfg.fileHandle),
    fileLabel: cfg.fileLabel || '',
    autoSync: cfg.autoSync !== false,
    lastSyncAt: cfg.lastSyncAt || null,
    lastError: cfg.lastError || null,
  };
}

async function readStoredConfig(): Promise<StoredFileBackupConfig> {
  try {
    const creds = await Keychain.getGenericPassword({ service: BACKUP_SERVICE });
    if (creds && typeof creds !== 'boolean' && creds.password) {
      const parsed = JSON.parse(creds.password) as Partial<StoredFileBackupConfig>;
      return { ...defaultStored(), ...parsed };
    }
  } catch {}
  return defaultStored();
}

async function writeStoredConfig(cfg: StoredFileBackupConfig): Promise<void> {
  await Keychain.setGenericPassword('file-backup', JSON.stringify(cfg), {
    service: BACKUP_SERVICE,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function loadMobileCloudBackupStatus(): Promise<MobileCloudBackupStatus> {
  return toPublicStatus(await readStoredConfig());
}

/**
 * Enable opt-in seed-encrypted automatic file backup backed by the OS document
 * picker (local storage, iCloud Drive, Google Drive, Nextcloud, Proton Drive).
 * Prompts once for the destination file, writes the first CHICORYSEED1 archive
 * (encrypted with a key derived from the wallet's recovery phrase), and saves
 * the persisted OS file handle in device Keychain. No extra password needed.
 */
export async function enableFilesCloudBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
  autoSync = true,
): Promise<MobileCloudBackupStatus | null> {
  const mod = nativeBackupFileModule();
  if (!mod || typeof mod.pickCloudDestination !== 'function') {
    throw new Error('Automatic file backup is unavailable on this build.');
  }
  const archive = sealSeedBackup(payload, mnemonic);
  const filename = cloudFilenameForWallet(mnemonic, payload.wallet.network);
  const picked = await mod.pickCloudDestination(filename, archive.toString('base64'));
  if (!picked) return null;
  const next: StoredFileBackupConfig = {
    ...(await readStoredConfig()),
    enabled: true,
    fileHandle: picked.handle,
    fileLabel: picked.label,
    autoSync,
    lastSyncAt: new Date().toISOString(),
    lastSyncedHash: hashSeedBackupPayload(payload),
    lastError: null,
  };
  await writeStoredConfig(next);
  return toPublicStatus(next);
}

export async function syncMobileCloudBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
): Promise<MobileCloudBackupStatus> {
  const cfg = await readStoredConfig();
  if (!cfg.enabled || !cfg.fileHandle) {
    throw new Error('Enable automatic backup in Settings first.');
  }
  try {
    const archive = sealSeedBackup(payload, mnemonic);
    const mod = nativeBackupFileModule();
    if (!mod || typeof mod.writePersisted !== 'function') {
      throw new Error('Re-select your backup file in Settings.');
    }
    await mod.writePersisted(cfg.fileHandle, archive.toString('base64'));
    const next: StoredFileBackupConfig = {
      ...cfg,
      lastSyncAt: new Date().toISOString(),
      lastSyncedHash: hashSeedBackupPayload(payload),
      lastError: null,
    };
    await writeStoredConfig(next);
    return toPublicStatus(next);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backup update failed.';
    await writeStoredConfig({ ...cfg, lastError: message }).catch(() => {});
    throw new Error(message);
  }
}

/**
 * Syncs only when automatic backup is enabled and the structural wallet backup
 * payload (primaries, Quorum Guardians, Electrum, or static channel backup)
 * differs from the last written hash. Avoids redundant writes on routine
 * Lightning sends/receives whose channel state is protected live by the
 * primary node or Quorum Guardians.
 */
export async function syncMobileCloudBackupIfChanged(
  payload: SeedBackupPayload,
  mnemonic: string,
): Promise<MobileCloudBackupStatus | null> {
  const cfg = await readStoredConfig();
  if (!cfg.enabled || !cfg.autoSync || !cfg.fileHandle) return null;
  const nextHash = hashSeedBackupPayload(payload);
  if (cfg.lastSyncedHash && cfg.lastSyncedHash === nextHash) return null;
  return syncMobileCloudBackup(payload, mnemonic);
}

export async function disableMobileCloudBackup(): Promise<MobileCloudBackupStatus> {
  const cleared = defaultStored();
  await Keychain.resetGenericPassword({ service: BACKUP_SERVICE }).catch(() => {});
  await Keychain.resetGenericPassword({ service: LEGACY_BACKUP_SERVICE }).catch(() => {});
  return toPublicStatus(cleared);
}

export async function setMobileCloudAutoSync(
  autoSync: boolean,
): Promise<MobileCloudBackupStatus> {
  const cfg = await readStoredConfig();
  const next: StoredFileBackupConfig = { ...cfg, autoSync };
  await writeStoredConfig(next);
  return toPublicStatus(next);
}
