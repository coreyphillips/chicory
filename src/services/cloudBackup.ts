import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2';
import * as Keychain from 'react-native-keychain';
import {
  MAX_ARCHIVE_BYTES,
  cloudFilenameForWallet,
  openSeedBackup,
  sealSeedBackup,
} from '../embedded/fullBackup';
import type { SeedBackupPayload } from '../embedded/fullBackup';
import { nativeBackupFileModule } from './fullBackup';

const CLOUD_SERVICE = 'com.chicory.cloud-backup.v2';
const LEGACY_CLOUD_SERVICE = 'com.chicory.cloud-backup.v1';
const REQUEST_TIMEOUT_MS = 30_000;

export type MobileCloudProvider = 'files' | 'webdav';

interface StoredCloudBackupConfig {
  enabled: boolean;
  provider: MobileCloudProvider;
  fileHandle?: string;
  fileLabel?: string;
  webdavUrl?: string;
  webdavUsername?: string;
  webdavPassword?: string;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastSyncedHash?: string | null;
  lastError: string | null;
}

export function hashSeedBackupPayload(payload: SeedBackupPayload): string {
  const bytes = Uint8Array.from(
    Buffer.from(JSON.stringify(payload.wallet), 'utf8'),
  );
  return Buffer.from(sha256(bytes)).toString('hex');
}

export interface MobileCloudBackupStatus {
  enabled: boolean;
  provider: MobileCloudProvider;
  fileLabel: string;
  webdavUrl: string;
  webdavUsername: string;
  hasWebdavPassword: boolean;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

function defaultStored(): StoredCloudBackupConfig {
  return {
    enabled: false,
    provider: 'files',
    autoSync: true,
    lastSyncAt: null,
    lastError: null,
  };
}

function toPublicStatus(cfg: StoredCloudBackupConfig): MobileCloudBackupStatus {
  return {
    enabled: cfg.enabled === true,
    provider: cfg.provider === 'webdav' ? 'webdav' : 'files',
    fileLabel: cfg.fileLabel || '',
    webdavUrl: cfg.webdavUrl || '',
    webdavUsername: cfg.webdavUsername || '',
    hasWebdavPassword: Boolean(cfg.webdavPassword),
    autoSync: cfg.autoSync !== false,
    lastSyncAt: cfg.lastSyncAt || null,
    lastError: cfg.lastError || null,
  };
}

/**
 * Normalizes a Nextcloud or WebDAV folder URL. If the user pasted a specific
 * .chicory file URL, strips its filename so per-wallet seed-derived filenames
 * (chicory-backup-<tag>.chicory) resolve consistently across Mobile, Desktop,
 * and Umbrel.
 */
export function normalizeWebDavUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error('Enter a Nextcloud or WebDAV URL.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid https:// or http:// WebDAV URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Cloud backup URLs must use https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Enter username and app password in the separate fields instead of the URL.');
  }
  let pathname = parsed.pathname || '/';
  if (pathname.toLowerCase().endsWith('.chicory')) {
    pathname = pathname.slice(0, pathname.lastIndexOf('/') + 1) || '/';
  }
  if (!pathname.endsWith('/')) {
    pathname = `${pathname}/`;
  }
  return `${parsed.origin}${pathname}${parsed.search}`;
}

export function resolveWebDavFileUrl(baseUrl: string, filename: string): string {
  const normalized = normalizeWebDavUrl(baseUrl);
  const parsed = new URL(normalized);
  const safeName = filename.replace(/^\/+/, '');
  return `${parsed.origin}${parsed.pathname}${safeName}${parsed.search}`;
}

function webDavHeaders(username?: string, password?: string): Record<string, string> {
  if (!username && !password) return {};
  const token = Buffer.from(`${username || ''}:${password || ''}`, 'utf8').toString('base64');
  return { Authorization: `Basic ${token}` };
}

async function readStoredConfig(): Promise<StoredCloudBackupConfig> {
  try {
    const creds = await Keychain.getGenericPassword({ service: CLOUD_SERVICE });
    if (creds && typeof creds !== 'boolean' && creds.password) {
      const parsed = JSON.parse(creds.password) as Partial<StoredCloudBackupConfig>;
      return { ...defaultStored(), ...parsed };
    }
  } catch {}
  return defaultStored();
}

async function writeStoredConfig(cfg: StoredCloudBackupConfig): Promise<void> {
  await Keychain.setGenericPassword('cloud-backup', JSON.stringify(cfg), {
    service: CLOUD_SERVICE,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function loadMobileCloudBackupStatus(): Promise<MobileCloudBackupStatus> {
  return toPublicStatus(await readStoredConfig());
}

/**
 * Enable opt-in seed-encrypted cloud backup backed by the OS Files provider
 * (iCloud Drive, Google Drive, Nextcloud, Proton Drive, or local Files).
 * Prompts once for the destination file, writes the first CHICORYSEED1 archive
 * (encrypted with a key derived from the wallet's recovery phrase), and saves
 * the persisted file handle in device Keychain. No extra backup password needed.
 */
export async function enableFilesCloudBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
  autoSync = true,
): Promise<MobileCloudBackupStatus | null> {
  const mod = nativeBackupFileModule();
  if (!mod || typeof mod.pickCloudDestination !== 'function') {
    throw new Error('Automatic OS cloud file sync is unavailable on this build.');
  }
  const archive = sealSeedBackup(payload, mnemonic);
  const filename = cloudFilenameForWallet(mnemonic, payload.wallet.network);
  const picked = await mod.pickCloudDestination(filename, archive.toString('base64'));
  if (!picked) return null;
  const next: StoredCloudBackupConfig = {
    ...(await readStoredConfig()),
    enabled: true,
    provider: 'files',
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

/**
 * Enable opt-in seed-encrypted cloud backup to a Nextcloud or HTTPS WebDAV
 * folder URL and immediately upload the wallet's CHICORYSEED1 archive.
 * No extra backup password is stored or required.
 */
export async function enableWebDavCloudBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
  input: {
    url: string;
    username?: string;
    password?: string;
    autoSync?: boolean;
  },
): Promise<MobileCloudBackupStatus> {
  const prev = await readStoredConfig();
  const baseUrl = normalizeWebDavUrl(input.url);
  const username =
    input.username !== undefined ? input.username.trim() : prev.webdavUsername || '';
  const password =
    input.password !== undefined && input.password.length > 0
      ? input.password
      : prev.webdavPassword || '';
  const archive = sealSeedBackup(payload, mnemonic);
  const filename = cloudFilenameForWallet(mnemonic, payload.wallet.network);
  await uploadWebDav(resolveWebDavFileUrl(baseUrl, filename), archive, username, password);
  const next: StoredCloudBackupConfig = {
    ...prev,
    enabled: true,
    provider: 'webdav',
    webdavUrl: baseUrl,
    webdavUsername: username,
    webdavPassword: password,
    autoSync: input.autoSync !== false,
    lastSyncAt: new Date().toISOString(),
    lastSyncedHash: hashSeedBackupPayload(payload),
    lastError: null,
  };
  await writeStoredConfig(next);
  return toPublicStatus(next);
}

async function uploadWebDav(
  url: string,
  archive: Buffer,
  username?: string,
  password?: string,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...webDavHeaders(username, password),
      },
      body: new Uint8Array(archive),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Cloud server rejected the backup (HTTP ${res.status}).`);
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Cloud backup upload timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function syncMobileCloudBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
): Promise<MobileCloudBackupStatus> {
  const cfg = await readStoredConfig();
  if (!cfg.enabled) {
    throw new Error('Enable automatic backup in Settings first.');
  }
  try {
    const archive = sealSeedBackup(payload, mnemonic);
    if (cfg.provider === 'webdav') {
      if (!cfg.webdavUrl) throw new Error('WebDAV backup URL is missing.');
      const filename = cloudFilenameForWallet(mnemonic, payload.wallet.network);
      await uploadWebDav(
        resolveWebDavFileUrl(cfg.webdavUrl, filename),
        archive,
        cfg.webdavUsername,
        cfg.webdavPassword,
      );
    } else {
      const mod = nativeBackupFileModule();
      if (!mod || typeof mod.writePersisted !== 'function' || !cfg.fileHandle) {
        throw new Error('Re-select your backup file in Settings.');
      }
      await mod.writePersisted(cfg.fileHandle, archive.toString('base64'));
    }
    const next: StoredCloudBackupConfig = {
      ...cfg,
      lastSyncAt: new Date().toISOString(),
      lastSyncedHash: hashSeedBackupPayload(payload),
      lastError: null,
    };
    await writeStoredConfig(next);
    return toPublicStatus(next);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backup sync failed.';
    await writeStoredConfig({ ...cfg, lastError: message }).catch(() => {});
    throw new Error(message);
  }
}

/**
 * Syncs only when automatic backup is enabled and the structural wallet backup
 * payload (primaries, Quorum Guardians, Electrum, or static channel backup)
 * actually differs from the last written hash. Avoids redundant file writes on
 * individual Lightning sends/receives whose channel state is protected live by
 * the primary node or Quorum Guardians.
 */
export async function syncMobileCloudBackupIfChanged(
  payload: SeedBackupPayload,
  mnemonic: string,
): Promise<MobileCloudBackupStatus | null> {
  const cfg = await readStoredConfig();
  if (!cfg.enabled || !cfg.autoSync) return null;
  const nextHash = hashSeedBackupPayload(payload);
  if (cfg.lastSyncedHash && cfg.lastSyncedHash === nextHash) return null;
  return syncMobileCloudBackup(payload, mnemonic);
}

export async function disableMobileCloudBackup(): Promise<MobileCloudBackupStatus> {
  const cleared = defaultStored();
  await Keychain.resetGenericPassword({ service: CLOUD_SERVICE }).catch(() => {});
  await Keychain.resetGenericPassword({ service: LEGACY_CLOUD_SERVICE }).catch(() => {});
  return toPublicStatus(cleared);
}

export async function setMobileCloudAutoSync(
  autoSync: boolean,
): Promise<MobileCloudBackupStatus> {
  const cfg = await readStoredConfig();
  const next: StoredCloudBackupConfig = { ...cfg, autoSync };
  await writeStoredConfig(next);
  return toPublicStatus(next);
}

export async function downloadAndOpenWebDavSeedBackup(input: {
  url: string;
  username?: string;
  password?: string;
  mnemonic: string;
  network: 'mainnet' | 'testnet' | 'regtest';
}): Promise<SeedBackupPayload> {
  const filename = cloudFilenameForWallet(input.mnemonic, input.network);
  const url = resolveWebDavFileUrl(input.url, filename);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: webDavHeaders(input.username?.trim(), input.password),
      signal: controller.signal,
    });
    if (res.status === 404) {
      throw new Error(
        `No cloud backup for this ${input.network} recovery phrase (${filename}) was found at that URL.`,
      );
    }
    if (!res.ok) {
      throw new Error(`Could not download backup from cloud server (HTTP ${res.status}).`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_ARCHIVE_BYTES) {
      throw new Error('The cloud backup file exceeds the mobile size limit.');
    }
    return openSeedBackup(bytes, input.mnemonic);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Cloud backup download timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
