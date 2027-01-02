import * as Keychain from 'react-native-keychain';
import type { PairedAssets } from '@beignet/wallet-core';
import {
  beginSwap,
  readSwap,
  clearSwap,
  locateSwap,
} from '../src/services/pendingSwap';

const scope = 'regtest-wallet';
const quoteId = 'a'.repeat(64);
const marker = { quoteId, expiresAt: 1000, from: 'bitcoin' };
const second = { ...marker, quoteId: 'b'.repeat(64) };
beforeEach(() => {
  const storage = new Map<string, string>();
  (Keychain.setGenericPassword as jest.Mock).mockImplementation(
    async (_, value, o) => {
      storage.set(o.service, value);
      return true;
    },
  );
  (Keychain.resetGenericPassword as jest.Mock).mockImplementation(async o =>
    storage.delete(o.service),
  );
  (Keychain.getGenericPassword as jest.Mock).mockImplementation(async o =>
    storage.has(o.service) ? { password: storage.get(o.service) } : false,
  );
});
test('only one review may start across rapid close and reopen', async () => {
  const writes = await Promise.all([
    beginSwap(scope, marker),
    beginSwap(scope, second),
    readSwap(scope),
  ]);
  expect(writes).toEqual([true, false, marker]);
  expect(await readSwap('different')).toBeUndefined();
  await clearSwap(scope, marker.quoteId);
  expect(await beginSwap(scope, second)).toBe(true);
  await clearSwap(scope, marker.quoteId);
  expect(await readSwap(scope)).toEqual(second);
});
function api(now: number, older: unknown[] = []) {
  return {
    swapStatus: jest.fn(async () => {
      throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    }),
    history: jest.fn(async ({ before }) => ({
      now: before ? 99999 : now,
      rows: before ? older : [],
      next: before ? null : '22',
    })),
  } as unknown as PairedAssets;
}
test('an interrupted commit can arrive late, the first page clock controls dismissal', async () => {
  expect(await locateSwap(api(31000), marker)).toBe('pending');
  const host = api(31001);
  expect(await locateSwap(host, marker)).toBe('missing');
  expect(host.history).toHaveBeenLastCalledWith(
    { unit: 'bitcoin', limit: '100', before: '22' },
    undefined,
  );
});
test.each(['pending', 'failed', 'done'])(
  'a late swap is found by quote on the next page (%s)',
  async status => {
    expect(
      await locateSwap(
        api(90000, [{ kind: 'swap', id: quoteId, status }]),
        marker,
      ),
    ).toBe(status);
  },
);
test('ambiguous reads do not allow dismissal', async () => {
  const host = api(90000);
  (host.history as jest.Mock).mockResolvedValue({
    now: 90000,
    rows: [],
    next: '1',
  });
  await expect(locateSwap(host, marker)).rejects.toThrow();
});
