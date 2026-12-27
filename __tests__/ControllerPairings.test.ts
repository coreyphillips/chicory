import * as Keychain from 'react-native-keychain';
import {
  MAX_PAIRINGS,
  addPairing,
  changePairings,
  chosenPairing,
  forgetFurther,
  forgetPairing,
  loadFurtherPairings,
  openPairing,
  openPhone,
  pairingsOf,
  replaceLocation,
} from '../src/services/controllerPairings';
import type {
  PairingWrite,
  StoredPairings,
} from '../src/services/controllerPairings';
import { loadWalletLocation } from '../src/services/controllerSelection';
import type {
  ControllerProfile,
  WalletLocation,
} from '../src/services/controllerSelection';
import { controllerScope } from '../src/services/controllerWallet';
import { isNetwork } from '../src/services/networks';

/**
 * A phone's Umbrel pairings, one for each wallet, in two secure store
 * entries. The app can stop between two writes, so each change is made here
 * from every state there can be, stopped after each of its writes, and read
 * back by this app and by the one before it.
 */

const FIRST = 'com.chicory.wallet.location';
const FURTHER = 'com.chicory.wallet.pairings';

/**
 * `loadWalletLocation` as it was before a phone could hold several pairings,
 * word for word. An older app reads the first entry with it, and so does a
 * part of the app that asks only where the wallet is.
 */
const service = FIRST;
async function olderLoad(): Promise<WalletLocation> {
  const saved = await Keychain.getGenericPassword({ service });
  if (!saved) return { mode: 'phone' };
  const value = JSON.parse(saved.password) as Omit<WalletLocation, 'mode'> & {
    mode: WalletLocation['mode'] | 'choose';
  };
  const p = value?.profile;
  if (
    !['phone', 'umbrel', 'choose'].includes(value?.mode) ||
    (value.mode === 'umbrel' && !p) ||
    (p !== undefined &&
      (!p ||
        typeof p.name !== 'string' ||
        typeof p.host !== 'string' ||
        !/^[0-9a-f]{64}$/.test(p.host) ||
        typeof p.deviceSecret !== 'string' ||
        !/^[A-Za-z0-9+/]{43}=$/.test(p.deviceSecret) ||
        (p.notes !== undefined &&
          (!p.notes ||
            typeof p.notes.file !== 'string' ||
            !/^[a-zA-Z0-9_-]{43}$/.test(p.notes.file) ||
            typeof p.notes.key !== 'string' ||
            !/^[A-Za-z0-9+/]{43}=$/.test(p.notes.key))) ||
        typeof p.walletId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(p.walletId) ||
        !isNetwork(p.network) ||
        typeof p.relay !== 'string' ||
        (p.addresses !== undefined &&
          (!Array.isArray(p.addresses) ||
            !p.addresses.every(a => typeof a === 'string')))))
  ) {
    throw new Error('The saved wallet location could not be read.');
  }
  // Earlier builds saved 'choose' when the owner forgot a pairing.
  return { ...value, mode: value.mode === 'choose' ? 'phone' : value.mode };
}

// The secure store, which can stop taking writes, as when the app is closed.

let records: Map<string, string>;
/** The entries written, in order. */
let written: string[];
/** How many writes the app lives to make. */
let lives: number;

beforeEach(() => {
  records = new Map();
  written = [];
  lives = Infinity;
  jest
    .mocked(Keychain.getGenericPassword)
    .mockReset()
    .mockImplementation(async options =>
      records.has(options!.service!)
        ? ({ password: records.get(options!.service!) } as never)
        : false,
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockReset()
    .mockImplementation(async (_user, value, options) => {
      // The app has stopped: nothing is written, and nothing answers.
      if (written.length >= lives) return new Promise<never>(() => {});
      written.push(options!.service!);
      records.set(options!.service!, value);
      return { service: options!.service! } as never;
    });
});

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** The key a wallet's pairing was made with, by its letter and its turn. */
const secretOf = (letter: string, turn = 0) =>
  letter.repeat(42) + String(turn) + '=';

/** The pairing of the wallet called `letter`; `turn` 1 is one made again. */
const pairing = (letter: string, turn = 0): ControllerProfile => ({
  host: 'ab'.repeat(32),
  relay: turn ? 'https://second.example' : 'https://relay.example',
  addresses: [],
  walletId: 'wallet-' + letter,
  network: 'regtest',
  name: letter,
  deviceSecret: secretOf(letter, turn),
  notes: {
    file: letter.repeat(42) + String(turn),
    key: 'n' + secretOf(letter, turn).slice(1),
  },
});
const scopeOf = (letter: string) => controllerScope(pairing(letter));

interface State {
  mode?: 'phone' | 'umbrel';
  first?: ControllerProfile;
  /** The second entry; there is none if unset. */
  further?: unknown[];
  open?: string;
}

/** Puts both entries as `state` says, as if the app had left them so. */
function put({ mode = 'phone', first, further, open }: State) {
  records.set(FIRST, JSON.stringify({ mode, profile: first }));
  if (further)
    records.set(
      FURTHER,
      JSON.stringify({ open: open && scopeOf(open), pairings: further }),
    );
  else records.delete(FURTHER);
}

/** What a launch reads: the second entry only with a pairing in the first. */
async function launch(): Promise<StoredPairings> {
  const first = await loadWalletLocation();
  return {
    first,
    further: first.profile
      ? await loadFurtherPairings().catch(() => undefined)
      : undefined,
  };
}

type Plan = (now: StoredPairings) => PairingWrite[];

/** Makes a change as the app does, which stops after `writes` of its writes. */
async function make(plan: Plan, writes = Infinity) {
  const stored = { current: await launch() };
  written = [];
  lives = writes;
  let failure: Error | undefined;
  changePairings(stored, plan).catch((error: Error) => {
    failure = error;
  });
  await settle();
  lives = Infinity;
  if (failure) throw failure;
  return stored.current;
}

/** What the next launch shows: what is open, and the wallets it lists. */
async function shown() {
  const stored = await launch();
  const open =
    stored.first.mode === 'phone' ? 'phone' : chosenPairing(stored)!.name;
  const listed = pairingsOf(stored).map(p => p.name);
  return `${open} (${listed.join(' ')})`;
}

/** What an older app opens on the same entries. */
async function olderShows() {
  const { mode, profile } = await olderLoad();
  return mode === 'phone' ? `phone (${profile?.name ?? ''})` : profile!.name;
}

describe('each change, stopped after each of its writes', () => {
  const [A, B, C] = ['A', 'B', 'C'].map(letter => pairing(letter));
  const again = (letter: string) => pairing(letter, 1);

  test.each<{
    change: string;
    from: State;
    plan: Plan;
    /** The entries written, in order. */
    writes: string[];
    /** What the next launch shows after none, one and so on. */
    leaves: string[];
    /** What an older app opens after each. */
    older: string[];
  }>([
    {
      change: 'the first pairing',
      from: {},
      plan: now => addPairing(now, A),
      writes: [FIRST],
      leaves: ['phone ()', 'A (A)'],
      older: ['phone ()', 'A'],
    },
    {
      change: 'another, from the phone',
      from: { first: A },
      plan: now => addPairing(now, B),
      writes: [FURTHER, FIRST],
      leaves: ['phone (A)', 'phone (A B)', 'B (A B)'],
      older: ['phone (A)', 'phone (A)', 'A'],
    },
    {
      change: 'another, from a paired wallet',
      from: { mode: 'umbrel', first: A, further: [B], open: 'B' },
      plan: now => addPairing(now, C),
      writes: [FURTHER],
      leaves: ['B (A B)', 'C (A B C)'],
      older: ['A', 'A'],
    },
    {
      change: 'opening a further one, from the phone',
      from: { first: A, further: [B, C], open: 'C' },
      plan: now => openPairing(now, scopeOf('B')),
      writes: [FURTHER, FIRST],
      leaves: ['phone (A B C)', 'phone (A B C)', 'B (A B C)'],
      older: ['phone (A)', 'phone (A)', 'A'],
    },
    {
      change: 'opening the one that was open last, from the phone',
      from: { first: A, further: [B, C], open: 'C' },
      plan: now => openPairing(now, scopeOf('C')),
      writes: [FIRST],
      leaves: ['phone (A B C)', 'C (A B C)'],
      older: ['phone (A)', 'A'],
    },
    {
      change: "opening the first entry's, from the phone",
      from: { first: A, further: [B, C], open: 'C' },
      plan: now => openPairing(now, scopeOf('A')),
      writes: [FURTHER, FIRST],
      leaves: ['phone (A B C)', 'phone (A B C)', 'A (A B C)'],
      older: ['phone (A)', 'phone (A)', 'A'],
    },
    {
      change: 'opening the only one',
      from: { first: A },
      plan: now => openPairing(now, scopeOf('A')),
      writes: [FIRST],
      leaves: ['phone (A)', 'A (A)'],
      older: ['phone (A)', 'A'],
    },
    {
      change: 'opening another, from a paired wallet',
      from: { mode: 'umbrel', first: A, further: [B, C], open: 'C' },
      plan: now => openPairing(now, scopeOf('A')),
      writes: [FURTHER],
      leaves: ['C (A B C)', 'A (A B C)'],
      older: ['A', 'A'],
    },
    {
      change: 'back to the phone',
      from: { mode: 'umbrel', first: A, further: [B], open: 'B' },
      plan: openPhone,
      writes: [FIRST],
      leaves: ['B (A B)', 'phone (A B)'],
      older: ['A', 'phone (A)'],
    },
    {
      change: 'forgetting a further one',
      from: { mode: 'umbrel', first: A, further: [B, C], open: 'B' },
      plan: now => forgetPairing(now, scopeOf('B')),
      writes: [FIRST, FURTHER],
      leaves: ['B (A B C)', 'phone (A B C)', 'phone (A C)'],
      older: ['A', 'phone (A)', 'phone (A)'],
    },
    {
      change: "forgetting the first entry's",
      from: { mode: 'umbrel', first: A, further: [B, C], open: 'A' },
      plan: now => forgetPairing(now, scopeOf('A')),
      writes: [FIRST, FURTHER],
      leaves: ['A (A B C)', 'phone (B C)', 'phone (B C)'],
      older: ['A', 'phone (B)', 'phone (B)'],
    },
    {
      // The state that forgetting A leaves when it stops halfway.
      change: "forgetting the first entry's, which the second still holds",
      from: { mode: 'umbrel', first: B, further: [B, C] },
      plan: now => forgetPairing(now, scopeOf('B')),
      writes: [FURTHER, FIRST, FURTHER],
      leaves: ['B (B C)', 'B (B C)', 'phone (C)', 'phone (C)'],
      older: ['B', 'B', 'phone (C)', 'phone (C)'],
    },
    {
      change: 'forgetting the only one',
      from: { mode: 'umbrel', first: A },
      plan: now => forgetPairing(now, scopeOf('A')),
      writes: [FIRST],
      leaves: ['A (A)', 'phone ()'],
      older: ['A', 'phone ()'],
    },
    {
      change: 'pairing a further one again, from the phone',
      from: { first: A, further: [B, C] },
      plan: now => addPairing(now, again('B')),
      writes: [FURTHER, FIRST],
      leaves: ['phone (A B C)', 'phone (A B C)', 'B (A B C)'],
      older: ['phone (A)', 'phone (A)', 'A'],
    },
    {
      change: 'pairing a further one again, from a paired wallet',
      from: { mode: 'umbrel', first: A, further: [B, C], open: 'C' },
      plan: now => addPairing(now, again('B')),
      writes: [FURTHER],
      leaves: ['C (A B C)', 'B (A B C)'],
      older: ['A', 'A'],
    },
    {
      change: "pairing the first entry's again, from the phone",
      from: { first: A, further: [B], open: 'B' },
      plan: now => addPairing(now, again('A')),
      writes: [FURTHER, FIRST],
      leaves: ['phone (A B)', 'phone (A B)', 'A (A B)'],
      older: ['phone (A)', 'phone (A)', 'A'],
    },
    {
      change: "pairing the first entry's again, from another",
      from: { mode: 'umbrel', first: A, further: [B], open: 'B' },
      plan: now => addPairing(now, again('A')),
      writes: [FIRST, FURTHER],
      leaves: ['B (A B)', 'B (A B)', 'A (A B)'],
      older: ['A', 'A', 'A'],
    },
    {
      change: 'pairing the one that is open again',
      from: { mode: 'umbrel', first: A, further: [B], open: 'A' },
      plan: now => addPairing(now, again('A')),
      writes: [FIRST],
      leaves: ['A (A B)', 'A (A B)'],
      older: ['A', 'A'],
    },
    {
      // An older app forgot its only pairing, and knew of no other.
      change: 'another, with none in the first entry',
      from: { further: [B, C], open: 'C' },
      plan: now => addPairing(now, A),
      writes: [FIRST, FURTHER, FURTHER, FIRST],
      leaves: [
        'phone ()',
        'phone (B C)',
        'phone (B C)',
        'phone (B C A)',
        'A (B C A)',
      ],
      older: ['phone ()', 'phone (B)', 'phone (B)', 'phone (B)', 'B'],
    },
  ])('$change', async ({ from, plan, writes, leaves, older }) => {
    for (let stop = 0; stop < leaves.length; stop++) {
      put(from);
      await make(plan, stop);
      expect(written).toEqual(writes.slice(0, stop));
      expect(await shown()).toBe(leaves[stop]);
      expect(await olderShows()).toBe(older[stop]);
    }
    // Nothing is left to write.
    put(from);
    await make(plan);
    expect(written).toEqual(writes);
  });

  test('replacing a first entry that cannot be read keeps the further pairings', async () => {
    const lost: StoredPairings = { first: { mode: 'phone' } };
    const replace = async (writes: number) => {
      records.set(FIRST, 'not json');
      const stored = { current: lost };
      written = [];
      lives = writes;
      changePairings(stored, replaceLocation);
      await settle();
      lives = Infinity;
    };
    put({ first: A, further: [B, C], open: 'C' });
    await replace(0);
    await expect(loadWalletLocation()).rejects.toThrow();
    await replace(1);
    expect(await shown()).toBe('phone (B C)');
    expect(await olderShows()).toBe('phone (B)');
    put({ first: A, further: [B, C], open: 'C' });
    await replace(2);
    expect(written).toEqual([FIRST, FURTHER]);
    expect(await shown()).toBe('phone (B C)');

    // With none, the entry is the one the app has always written here.
    records.clear();
    await replace(Infinity);
    expect(written).toEqual([FIRST]);
    expect(records.get(FIRST)).toBe('{"mode":"phone"}');
  });
});

const LETTERS = ['A', 'B', 'C', 'D', 'E'];

/** Every way up to `most` pairings can lie in the two entries. */
function* states(most: number): Generator<State & { name: string }> {
  for (let count = 0; count <= most; count++) {
    const held = LETTERS.slice(0, count);
    const [first, ...rest] = held;
    const several = count > 1;
    for (const mode of ['phone', 'umbrel'] as const)
      for (const open of several ? [undefined, ...held] : [undefined])
        for (const copy of several ? [false, true] : [false])
          if (count || mode === 'phone')
            yield {
              name: `${mode}, ${held.join('') || 'none'}, open ${open}${
                copy ? ', with an old copy' : ''
              }`,
              mode,
              first: first ? pairing(first) : undefined,
              further: several
                ? [
                    ...rest.map(letter => pairing(letter)),
                    // What a stop can leave: the first entry's, an old key.
                    ...(copy ? [pairing(first, 2)] : []),
                  ]
                : undefined,
              open,
            };
  }
  // An older app forgot the only pairing it knew of.
  for (const open of [undefined, 'B', 'C'])
    yield {
      name: `phone, none in the first entry, open ${open}`,
      mode: 'phone',
      further: [pairing('B'), pairing('C')],
      open,
    };
}

/** The wallets either entry holds, whether or not a launch looks at them. */
const heldNow = (): string[] => [
  ...new Set(
    [
      JSON.parse(records.get(FIRST) ?? '{}').profile,
      ...JSON.parse(records.get(FURTHER) ?? '{"pairings":[]}').pairings,
    ]
      .filter(Boolean)
      .map((p: ControllerProfile) => p.name),
  ),
];
/** What a launch opens: a wallet's letter, or the phone. */
const opens = async () => (await shown()).split(' ')[0];

interface Change {
  name: string;
  plan: Plan;
  forgets?: string;
  adds?: string;
}
/** All an owner can do with the wallets `listed`, where `held` are stored. */
const changesOf = (listed: string[], held = listed): Change[] => [
  ...(listed.length ? [{ name: 'the phone', plan: openPhone }] : []),
  ...listed.map(letter => ({
    name: 'open ' + letter,
    plan: (now: StoredPairings) => openPairing(now, scopeOf(letter)),
  })),
  ...listed.map(letter => ({
    name: 'forget ' + letter,
    plan: (now: StoredPairings) => forgetPairing(now, scopeOf(letter)),
    forgets: letter,
  })),
  ...held.map(letter => ({
    name: 'pair again ' + letter,
    plan: (now: StoredPairings) => addPairing(now, pairing(letter, 1)),
    adds: letter,
  })),
  ...(held.length < MAX_PAIRINGS
    ? [
        {
          name: 'pair N',
          plan: (now: StoredPairings) => addPairing(now, pairing('N', 1)),
          adds: 'N',
        },
      ]
    : []),
];

describe('every state, every change, every stop', () => {
  test.each(
    [...states(MAX_PAIRINGS)].map(state => [state.name, state] as const),
  )('%s', async (_name, state) => {
    put(state);
    const held = heldNow();
    const changes = changesOf(state.first ? held : [], held);
    const before = await opens();
    for (const { plan, forgets, adds } of changes) {
      put(state);
      await make(plan);
      const writes = written.length;
      const done = await opens();
      const stays = held.filter(letter => letter !== forgets);
      let gone = false;

      for (let stop = 0; stop <= writes; stop++) {
        put(state);
        await make(plan, stop);
        const now = { stop, held: heldNow(), opens: await opens() };
        const older = await olderLoad();

        // Nothing is lost that the owner did not forget.
        expect(now).toEqual({ ...now, held: expect.arrayContaining(stays) });
        // Nothing comes back that the owner forgot.
        const here = !!forgets && now.held.includes(forgets);
        expect({ ...now, back: gone && here }).toEqual({
          ...now,
          back: false,
        });
        gone = !!forgets && !here;
        // An older app finds a pairing whenever there is one, except where
        // it left the first entry without, until this app writes it.
        if (state.first || stop > 0)
          expect({ ...now, older: !!older.profile }).toEqual({
            ...now,
            older: now.held.length > 0,
          });
        // To both, an Umbrel's wallet is open or the phone's own is.
        expect({ ...now, older: older.mode === 'phone' }).toEqual({
          ...now,
          older: now.opens === 'phone',
        });
        // That is the wallet of before or the one asked for, and never
        // one that nobody chose.
        expect({ ...now, choices: [before, done] }).toEqual({
          ...now,
          choices: expect.arrayContaining([now.opens]),
        });
      }

      // Done, it is what was asked for, each wallet with the key it has.
      const all = pairingsOf(await launch());
      expect(all.map(p => p.deviceSecret).sort()).toEqual(
        [...new Set([...stays, ...(adds ? [adds] : [])])]
          .map(letter => secretOf(letter, letter === adds ? 1 : 0))
          .sort(),
      );
      if (adds) expect(done).toBe(adds);
      const everything = [...records.values()].join();
      if (forgets) {
        expect(done).toBe('phone');
        expect(everything).not.toContain('wallet-' + forgets);
      }
      // Nor does a key stay that a new one replaced.
      if (adds) expect(everything).not.toContain(secretOf(adds));
    }
  });
});

describe('the entries', () => {
  const [A, B] = [pairing('A'), pairing('B')];
  const saves = () =>
    jest
      .mocked(Keychain.setGenericPassword)
      .mock.calls.map(([user, , options]) => [user, options]);

  test('both are kept for this phone alone, while it is unlocked', async () => {
    put({ first: A });
    await make(now => addPairing(now, B));
    const options = (entry: string) => ({
      service: entry,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    expect(saves()).toEqual([
      ['wallet-pairings', options(FURTHER)],
      ['wallet-location', options(FIRST)],
    ]);
  });

  test('a phone with one pairing never gets a second entry', async () => {
    records.clear();
    await make(now => addPairing(now, A));
    await make(openPhone);
    await make(now => openPairing(now, scopeOf('A')));
    await make(now => addPairing(now, pairing('A', 1)));
    await make(now => forgetPairing(now, scopeOf('A')));
    expect([...records.keys()]).toEqual([FIRST]);
    expect(records.get(FIRST)).toBe('{"mode":"phone"}');
  });

  test('a phone with none reads only the first, until it pairs', async () => {
    records.clear();
    const { first } = await launch();
    expect(first).toEqual({ mode: 'phone' });
    expect(Keychain.getGenericPassword).toHaveBeenCalledTimes(1);
  });

  test('a second entry that the store refuses says so', async () => {
    put({ first: A });
    jest.mocked(Keychain.setGenericPassword).mockResolvedValueOnce(false);
    await expect(make(now => addPairing(now, B))).rejects.toThrow(
      'Could not save the paired wallets on this phone.',
    );
    expect(await shown()).toBe('phone (A)');
  });
});

describe('a write that is refused', () => {
  const [A, B, C] = ['A', 'B', 'C'].map(letter => pairing(letter));

  /**
   * Refuses the write after `past` more, or that one and the `times - 1` next.
   * An iPhone replaces an entry by deleting it and adding the new one, so
   * there it `takes` the entry too.
   */
  function refuse(past: number, takes: boolean, times = 1) {
    let left = past;
    let more = times;
    const save = jest.mocked(Keychain.setGenericPassword);
    const works = save.getMockImplementation()!;
    save.mockImplementation(async (user, value, options) => {
      if (left > 0) {
        left -= 1;
        return works(user, value, options);
      }
      more -= 1;
      if (!more) save.mockImplementation(works);
      if (takes) records.delete(options!.service!);
      throw new Error('Refused.');
    });
    return () => save.mockImplementation(works);
  }

  test.each<[string, Plan, string, Plan, string]>([
    [
      'going back to the phone',
      openPhone,
      FIRST,
      now => openPairing(now, scopeOf('B')),
      'B (A B C)',
    ],
    [
      'opening another',
      now => openPairing(now, scopeOf('B')),
      FURTHER,
      openPhone,
      'phone (A B C)',
    ],
  ])(
    '%s: the entry it took is back after a change of the other one',
    async (_name, plan, taken, other, left) => {
      put({ mode: 'umbrel', first: A, further: [B, C] });
      const stored = { current: await launch() };
      refuse(0, true, 2);
      await expect(changePairings(stored, plan)).rejects.toThrow('Refused.');
      expect(records.has(taken)).toBe(false);
      await changePairings(stored, other);
      expect(await shown()).toBe(left);
    },
  );

  test('and refused again while it is put back, is put back by the change after that', async () => {
    put({ mode: 'umbrel', first: A, further: [B, C], open: 'C' });
    const stored = { current: await launch() };
    for (const [plan, times] of [
      [openPhone, 2],
      [now => openPairing(now, scopeOf('B')), 1],
    ] as [Plan, number][]) {
      refuse(0, true, times);
      await expect(changePairings(stored, plan)).rejects.toThrow('Refused.');
      expect(records.has(FIRST)).toBe(false);
      expect(records.has(FURTHER)).toBe(true);
    }
    await changePairings(stored, now => openPairing(now, scopeOf('A')));
    expect(await shown()).toBe('A (A B C)');
  });

  test('puts back only what was there, once', async () => {
    put({ mode: 'umbrel', first: A, further: [B, C], open: 'C' });
    const stored = { current: await launch() };
    refuse(0, true, 2);
    const plan: Plan = now => openPairing(now, scopeOf('B'));
    await expect(changePairings(stored, plan)).rejects.toThrow('Refused.');
    written = [];
    // Put back it is as it was, so a stop now leaves the choice of before.
    lives = 1;
    changePairings(stored, plan);
    await settle();
    lives = Infinity;
    expect(await shown()).toBe('C (A B C)');
    stored.current = await launch();
    written = [];
    await changePairings(stored, plan);
    await changePairings(stored, openPhone);
    expect(written).toEqual([FURTHER, FIRST]);
  });

  test.each([...states(3)].map(state => [state.name, state] as const))(
    'and then any change, from %s, loses no pairing',
    async (_name, state) => {
      put(state);
      const held = heldNow();
      const before = await opens();
      for (const first of changesOf(state.first ? held : [], held))
        for (const takes of [false, true])
          for (let past = 0; ; past++) {
            put(state);
            const stored = { current: await launch() };
            const mend = refuse(past, takes);
            const refused = await changePairings(stored, first.plan).then(
              () => false,
              () => true,
            );
            mend();
            if (!refused) break;
            const entries = new Map(records);
            const listed = pairingsOf(stored.current).map(p => p.name);
            // It is back at once, so the app can end here too.
            const after = `${first.name}, refused at ${past}, and a launch`;
            if (state.first && stored.current.first.profile) {
              const has = pairingsOf(await launch()).map(p => p.name);
              expect([after, has]).toEqual([after, listed]);
              expect([after, [before, 'phone']]).toEqual([
                after,
                expect.arrayContaining([await opens()]),
              ]);
            }
            for (const next of changesOf(listed)) {
              // The phone's own wallet is only opened from a paired one.
              if (next.plan === openPhone && !stored.current.first.profile)
                continue;
              records = new Map(entries);
              await changePairings({ current: stored.current }, next.plan);
              const at = `${first.name}, refused at ${past}, ${next.name}`;
              // What the owner did not forget is there, and is listed.
              const gone = [first.forgets, next.forgets];
              const stays = held.filter(letter => !gone.includes(letter));
              const has = pairingsOf(await launch()).map(p => p.name);
              if (listed.length)
                expect([at, has]).toEqual([at, expect.arrayContaining(stays)]);
              // What was asked for last is done.
              const done = next.adds ?? next.name.replace(/^open /, '');
              expect([at, await opens()]).toEqual([
                at,
                next.forgets || next.name === 'the phone' ? 'phone' : done,
              ]);
              if (next.forgets)
                expect([at, [...records.values()].join()]).toEqual([
                  at,
                  expect.not.stringContaining('wallet-' + next.forgets),
                ]);
            }
          }
    },
  );
});

describe('a second entry that is not what this app writes', () => {
  const [A, B, C] = ['A', 'B', 'C'].map(letter => pairing(letter));

  test.each([
    ['no JSON', 'not json'],
    ['nothing', 'null'],
    ['a number', '7'],
    ['a list', '[]'],
    ['no list of pairings', JSON.stringify({ open: scopeOf('B') })],
    ['something else for a list', '{"pairings":{"0":{}}}'],
  ])('%s cannot be read, and stays until it is forgotten', async (_n, text) => {
    put({ mode: 'umbrel', first: A });
    records.set(FURTHER, text);
    await expect(loadFurtherPairings()).rejects.toThrow();
    expect(await shown()).toBe('A (A)');
    await make(openPhone);
    await make(now => openPairing(now, scopeOf('A')));
    await expect(make(now => addPairing(now, B))).rejects.toThrow(
      'The other paired wallets on this phone could not be read. Try again.',
    );
    expect(records.get(FURTHER)).toBe(text);
    await make(forgetFurther);
    expect(await shown()).toBe('A (A)');
    await make(now => addPairing(now, B));
    expect(await shown()).toBe('B (A B)');
  });

  const broken: [string, unknown][] = [
    ['nothing', null],
    ['no object', 'B'],
    ['no name', { ...B, name: undefined }],
    ['no host', { ...B, host: undefined }],
    ['a host that is no node key', { ...B, host: 'umbrel.local' }],
    ['no key', { ...B, deviceSecret: undefined }],
    ['a key of the wrong size', { ...B, deviceSecret: 'short' }],
    ['notes that are nothing', { ...B, notes: null }],
    ['notes without a file', { ...B, notes: { key: B.notes!.key } }],
    ['a notes file elsewhere', { ...B, notes: { ...B.notes, file: '../x' } }],
    ['notes without a key', { ...B, notes: { file: B.notes!.file } }],
    ['a notes key of the wrong size', { ...B, notes: { ...B.notes, key: '' } }],
    ['no wallet', { ...B, walletId: undefined }],
    ['a wallet ID that is none', { ...B, walletId: 'a b' }],
    ['an unknown network', { ...B, network: 'signet' }],
    ['no relay', { ...B, relay: undefined }],
    ['addresses that are no list', { ...B, addresses: 'x' }],
    ['an address that is no text', { ...B, addresses: [1] }],
  ];
  const sound: [string, unknown][] = [
    ['a pairing', B],
    ['a pairing made before private notes', { ...B, notes: undefined }],
    ['a pairing without addresses', { ...B, addresses: undefined }],
    ['a pairing with a field of a later app', { ...B, later: true }],
  ];

  test.each([
    ...broken.map(([name, value]) => [name, value, false] as const),
    ...sound.map(([name, value]) => [name, value, true] as const),
  ])('one with %s is judged as an older app does', async (_n, value, good) => {
    // The first entry is read as it always was.
    records.set(FIRST, JSON.stringify({ mode: 'umbrel', profile: value }));
    const older = await olderLoad().then(
      location => JSON.stringify(location),
      (error: Error) => error.message,
    );
    const now = await loadWalletLocation().then(
      location => JSON.stringify(location),
      (error: Error) => error.message,
    );
    expect(now).toBe(older);
    expect(now.startsWith('{')).toBe(good);

    // A further one passes the same check, or is left out by itself.
    put({ mode: 'umbrel', first: A, further: [value, C], open: 'B' });
    expect(await shown()).toBe(good ? 'B (A B C)' : 'A (A C)');
  });

  test('a second pairing of a wallet, and any past the fourth, are left out', async () => {
    const more = ['C', 'D', 'E', 'F', 'G'].map(letter => pairing(letter));
    put({ first: A, further: [B, pairing('B', 1), pairing('A', 1), ...more] });
    expect(await shown()).toBe('phone (A B C D E)');
    const kept = pairingsOf(await launch());
    expect(kept[0]).toEqual(A);
    expect(kept[1]).toEqual(B);
  });

  test('what is left out stays until a pairing is changed', async () => {
    const odd = { ...B, network: 'signet' };
    put({ first: A, further: [odd, C] });
    await make(now => openPairing(now, scopeOf('C')));
    expect(await shown()).toBe('C (A C)');
    expect(JSON.parse(records.get(FURTHER)!).pairings).toEqual([odd, C]);
    await make(now => forgetPairing(now, scopeOf('C')));
    expect(JSON.parse(records.get(FURTHER)!).pairings).toEqual([]);
    expect(await shown()).toBe('phone (A)');
  });

  describe('when the store cannot read it', () => {
    let failing: boolean;
    beforeEach(() => {
      failing = true;
      const read = jest
        .mocked(Keychain.getGenericPassword)
        .getMockImplementation()!;
      jest
        .mocked(Keychain.getGenericPassword)
        .mockImplementation(async options => {
          if (failing && options!.service === FURTHER)
            throw new Error('The store failed.');
          return read(options);
        });
    });

    test('the app opens on the first entry alone', async () => {
      put({ mode: 'umbrel', first: A, further: [B], open: 'B' });
      expect(await shown()).toBe('A (A)');
      await make(openPhone);
      expect(await shown()).toBe('phone (A)');
    });

    test('the pairing in the first opens, pairs again and is forgotten, and a new one takes its place', async () => {
      put({ first: A, further: [B], open: 'A' });
      const before = records.get(FURTHER);
      await make(now => openPairing(now, scopeOf('A')));
      expect(await shown()).toBe('A (A)');
      await make(now => addPairing(now, pairing('A', 1)));
      expect(pairingsOf(await launch())[0].deviceSecret).toBe(secretOf('A', 1));
      await make(now => forgetPairing(now, scopeOf('A')));
      expect(await shown()).toBe('phone ()');
      await make(now => addPairing(now, C));
      expect(await shown()).toBe('C (C)');
      // What could not be read is as it was, and listed once it can be.
      expect(records.get(FURTHER)).toBe(before);
      failing = false;
      expect(await shown()).toBe('C (C B)');
    });

    test('a further pairing is refused with nothing written', async () => {
      put({ mode: 'umbrel', first: A, further: [B], open: 'B' });
      await expect(make(now => addPairing(now, C))).rejects.toThrow(
        'The other paired wallets on this phone could not be read. Try again.',
      );
      expect(written).toEqual([]);
      failing = false;
      await make(now => addPairing(now, C));
      expect(await shown()).toBe('C (A B C)');
    });

    test('the further pairings can be forgotten unread, and what is open stays', async () => {
      put({ mode: 'umbrel', first: A, further: [B], open: 'B' });
      await make(forgetFurther);
      expect(written).toEqual([FURTHER]);
      // It was written with a key of its own, so it reads again.
      failing = false;
      expect(await shown()).toBe('A (A)');
      await make(now => addPairing(now, C));
      expect(await shown()).toBe('C (A C)');
    });

    test.each([
      ['as it was', false],
      ['without the entry', true],
    ])(
      'forgetting them can be refused, which leaves the store %s and other changes working',
      async (_name, takes) => {
        put({ mode: 'umbrel', first: A, further: [B], open: 'B' });
        const stored = { current: await launch() };
        jest
          .mocked(Keychain.setGenericPassword)
          .mockImplementationOnce(async (_user, _value, options) => {
            if (takes) records.delete(options!.service!);
            throw new Error('Refused.');
          });
        await expect(changePairings(stored, forgetFurther)).rejects.toThrow(
          'Refused.',
        );
        // Nothing was read that could be put back.
        await changePairings(stored, openPhone);
        expect(written).toEqual([FIRST]);
        expect(await shown()).toBe('phone (A)');
      },
    );
  });
});

describe('one pairing for each wallet', () => {
  const [A, B] = [pairing('A'), pairing('B')];

  test.each([
    ["the first entry's", 'A'],
    ['a further one', 'B'],
  ])(
    'pairing %s again takes the new key and keeps the private notes',
    async (_name, letter) => {
      put({ first: A, further: [B] });
      const made = { ...pairing(letter, 1), name: 'Renamed' };
      await make(now => addPairing(now, made));
      const all = pairingsOf(await launch());
      expect(all).toHaveLength(2);
      expect(all[letter === 'A' ? 0 : 1]).toEqual({
        ...made,
        notes: pairing(letter).notes,
      });
    },
  );

  test('a pairing made before private notes takes the new ones', async () => {
    put({ first: { ...A, notes: undefined } });
    await make(now => addPairing(now, pairing('A', 1)));
    expect(pairingsOf(await launch())).toEqual([pairing('A', 1)]);
  });

  test('host, network and wallet tell two pairings apart', async () => {
    put({ first: A });
    const others: ControllerProfile[] = [
      { ...pairing('A', 1), host: 'cd'.repeat(32) },
      { ...pairing('A', 1), network: 'mainnet' },
      { ...pairing('A', 1), walletId: 'wallet-other' },
    ];
    for (const other of others) await make(now => addPairing(now, other));
    expect(pairingsOf(await launch())).toEqual([A, ...others]);
  });

  test('a sixth wallet is refused with nothing written; one of the five is not', async () => {
    const further = ['B', 'C', 'D', 'E'].map(letter => pairing(letter));
    put({ first: A, further, open: 'C' });
    await expect(make(now => addPairing(now, pairing('F')))).rejects.toThrow(
      'This phone is paired with five wallets, the most it can hold. Forget one of them first.',
    );
    expect(written).toEqual([]);
    await make(now => addPairing(now, pairing('D', 1)));
    expect(await shown()).toBe('D (A B C D E)');
  });

  test('a pairing that is no longer here does not open, and forgetting it again is no failure', async () => {
    put({ mode: 'umbrel', first: A, further: [B], open: 'A' });
    await expect(make(now => openPairing(now, scopeOf('C')))).rejects.toThrow(
      'This pairing is no longer on this phone.',
    );
    expect(written).toEqual([]);
    await make(now => forgetPairing(now, scopeOf('C')));
    expect(await shown()).toBe('phone (A B)');
  });
});
