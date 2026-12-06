import { Buffer } from 'buffer';
import type { WalletSnapshot } from '@beignet/wallet-core';
import type { ControllerProfile } from './controllerSelection';
import { controllerScope } from './controllerWallet';
import {
  clearCachedSnapshot,
  loadCachedSnapshot,
  saveCachedSnapshot,
} from './snapshotCache';

// Different enrollment keys on the same host must never share a cached view.
// Old pairing records without a unique notes file use the opening skeleton.
const keyFor = (profile: ControllerProfile) =>
  profile.notes &&
  'umbrel:' + controllerScope(profile) + ':' + profile.notes.file;
const pending = new Map<string, Promise<void>>();

function write(key: string, work: () => Promise<void>) {
  const previous = pending.get(key);
  const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(work);
  pending.set(key, next);
  return next.finally(() => {
    if (pending.get(key) === next) pending.delete(key);
  });
}

export async function loadControllerSnapshot(profile: ControllerProfile) {
  const key = keyFor(profile);
  if (!key) return null;
  await pending.get(key);
  const cached = await loadCachedSnapshot(key);
  return cached?.wallet.id === profile.walletId &&
    cached.wallet.network === profile.network &&
    Number.isFinite(cached.balance?.totalSats) &&
    Number.isFinite(cached.balance?.availableSats)
    ? cached
    : null;
}

export function saveControllerSnapshot(
  profile: ControllerProfile,
  snapshot: WalletSnapshot,
) {
  const key = keyFor(profile);
  if (
    !key ||
    snapshot.demo ||
    snapshot.wallet.id !== profile.walletId ||
    snapshot.wallet.network !== profile.network
  )
    return;
  // Keep the overview and up to the newest 50 activity rows. A disconnected
  // phone has no use for saved requests, private notes or primary addresses.
  const preview: WalletSnapshot = {
    wallet: {
      id: snapshot.wallet.id,
      network: snapshot.wallet.network,
      name: snapshot.wallet.name,
      status: snapshot.wallet.status,
    },
    balance: snapshot.balance,
    activity: snapshot.activity.slice(0, 50).map(row => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      description: row.description,
      amountSats: row.amountSats,
      feeSats: row.feeSats,
      feeKnown: row.feeKnown,
      feeEstimated: row.feeEstimated,
      status: row.status,
      timestamp: row.timestamp,
      reference: '',
    })),
    primary: { uri: '', connected: false, setup: '' },
    notes: [],
    demo: false,
    updatedAt: snapshot.updatedAt,
  };
  // Descriptions or unusually large rows must not exceed the secure store's budget.
  while (Buffer.byteLength(JSON.stringify(preview)) > 64 * 1024) {
    if (!preview.activity.length) return;
    preview.activity = preview.activity.slice(
      0,
      Math.floor(preview.activity.length / 2),
    );
  }
  return write(key, () => saveCachedSnapshot(key, preview));
}

export async function clearControllerSnapshot(profile: ControllerProfile) {
  const key = keyFor(profile);
  if (key) await write(key, () => clearCachedSnapshot(key));
}
