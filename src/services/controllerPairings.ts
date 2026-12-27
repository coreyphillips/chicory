import * as Keychain from 'react-native-keychain';
import { isPairing, saveWalletLocation } from './controllerSelection';
import type { ControllerProfile, WalletLocation } from './controllerSelection';
import { controllerScope } from './controllerWallet';

/**
 * The Umbrel wallets this phone is paired with, one pairing for each, and
 * which of them is open.
 *
 * They are kept in two secure store entries. The first is the one the app has
 * always had (`controllerSelection`): whether the phone's own wallet or an
 * Umbrel's is open, and one pairing. An older app reads that entry alone, so
 * it holds a pairing whenever the phone has any. The second holds up to four
 * more, and which of them all is open. It is only written once there is a
 * second pairing.
 *
 * Two entries are two writes, and the app can stop between them. So each
 * change is worked out as a list of writes, and their order is the rule: what
 * is kept is written before the write that opens it, the phone's own wallet is
 * opened before a pairing goes, and a pairing that moves to the first entry is
 * written there before it leaves the second. A stop then leaves open what was
 * open before or the phone's own wallet, never a paired one that nobody chose.
 * A wallet that a stop left in both entries counts once, as the first has it.
 *
 * A write can also be refused, and on an iPhone that can take the entry with
 * it, so it is put back before anything else is written (`changePairings`).
 */

const service = 'com.chicory.wallet.pairings';

/** How many Umbrel wallets a phone can be paired with. */
export const MAX_PAIRINGS = 5;
export const PAIRINGS_FULL =
  'This phone is paired with five wallets, the most it can hold. Forget one of them first.';

export interface FurtherPairings {
  /** The scope of the wallet that is open; the first entry's if unset. */
  open?: string;
  /** As they were read. `pairingsOf` leaves out what is no pairing. */
  pairings: unknown[];
}
/** Both entries, as the app last read or wrote them. */
export interface StoredPairings {
  first: WalletLocation;
  /** Unset until the second entry has been read, and while it cannot be. */
  further?: FurtherPairings;
  /** What puts back the entry whose write was refused last, if anything does. */
  torn?: PairingWrite[];
}
export type PairingWrite =
  | { first: WalletLocation }
  | { further: FurtherPairings };
/** Answers with the writes that make a change, in the order to make them. */
export type PairingChange = (
  now: StoredPairings,
) => PairingWrite[] | Promise<PairingWrite[]>;

/** Fails if the store does, or if what it holds is no list of pairings. */
export async function loadFurtherPairings(): Promise<FurtherPairings> {
  const saved = await Keychain.getGenericPassword({ service });
  if (!saved) return { pairings: [] };
  const { open, pairings } = JSON.parse(saved.password);
  if (!Array.isArray(pairings))
    throw new Error('The paired wallets on this phone could not be read.');
  return { open: typeof open === 'string' ? open : undefined, pairings };
}

async function saveFurtherPairings(value: FurtherPairings) {
  const result = await Keychain.setGenericPassword(
    'wallet-pairings',
    JSON.stringify(value),
    {
      service,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    },
  );
  if (!result)
    throw new Error('Could not save the paired wallets on this phone.');
}

const is = (scope?: string) => (p: ControllerProfile) =>
  controllerScope(p) === scope;

/** The wallets the phone is paired with, the first entry's first. */
export function pairingsOf(now: StoredPairings): ControllerProfile[] {
  const all = now.first.profile ? [now.first.profile] : [];
  for (const p of now.further?.pairings ?? [])
    if (
      all.length < MAX_PAIRINGS &&
      isPairing(p) &&
      !all.some(is(controllerScope(p)))
    )
      all.push(p);
  return all;
}

/** The one of them that is open whenever an Umbrel's wallet is. */
export function chosenPairing(
  now: StoredPairings,
): ControllerProfile | undefined {
  const all = pairingsOf(now);
  return all.find(is(now.further?.open)) ?? all[0];
}

const after = (now: StoredPairings, writes: PairingWrite[]) =>
  writes.reduce<StoredPairings>((was, write) => ({ ...was, ...write }), now);

/** A write of the second entry, which must not replace what was not read. */
function writeFurther(
  now: StoredPairings,
  open: string | undefined,
  pairings: unknown[],
): PairingWrite {
  if (!now.further)
    throw new Error(
      'The other paired wallets on this phone could not be read. Try again.',
    );
  return { further: { open, pairings } };
}

/** What makes `scope` the pairing that is open, unless it already is. */
function choosing(now: StoredPairings, scope: string): PairingWrite[] {
  const chosen = chosenPairing(now);
  return chosen && is(scope)(chosen)
    ? []
    : [writeFurther(now, scope, now.further?.pairings ?? [])];
}

const toUmbrel = (now: StoredPairings): PairingWrite[] =>
  now.first.mode === 'umbrel'
    ? []
    : [{ first: { ...now.first, mode: 'umbrel' } }];

/** The phone's own wallet, with the first of `kept` in the first entry. */
function promoting(
  now: StoredPairings,
  open: string | undefined,
  [next, ...rest]: ControllerProfile[],
): PairingWrite[] {
  const first: PairingWrite = { first: { mode: 'phone', profile: next } };
  return next ? [first, writeFurther(now, open, rest)] : [first];
}

/**
 * An older app that forgets its pairing leaves the first entry without one,
 * whatever the second holds. A change then starts by moving the next there.
 */
function settled(
  now: StoredPairings,
  change: (now: StoredPairings) => PairingWrite[],
): PairingWrite[] {
  const all = pairingsOf(now);
  if (now.first.profile || !all.length) return change(now);
  const moves = promoting(now, now.further?.open, all);
  return [...moves, ...change(after(now, moves))];
}

/** Opens the paired wallet of `scope`. */
export const openPairing = (now: StoredPairings, scope: string) =>
  settled(now, at => {
    if (!pairingsOf(at).some(is(scope)))
      throw new Error('This pairing is no longer on this phone.');
    return [...choosing(at, scope), ...toUmbrel(at)];
  });

/** Opens the phone's own wallet. */
export const openPhone = (now: StoredPairings): PairingWrite[] => [
  { first: { ...now.first, mode: 'phone' } },
];

/** The same, where the first entry could not be read. */
export const replaceLocation = (now: StoredPairings) =>
  promoting(
    now,
    now.further?.open,
    pairingsOf({ ...now, first: { mode: 'phone' } }),
  );

/**
 * Keeps a pairing and opens it. One for a wallet that is paired already takes
 * the place of the earlier, whose private notes stay with the wallet.
 */
export const addPairing = (now: StoredPairings, made: ControllerProfile) =>
  settled(now, at => {
    const scope = controllerScope(made);
    const [own, ...rest] = pairingsOf(at);
    const earlier = pairingsOf(at).find(is(scope));
    const profile = { ...made, notes: earlier?.notes ?? made.notes };
    if (!own || earlier === own) {
      const first: PairingWrite = { first: { mode: 'umbrel', profile } };
      if (!own) return [first];
      // From another paired wallet, the new key is kept before it is opened.
      return at.first.mode === 'phone'
        ? [...choosing(at, scope), first]
        : [first, ...choosing(at, scope)];
    }
    if (!earlier && rest.length + 1 >= MAX_PAIRINGS)
      throw new Error(PAIRINGS_FULL);
    const pairings = earlier
      ? rest.map(p => (p === earlier ? profile : p))
      : [...rest, profile];
    return [writeFurther(at, scope, pairings), ...toUmbrel(at)];
  });

/** Forgets the paired wallet of `scope`, and opens the phone's own. */
export function forgetPairing(
  now: StoredPairings,
  scope: string,
): PairingWrite[] {
  const all = pairingsOf(now);
  const kept = all.filter(p => !is(scope)(p));
  const open = now.further?.open === scope ? undefined : now.further?.open;
  const { profile } = now.first;
  if (profile && !is(scope)(profile))
    return [
      ...openPhone(now),
      ...(kept.length < all.length
        ? [writeFurther(now, open, kept.slice(1))]
        : []),
    ];
  // A stop can have left a copy of it in the second entry, which goes first.
  const copied = now.further?.pairings.some(p => isPairing(p) && is(scope)(p));
  return [
    ...(copied ? [writeFurther(now, open, kept)] : []),
    ...promoting(now, open, kept),
  ];
}

/** Forgets the further pairings, read or not, and leaves open what is open. */
export const forgetFurther = (): PairingWrite[] => [
  { further: { pairings: [] } },
];

/**
 * Makes `writes`, with what puts an entry back at hand while it is replaced. A
 * first entry without a pairing holds nothing to put back, and may never have
 * been read.
 */
async function make(
  stored: { current: StoredPairings },
  writes: PairingWrite[],
) {
  for (const write of writes) {
    const { first, further } = stored.current;
    const old =
      'first' in write ? first.profile && { first } : further && { further };
    stored.current = { ...stored.current, torn: old ? [old] : [] };
    if ('first' in write) await saveWalletLocation(write.first);
    else await saveFurtherPairings(write.further);
    // From where the write began: a list that was read meanwhile opens nothing.
    stored.current = { first, further, ...write };
  }
}

/**
 * Makes a change, reading the second entry first if that has not worked yet.
 * `stored` holds what has been written, so a change that fails halfway goes
 * on from there when it is tried again, and any other change does too. An
 * iPhone replaces an entry by deleting it and adding the new one, so a write
 * that was refused may have left nothing of it. It is put back at once, since
 * whoever reads of a failure may well start the app again, and before the next
 * change if that is refused too.
 */
export async function changePairings(
  stored: { current: StoredPairings },
  change: PairingChange,
) {
  if (!stored.current.further) {
    const further = await loadFurtherPairings().catch(() => undefined);
    stored.current = { ...stored.current, further };
  }
  const putBack = () => make(stored, stored.current.torn ?? []);
  await putBack();
  try {
    await make(stored, await change(stored.current));
  } catch (e) {
    await putBack().catch(() => {});
    throw e;
  }
}
