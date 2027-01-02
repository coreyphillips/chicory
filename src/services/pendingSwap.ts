import * as Keychain from 'react-native-keychain';
import type { AssetSwapQuote, PairedAssets } from '@beignet/wallet-core';

export type PendingSwap = Pick<
  AssetSwapQuote,
  'quoteId' | 'expiresAt' | 'from'
>;
const serviceFor = (scope: string) =>
  'com.chicory.swap.' + encodeURIComponent(scope);
// Keychain writes can outlive the sheet. Serialize reads and compare-and-clear
// for each enrollment so a late reply cannot dismiss a later review.
const pending = new Map<string, Promise<unknown>>();
function run<T>(scope: string, task: () => Promise<T>) {
  const before = pending.get(scope) ?? Promise.resolve();
  const current = before.catch(() => {}).then(task);
  pending.set(scope, current);
  return current.finally(() => {
    if (pending.get(scope) === current) pending.delete(scope);
  });
}
async function read(scope: string): Promise<PendingSwap | undefined> {
  const saved = await Keychain.getGenericPassword({
    service: serviceFor(scope),
  });
  if (!saved) return;
  const marker = JSON.parse(saved.password);
  if (
    typeof marker?.quoteId !== 'string' ||
    typeof marker.from !== 'string' ||
    !Number.isSafeInteger(marker.expiresAt)
  )
    throw new Error('Cannot read the pending swap.');
  return marker;
}
export const readSwap = (scope: string) => run(scope, () => read(scope));
export const clearSwap = (scope: string, quoteId?: string) =>
  run(scope, async () => {
    if (quoteId && (await read(scope))?.quoteId !== quoteId) return;
    await Keychain.resetGenericPassword({ service: serviceFor(scope) });
  });
export const beginSwap = (
  scope: string,
  { quoteId, from, expiresAt }: PendingSwap,
) =>
  run(scope, async () => {
    if (await read(scope)) return false;
    if (
      !(await Keychain.setGenericPassword(
        'swap',
        JSON.stringify({ quoteId, from, expiresAt }),
        {
          service: serviceFor(scope),
          accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        },
      ))
    )
      throw new Error('Unlock the phone to save this review.');
    return true;
  });
export async function locateSwap(
  api: PairedAssets,
  marker: PendingSwap,
  signal?: AbortSignal,
) {
  const { quoteId, from, expiresAt } = marker;
  try {
    return (await api.swapStatus({ id: quoteId }, signal)).status;
  } catch (error) {
    if ((error as { code?: string }).code !== 'NOT_FOUND') throw error;
  }
  let before: string | undefined;
  let now: number | undefined;
  do {
    const page = await api.history(
      { unit: from, limit: '100', ...(before && { before }) },
      signal,
    );
    now ??= page.now;
    const entry = page.rows.find(
      r => r.kind === 'swap' && (r.quoteId ?? r.id) === quoteId,
    );
    if (entry) return entry.status ?? 'pending';
    if (before && page.next && Number(page.next) >= Number(before))
      throw new Error('Invalid activity cursor.');
    before = page.next ?? undefined;
  } while (before);
  // A not-yet-seen request can still reach the wallet during this period.
  return expiresAt > 0 && now > expiresAt + 30000 ? 'missing' : 'pending';
}
