import { copy } from '../../design/copy';
import type { ControllerProfile } from '../../services/controllerSelection';

/** What is added, in turn, to names that would read the same. */
const TELLING: ((p: ControllerProfile) => string)[] = [
  p => p.network,
  p => p.walletId.slice(0, 8),
  // One wallet, restored from its backup on two Umbrels.
  p => p.host.slice(0, 8),
  p => p.walletId,
];

/**
 * What the row that opens each paired wallet says, for all of them: a lone one
 * is the paired Umbrel wallet, and several go by their names. No two read the
 * same, to the eye or to a screen reader: those that would say their network
 * too, then the start of their wallet's ID.
 */
export function pairingLabels(pairings: readonly ControllerProfile[]) {
  if (pairings.length === 1) return [copy.settings.resumeUmbrel];
  let names = pairings.map(
    p => p.name.replace(/\s+/g, ' ').trim() || 'Umbrel wallet',
  );
  for (const telling of TELLING) {
    const heard = names.map(name => name.toLowerCase());
    names = names.map((name, index) =>
      heard.indexOf(heard[index]) === heard.lastIndexOf(heard[index])
        ? name
        : `${name} · ${telling(pairings[index])}`,
    );
  }
  return names.map(copy.settings.openUmbrel);
}
