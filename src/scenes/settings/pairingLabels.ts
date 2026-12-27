import { copy } from '../../design/copy';
import type { ControllerProfile } from '../../services/controllerSelection';

/** What is added, in turn, to names that would read the same. */
const TELLING: ((p: ControllerProfile) => string)[] = [
  p => p.network,
  p => p.walletId.slice(0, 8),
  // One wallet, restored from its backup on two Umbrels.
  p => p.host.slice(0, 8),
  p => p.walletId,
  p => p.host,
];

/** A name as it is read: each letter in one form, and nothing unseen in it. */
const read = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * What each paired wallet is called, for all of them. No two read the same, to
 * the eye or to a screen reader: those that would say their network too, then
 * the start of their wallet's ID.
 */
export function pairingNames(pairings: readonly ControllerProfile[]) {
  let names = pairings.map(p =>
    read(p.name) ? p.name.replace(/\s+/g, ' ').trim() : 'Umbrel wallet',
  );
  for (const telling of TELLING) {
    const heard = names.map(read);
    names = names.map((name, index) =>
      heard.indexOf(heard[index]) === heard.lastIndexOf(heard[index])
        ? name
        : `${name} · ${telling(pairings[index])}`,
    );
  }
  return names;
}

/**
 * What the row that opens each of them says: a lone one is the paired Umbrel
 * wallet, and several go by their names.
 */
export const pairingLabels = (names: readonly string[]) =>
  names.length === 1
    ? [copy.settings.resumeUmbrel]
    : names.map(copy.settings.openUmbrel);
