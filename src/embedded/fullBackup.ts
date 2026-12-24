import { Buffer } from 'buffer';
import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { scryptAsync } from '@noble/hashes/scrypt';
import { sha256 } from '@noble/hashes/sha2';
import { secureRandomBytes } from './random';

/**
 * Seed-derived per-wallet encrypted cloud backup (CHICORYSEED1).
 * Matches Chicory Desktop and Umbrel byte-for-byte:
 *
 *   magic "CHICORYSEED1" (12) | format u8 (1) | flags u8 (0)
 *   | salt (16) | nonce (12) | AES-256-GCM(key, nonce, AAD = header) | tag (16)
 *
 * The key is derived from the normalized BIP-39 recovery phrase via HKDF-SHA256
 * so users never have to create or remember a second password. The mnemonic
 * itself is NEVER written inside a CHICORYSEED1 archive.
 */
export const SEED_MAGIC = Buffer.from('CHICORYSEED1', 'utf8');
export const SEED_FORMAT = 1;
export const SEED_FLAGS = 0;
export const SEED_KIND = 'chicory-seed-backup';
export const SEED_HEADER_BYTES = SEED_MAGIC.length + 2 + 16 + 12;
const HKDF_SALT_PREFIX = Buffer.from('chicory-seed-backup-v1', 'utf8');
const HKDF_ENC_INFO = Buffer.from('chicory-seed-backup-aes256gcm-v1', 'utf8');
const HKDF_TAG_INFO = Buffer.from('chicory-cloud-tag-v1', 'utf8');

/**
 * Portable passphrase-encrypted backup archive (CHICORYFULL1) for Chicory Mobile.
 * Uses the same authenticated binary envelope as Chicory Desktop and Umbrel:
 *
 *   magic "CHICORYFULL1" | format u8 | kdf u8 (1 = scrypt) | logN u8 | r u8 | p u8
 *   | salt 16 | wrapNonce 12 | wrappedKey 32 | wrapTag 16 | dataNonce 12
 *   | AES-256-GCM(exportKey, dataNonce, AAD = header) over JSON payload | tag 16
 *
 * Uses scryptAsync so Hermes never blocks the UI thread or embedded engine.
 * Interoperates with Chicory Desktop and Umbrel archives in both directions.
 */
export const MAGIC = Buffer.from('CHICORYFULL1', 'utf8');
export const FORMAT = 1;
export const KDF_SCRYPT = 1;
export const KIND = 'chicory-full-backup';
export const DEFAULT_KDF = Object.freeze({ logN: 16, r: 8, p: 1 });
export const KDF_LIMITS = Object.freeze({
  minLogN: 14,
  maxLogN: 20,
  maxR: 16,
  maxP: 4,
  maxWork: 2 ** 21,
});
export const MIN_PASSPHRASE = 12;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const HEADER_BYTES = MAGIC.length + 5 + 16 + 12 + 32 + 16 + 12;
export const TAG_BYTES = 16;

export interface MobileGuardianConfigEntry {
  guardianId: string;
  url: string;
  auth?: Record<string, unknown>;
}

export interface MobileBackupWallet {
  id: string;
  record: {
    id: string;
    name: string;
    network: 'mainnet' | 'testnet' | 'regtest';
    lfbw?: {
      primaryUri?: string;
      primaries?: Array<{ uri: string; fallbackUri?: string; trusted?: boolean }>;
    };
    recovery?: {
      mode: 'off' | 'peer-storage' | 'async-remote' | 'quorum';
      guardians: string[];
      autoApply?: boolean;
    };
    electrum?: { host: string; port: number; tls: boolean };
  };
  mnemonic: string;
  scb?: string;
  recoveryGuardianEntries?: MobileGuardianConfigEntry[];
}

export interface MobileBackupPayload {
  kind: typeof KIND;
  format: typeof FORMAT;
  databaseEncoding: 'mobile-bundle' | 'sqlite' | 'sqlcipher';
  createdAt: string;
  wallets: MobileBackupWallet[];
}

export interface SeedBackupWallet {
  id: string;
  name: string;
  network: 'mainnet' | 'testnet' | 'regtest';
  lfbw?: {
    primaryUri?: string;
    primaries?: Array<{ uri: string; fallbackUri?: string; trusted?: boolean }>;
  };
  recovery?: {
    mode: 'off' | 'peer-storage' | 'async-remote' | 'quorum';
    guardians: string[];
    autoApply?: boolean;
  };
  electrum?: { host: string; port: number; tls: boolean };
  scb?: string;
  recoveryGuardianEntries?: MobileGuardianConfigEntry[];
}

export interface SeedBackupPayload {
  kind: typeof SEED_KIND;
  format: typeof SEED_FORMAT;
  createdAt: string;
  wallet: SeedBackupWallet;
}

function failure(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

export function normalizeSeedMnemonic(mnemonic: string): string {
  const cleaned = String(mnemonic || '')
    .normalize('NFKD')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (cleaned.split(' ').filter(Boolean).length < 12) {
    throw failure(
      'INVALID_MNEMONIC',
      'Enter a valid 12-word or 24-word recovery phrase.',
    );
  }
  return cleaned;
}

function deriveSeedEncryptionKey(mnemonic: string, salt: Uint8Array): Uint8Array {
  const ikm = Uint8Array.from(Buffer.from(normalizeSeedMnemonic(mnemonic), 'utf8'));
  const combinedSalt = Uint8Array.from(Buffer.concat([HKDF_SALT_PREFIX, Buffer.from(salt)]));
  try {
    return hkdf(sha256, ikm, combinedSalt, HKDF_ENC_INFO, 32);
  } finally {
    ikm.fill(0);
  }
}

export function cloudWalletTag(mnemonic: string, network: string): string {
  const ikm = Uint8Array.from(Buffer.from(normalizeSeedMnemonic(mnemonic), 'utf8'));
  let tagKey: Uint8Array | undefined;
  try {
    tagKey = hkdf(sha256, ikm, HKDF_SALT_PREFIX, HKDF_TAG_INFO, 32);
    const msg = Uint8Array.from(
      Buffer.from(String(network || 'mainnet').toLowerCase(), 'utf8'),
    );
    return Buffer.from(hmac(sha256, tagKey, msg)).toString('hex').slice(0, 16);
  } finally {
    ikm.fill(0);
    tagKey?.fill(0);
  }
}

export function cloudFilenameForWallet(mnemonic: string, network: string): string {
  return `chicory-backup-${cloudWalletTag(mnemonic, network)}.chicory`;
}

export function isSeedBackupArchive(archive: Buffer): boolean {
  return (
    Buffer.isBuffer(archive) &&
    archive.length >= SEED_HEADER_BYTES + TAG_BYTES &&
    Buffer.from(archive.subarray(0, SEED_MAGIC.length)).equals(SEED_MAGIC)
  );
}

export function isPassphraseBackupArchive(archive: Buffer): boolean {
  return (
    Buffer.isBuffer(archive) &&
    archive.length >= HEADER_BYTES + TAG_BYTES &&
    Buffer.from(archive.subarray(0, MAGIC.length)).equals(MAGIC)
  );
}

export function sealSeedBackup(
  payload: SeedBackupPayload,
  mnemonic: string,
): Buffer {
  if (
    !payload ||
    payload.kind !== SEED_KIND ||
    payload.format !== SEED_FORMAT ||
    !payload.wallet
  ) {
    throw failure('BAD_ARCHIVE', 'Invalid seed backup payload.');
  }
  const salt = secureRandomBytes(16);
  const nonce = secureRandomBytes(12);
  const key = deriveSeedEncryptionKey(mnemonic, salt);
  const header = Buffer.concat([
    SEED_MAGIC,
    Buffer.from([SEED_FORMAT, SEED_FLAGS]),
    Buffer.from(salt),
    Buffer.from(nonce),
  ]);
  // Never store the mnemonic inside a seed-derived cloud archive.
  const sanitizedWallet = { ...payload.wallet } as Record<string, unknown>;
  delete sanitizedWallet.mnemonic;
  const plaintext = Buffer.from(
    JSON.stringify({ ...payload, wallet: sanitizedWallet }),
    'utf8',
  );
  try {
    const sealedBody = Buffer.from(gcm(key, nonce, header).encrypt(plaintext));
    const archive = Buffer.concat([header, sealedBody]);
    if (archive.length > MAX_ARCHIVE_BYTES) {
      throw failure(
        'BACKUP_TOO_LARGE',
        'This wallet backup exceeds the cloud size limit.',
      );
    }
    return archive;
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

export function openSeedBackup(
  archive: Buffer,
  mnemonic: string,
): SeedBackupPayload {
  if (
    !Buffer.isBuffer(archive) ||
    archive.length < SEED_HEADER_BYTES + TAG_BYTES ||
    archive.length > MAX_ARCHIVE_BYTES
  ) {
    throw failure(
      'BAD_ARCHIVE',
      'This is not a valid Chicory cloud backup, or it is damaged.',
    );
  }
  if (!Buffer.from(archive.subarray(0, SEED_MAGIC.length)).equals(SEED_MAGIC)) {
    throw failure(
      'BAD_ARCHIVE',
      'This file is not a seed-encrypted Chicory cloud backup.',
    );
  }
  const version = archive[SEED_MAGIC.length];
  if (version !== SEED_FORMAT) {
    throw failure(
      'BAD_ARCHIVE',
      'This cloud backup was written by an unsupported version of Chicory.',
    );
  }
  const salt = archive.subarray(SEED_MAGIC.length + 2, SEED_MAGIC.length + 18);
  const nonce = archive.subarray(SEED_MAGIC.length + 18, SEED_HEADER_BYTES);
  const header = archive.subarray(0, SEED_HEADER_BYTES);
  const key = deriveSeedEncryptionKey(mnemonic, salt);
  let plaintext: Uint8Array;
  try {
    plaintext = gcm(key, nonce, header).decrypt(
      archive.subarray(SEED_HEADER_BYTES),
    );
  } catch {
    throw failure(
      'BAD_PASSPHRASE',
      'This recovery phrase does not unlock that cloud backup. Check the words and try again.',
    );
  } finally {
    key.fill(0);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(plaintext).toString('utf8'));
  } catch {
    throw failure('BAD_ARCHIVE', 'This cloud backup could not be parsed.');
  } finally {
    plaintext.fill(0);
  }
  const raw = parsed as Partial<SeedBackupPayload> | null;
  if (
    !raw ||
    raw.kind !== SEED_KIND ||
    raw.format !== SEED_FORMAT ||
    !raw.wallet ||
    typeof raw.wallet.network !== 'string'
  ) {
    throw failure('BAD_ARCHIVE', 'This cloud backup is missing wallet details.');
  }
  return {
    kind: SEED_KIND,
    format: SEED_FORMAT,
    createdAt:
      typeof raw.createdAt === 'string'
        ? raw.createdAt
        : new Date().toISOString(),
    wallet: raw.wallet,
  };
}

function passphraseBytes(passphrase: string): Uint8Array {
  if (
    typeof passphrase !== 'string' ||
    [...passphrase.normalize('NFKC')].length < MIN_PASSPHRASE
  ) {
    throw failure(
      'PASSPHRASE_TOO_SHORT',
      `Use a passphrase of at least ${MIN_PASSPHRASE} characters for a full backup.`,
    );
  }
  return Uint8Array.from(Buffer.from(passphrase.normalize('NFKC'), 'utf8'));
}

function checkKdf(kdf: { logN: number; r: number; p: number }) {
  const N = 2 ** kdf.logN;
  if (
    !Number.isInteger(kdf.logN) ||
    !Number.isInteger(kdf.r) ||
    !Number.isInteger(kdf.p) ||
    kdf.logN < KDF_LIMITS.minLogN ||
    kdf.logN > KDF_LIMITS.maxLogN ||
    kdf.r < 1 ||
    kdf.r > KDF_LIMITS.maxR ||
    kdf.p < 1 ||
    kdf.p > KDF_LIMITS.maxP ||
    N * kdf.r * kdf.p > KDF_LIMITS.maxWork
  ) {
    throw failure(
      'BAD_ARCHIVE',
      'This backup asks for passphrase work outside the supported bounds.',
    );
  }
  return { N, r: kdf.r, p: kdf.p };
}

async function deriveWrapKey(
  passphrase: string,
  salt: Uint8Array,
  kdf: { logN: number; r: number; p: number },
): Promise<Uint8Array> {
  const { N, r, p } = checkKdf(kdf);
  const secret = passphraseBytes(passphrase);
  try {
    return await scryptAsync(secret, salt, { N, r, p, dkLen: 32, asyncTick: 16 });
  } finally {
    secret.fill(0);
  }
}

export async function sealMobileBackup(
  payload: MobileBackupPayload,
  passphrase: string,
  options: { kdf?: { logN: number; r: number; p: number } } = {},
): Promise<Buffer> {
  const kdf = options.kdf ?? DEFAULT_KDF;
  const { N, r, p } = checkKdf(kdf);
  const secret = passphraseBytes(passphrase);
  let exportKey: Uint8Array | undefined;
  let wrapKey: Uint8Array | undefined;
  try {
    exportKey = secureRandomBytes(32);
    const salt = secureRandomBytes(16);
    const wrapNonce = secureRandomBytes(12);
    const dataNonce = secureRandomBytes(12);
    const prefix = Buffer.concat([
      MAGIC,
      Buffer.from([FORMAT, KDF_SCRYPT, kdf.logN, kdf.r, kdf.p]),
      Buffer.from(salt),
    ]);
    wrapKey = await scryptAsync(secret, salt, { N, r, p, dkLen: 32, asyncTick: 16 });
    const wrappedWithTag = gcm(wrapKey, wrapNonce, prefix).encrypt(exportKey);
    const wrappedKey = Buffer.from(wrappedWithTag.subarray(0, 32));
    const wrapTag = Buffer.from(wrappedWithTag.subarray(32));
    const header = Buffer.concat([
      prefix,
      Buffer.from(wrapNonce),
      wrappedKey,
      wrapTag,
      Buffer.from(dataNonce),
    ]);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    try {
      const sealedBody = Buffer.from(
        gcm(exportKey, dataNonce, header).encrypt(plaintext),
      );
      const archive = Buffer.concat([header, sealedBody]);
      if (archive.length > MAX_ARCHIVE_BYTES) {
        throw failure('BACKUP_TOO_LARGE', 'This backup exceeds the mobile file size limit.');
      }
      return archive;
    } finally {
      plaintext.fill(0);
    }
  } finally {
    secret.fill(0);
    wrapKey?.fill(0);
    exportKey?.fill(0);
  }
}

export async function openMobileBackup(
  archive: Buffer,
  passphrase: string,
): Promise<MobileBackupPayload> {
  if (
    !Buffer.isBuffer(archive) ||
    archive.length < HEADER_BYTES + TAG_BYTES ||
    archive.length > MAX_ARCHIVE_BYTES
  ) {
    throw failure(
      'BAD_ARCHIVE',
      'This is not a Chicory backup file, or it is damaged or truncated.',
    );
  }
  if (!Buffer.from(archive.subarray(0, MAGIC.length)).equals(MAGIC)) {
    throw failure(
      'BAD_ARCHIVE',
      'This is not a Chicory backup file. Choose a .chicory backup exported by Chicory.',
    );
  }
  let at = MAGIC.length;
  const format = archive[at++];
  const kdfId = archive[at++];
  const kdf = { logN: archive[at++], r: archive[at++], p: archive[at++] };
  if (format !== FORMAT) {
    throw failure('BAD_ARCHIVE', 'This backup was written by an unsupported version of Chicory.');
  }
  if (kdfId !== KDF_SCRYPT) {
    throw failure('BAD_ARCHIVE', 'This backup uses an unsupported passphrase method.');
  }
  checkKdf(kdf);
  const take = (len: number) => {
    const slice = archive.subarray(at, at + len);
    at += len;
    return slice;
  };
  const prefixEnd = at + 16;
  const salt = take(16);
  const wrapNonce = take(12);
  const wrappedKey = take(32);
  const wrapTag = take(16);
  const dataNonce = take(12);
  const prefix = archive.subarray(0, prefixEnd);
  const header = archive.subarray(0, HEADER_BYTES);

  const wrapKey = await deriveWrapKey(passphrase, salt, kdf);
  let exportKey: Uint8Array;
  try {
    exportKey = gcm(wrapKey, wrapNonce, prefix).decrypt(
      Buffer.concat([wrappedKey, wrapTag]),
    );
  } catch {
    throw failure(
      'BAD_PASSPHRASE',
      'That passphrase does not open this backup file. Nothing was changed.',
    );
  } finally {
    wrapKey.fill(0);
  }

  let plaintext: Uint8Array;
  try {
    plaintext = gcm(exportKey, dataNonce, header).decrypt(
      archive.subarray(HEADER_BYTES),
    );
  } catch {
    throw failure(
      'BAD_ARCHIVE',
      'This backup file is damaged or was modified. Nothing was changed.',
    );
  } finally {
    exportKey.fill(0);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(plaintext).toString('utf8'));
  } catch {
    throw failure('BAD_ARCHIVE', 'This backup file could not be read.');
  } finally {
    plaintext.fill(0);
  }
  return validateBackupPayload(parsed);
}

function validateBackupPayload(raw: unknown): MobileBackupPayload {
  const payload = raw as {
    kind?: unknown;
    format?: unknown;
    databaseEncoding?: unknown;
    createdAt?: unknown;
    wallets?: Array<
      Partial<MobileBackupWallet> & { files?: Record<string, string> }
    >;
  } | null;
  if (
    !payload ||
    payload.kind !== KIND ||
    payload.format !== FORMAT ||
    !Array.isArray(payload.wallets) ||
    payload.wallets.length === 0
  ) {
    throw failure('BAD_ARCHIVE', 'This file does not contain a valid Chicory wallet backup.');
  }
  const normalizedWallets: MobileBackupWallet[] = [];
  for (const wallet of payload.wallets) {
    if (
      !wallet ||
      typeof wallet.id !== 'string' ||
      !wallet.record ||
      typeof wallet.record.network !== 'string' ||
      typeof wallet.mnemonic !== 'string' ||
      wallet.mnemonic.trim().split(/\s+/).length < 12
    ) {
      throw failure('BAD_ARCHIVE', 'This backup file is missing wallet recovery details.');
    }
    let scb = typeof wallet.scb === 'string' && wallet.scb.trim() ? wallet.scb.trim() : undefined;
    if (!scb && typeof wallet.files?.['channels.scb'] === 'string') {
      try {
        scb = Buffer.from(wallet.files['channels.scb'], 'base64').toString('utf8').trim() || undefined;
      } catch {}
    }
    let recoveryGuardianEntries = Array.isArray(wallet.recoveryGuardianEntries)
      ? wallet.recoveryGuardianEntries
      : undefined;
    if (!recoveryGuardianEntries && typeof wallet.files?.['beignet-config.json'] === 'string') {
      try {
        const cfg = JSON.parse(
          Buffer.from(wallet.files['beignet-config.json'], 'base64').toString('utf8'),
        ) as { recoveryGuardians?: MobileGuardianConfigEntry[] };
        if (Array.isArray(cfg?.recoveryGuardians)) {
          recoveryGuardianEntries = cfg.recoveryGuardians;
        }
      } catch {}
    }
    normalizedWallets.push({
      id: wallet.id,
      record: wallet.record,
      mnemonic: wallet.mnemonic,
      ...(scb ? { scb } : {}),
      ...(recoveryGuardianEntries ? { recoveryGuardianEntries } : {}),
    });
  }
  return {
    kind: KIND,
    format: FORMAT,
    databaseEncoding:
      payload.databaseEncoding === 'sqlite' || payload.databaseEncoding === 'sqlcipher'
        ? payload.databaseEncoding
        : 'mobile-bundle',
    createdAt: typeof payload.createdAt === 'string' ? payload.createdAt : new Date().toISOString(),
    wallets: normalizedWallets,
  };
}
