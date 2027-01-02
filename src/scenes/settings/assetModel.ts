import { parseUnits } from '@beignet/wallet-core';
import type {
  AssetUnit,
  AssetRow,
  AssetSwapQuote,
  PairedAssets,
} from '@beignet/wallet-core';
import { unitLabel, unitsText } from '../../amount';
import { number } from '../../theme';

export const bitcoin = 'bitcoin';
export const shortId = (id: string) => id.slice(0, 6) + '…' + id.slice(-6);
export const label = (unit?: AssetUnit) => (unit ? unitLabel(unit) : 'sats');
export function name(unit: AssetUnit) {
  const title = unit.name?.trim();
  return title && !/^(?:sats?|bitcoin|btc|₿)$/i.test(title.normalize('NFKC'))
    ? title
    : label(unit);
}
export const sats = (amount: number) => number(amount) + ' sats';
export function value(amount: number | string | null, unit?: AssetUnit) {
  if (amount === null) return 'Unavailable';
  if (!unit) return sats(Number(amount));
  const formatted = unitsText({ unit, units: String(amount) });
  return formatted === null ? 'Unavailable' : formatted + ' ' + label(unit);
}
export function amountForSwap(input: string, unit?: AssetUnit) {
  if (!/^\d*\.?\d+$/.test(input) || input.length > 40) return;
  try {
    const raw = parseUnits(input, unit?.decimals ?? 0);
    if (raw === '0') return;
    if (unit) return raw;
    if (Number.isSafeInteger(Number(raw))) return Number(raw);
  } catch {
    return;
  }
}

// Price in display units from the actual amounts, including any rounding
// applied by the host. Keep the quote itself in whole units.
export function swapRate(
  q: Pick<AssetSwapQuote, 'gives' | 'gets' | 'from' | 'to'>,
  from?: AssetUnit,
  to?: AssetUnit,
) {
  const [base, counter, top, bottom] = from
    ? ([from, to, q.gets, q.gives] as const)
    : ([to, from, q.gives, q.gets] as const);
  if (!base || base.decimals === null || counter?.decimals === null) return;
  const n = BigInt(top) * 10n ** BigInt(base.decimals);
  const d = BigInt(bottom) * 10n ** BigInt(counter?.decimals ?? 0);
  if (n <= 0n || d <= 0n) return;
  const places = 6 + Math.max(0, String(d).length - String(n).length);
  const scaled = n * 10n ** BigInt(places);
  const digits = String((scaled + d / 2n) / d).padStart(places + 1, '0');
  const fraction = digits.slice(-places).replace(/0+$/, '');
  const whole = digits.slice(0, -places).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return [
    '1',
    label(base),
    scaled % d === 0n ? '=' : '≈',
    whole + (fraction ? '.' + fraction : ''),
    label(counter),
  ].join(' ');
}
export function progressOf(
  p: NonNullable<AssetRow['progress']>,
  blocks: number,
) {
  const cancel = p.step === 'asking' || p.step === 'opening';
  const depth = p.needed || 3;
  const count = Math.min(depth, p.confirmations ?? 0);
  return {
    cancel,
    done: Math.max(
      0,
      Math.min(blocks, cancel ? count : blocks - depth + count),
    ),
  };
}
export async function setupId(
  api: PairedAssets,
  unit: string,
  signal?: AbortSignal,
) {
  let before: string | undefined;
  do {
    const page = await api.history(
      { unit, limit: '100', ...(before && { before }) },
      signal,
    );
    const row = page.rows.find(
      item => item.kind === 'hold' && item.assetId === unit,
    );
    if (row)
      return row.phase === 'opening' || row.phase === 'asking'
        ? row.id
        : undefined;
    if (!page.next || (before && Number(page.next) >= Number(before))) return;
    before = page.next;
  } while (!signal?.aborted);
}
