import { Buffer } from 'buffer';
import * as Keychain from 'react-native-keychain';
import {
  MAX_ARCHIVE_BYTES,
  MIN_PASSPHRASE,
  openMobileBackup,
  sealMobileBackup,
} from '../embedded/fullBackup';
import type { MobileBackupPayload } from '../embedded/fullBackup';
import { nativeBackupFileModule } from './fullBackup';

const CLOUD_SERVICE = 'com.chicory.cloud-backup.v1';
const DEFAULT_FILENAME = 'chicory-cloud-backup.chicory';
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
  passphrase: string;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface MobileCloudBackupStatus {
  enabled: boolean;
  provider: MobileCloudProvider;
  fileLabel: string;
  webdavUrl: string;
  webdavUsername: string;
  hasWebdavPassword: boolean;
  hasPassphrase: boolean;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

function defaultStored(): StoredCloudBackupConfig {
  return {
    enabled: false,
    provider: 'files',
    passphrase: '',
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
    hasPassphrase: Boolean(cfg.passphrase),
    autoSync: cfg.autoSync !== false,
    lastSyncAt: cfg.lastSyncAt || null,
    lastError: cfg.lastError || null,
  };
}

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
  const pathname =
    parsed.pathname.endsWith('/') ||
    !parsed.pathname.toLowerCase().endsWith('.chicory')
      ? `${parsed.pathname.replace(/\/+$/, '')}/${DEFAULT_FILENAME}`
      : parsed.pathname;
  return `${parsed.origin}${pathname}${parsed.search}`;
}

function checkPassphrase(passphrase: string) {
  if ([...passphrase.normalize('NFKC')].length < MIN_PASSPHRASE) {
    throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  }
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
 * Enable opt-in encrypted cloud backup backed by the OS Files provider
 * (iCloud Drive, Google Drive, Nextcloud, Proton Drive, or local Files).
 * Prompts once for the destination file, writes the first encrypted backup,
 * and saves the persisted file handle + passphrase in device Keychain.
 */
export async function enableFilesCloudBackup(
  payload: MobileBackupPayload,
  passphrase: string,
  autoSync = true,
): Promise<MobileCloudBackupStatus | null> {
  checkPassphrase(passphrase);
  const mod = nativeBackupFileModule();
  if (!mod || typeof mod.pickCloudDestination !== 'function') {
    throw new Error('Automatic OS cloud file sync is unavailable on this build.');
  }
  const archive = await sealMobileBackup(payload, passphrase);
  const picked = await mod.pickCloudDestination(DEFAULT_FILENAME, archive.toString('base64'));
  if (!picked) return null;
  const next: StoredCloudBackupConfig = {
    ...(await readStoredConfig()),
    enabled: true,
    provider: 'files',
    fileHandle: picked.handle,
    fileLabel: picked.label,
    passphrase,
    autoSync,
    lastSyncAt: new Date().toISOString(),
    lastError: null,
  };
  await writeStoredConfig(next);
  return toPublicStatus(next);
}

/**
 * Enable opt-in encrypted cloud backup to a Nextcloud or HTTPS WebDAV URL
 * and immediately upload the first sealed CHICORYFULL1 archive.
 */
export async function enableWebDavCloudBackup(
  payload: MobileBackupPayload,
  input: {
    url: string;
    username?: string;
    password?: string;
    passphrase?: string;
    autoSync?: boolean;
  },
): Promise<MobileCloudBackupStatus> {
  const prev = await readStoredConfig();
  const url = normalizeWebDavUrl(input.url);
  const passphrase = input.passphrase !== undefined && input.passphrase.length > 0
    ? input.passphrase
    : prev.passphrase;
  checkPassphrase(passphrase);
  const username = input.username !== undefined ? input.username.trim() : (prev.webdavUsername || '');
  const password = input.password !== undefined && input.password.length > 0
    ? input.password
    : (prev.webdavPassword || '');
  const archive = await sealMobileBackup(payload, passphrase);
  await uploadWebDav(url, archive, username, password);
  const next: StoredCloudBackupConfig = {
    ...prev,
    enabled: true,
    provider: 'webdav',
    webdavUrl: url,
    webdavUsername: username,
    webdavPassword: password,
    passphrase,
    autoSync: input.autoSync !== false,
    lastSyncAt: new Date().toISOString(),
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
  payload: MobileBackupPayload,
): Promise<MobileCloudBackupStatus> {
  const cfg = await readStoredConfig();
  if (!cfg.enabled || !cfg.passphrase) {
    throw new Error('Enable cloud backup in Settings first.');
  }
  try {
    const archive = await sealMobileBackup(payload, cfg.passphrase);
    if (cfg.provider === 'webdav') {
      if (!cfg.webdavUrl) throw new Error('Cloud backup URL is missing.');
      await uploadWebDav(cfg.webdavUrl, archive, cfg.webdavUsername, cfg.webdavPassword);
    } else {
      const mod = nativeBackupFileModule();
      if (!mod || typeof mod.writePersisted !== 'function' || !cfg.fileHandle) {
        throw new Error('Re-select your cloud backup file in Settings.');
      }
      await mod.writePersisted(cfg.fileHandle, archive.toString('base64'));
    }
    const next: StoredCloudBackupConfig = {
      ...cfg,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
    };
    await writeStoredConfig(next);
    return toPublicStatus(next);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloud backup sync failed.';
    await writeStoredConfig({ ...cfg, lastError: message }).catch(() => {});
    throw new Error(message);
  }
}

export async function disableMobileCloudBackup(): Promise<MobileCloudBackupStatus> {
  const cleared = defaultStored();
  await Keychain.resetGenericPassword({ service: CLOUD_SERVICE }).catch(() => {});
  return toPublicStatus(cleared);
}

export async function downloadAndOpenWebDavBackup(input: {
  url: string;
  username?: string;
  password?: string;
  passphrase: string;
}): Promise<MobileBackupPayload> {
  const url = normalizeWebDavUrl(input.url);
  checkPassphrase(input.passphrase);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: webDavHeaders(input.username?.trim(), input.password),
      signal: controller.signal,
    });
    if (res.status === 404) {
      throw new Error('No encrypted Chicory backup file was found at that URL.');
    }
    if (!res.ok) {
      throw new Error(`Could not download backup from cloud server (HTTP ${res.status}).`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_ARCHIVE_BYTES) {
      throw new Error('The cloud backup file exceeds the mobile size limit.');
    }
    return await openMobileBackup(bytes, input.passphrase);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Cloud backup download timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
