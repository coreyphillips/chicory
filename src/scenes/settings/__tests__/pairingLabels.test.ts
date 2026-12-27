import type { ControllerProfile } from '../../../services/controllerSelection';
import { pairingLabels, pairingNames } from '../pairingLabels';

/** What the rows that open a paired wallet say, so that no two say the same. */

const HOST = 'a1b2c3d4' + '0'.repeat(56);
const OTHER = 'e5f6a7b8' + '0'.repeat(56);
const ALIKE = 'a1b2c3d4' + '1'.repeat(56);
/** Three characters that take no room or show nothing, and an accent. */
const ZERO_WIDTH = String.fromCodePoint(0x200b);
const SOFT_HYPHEN = String.fromCodePoint(0xad);
const FILLER = String.fromCodePoint(0x3164);
const CAFE = 'Caf' + String.fromCodePoint(0xe9);
const ONE = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TWO = '22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const paired = (
  name: string,
  walletId = ONE,
  network: ControllerProfile['network'] = 'mainnet',
  host = HOST,
): ControllerProfile => ({
  name,
  walletId,
  network,
  host,
  relay: '',
  deviceSecret: '',
});

test.each<[string, ControllerProfile[], string[]]>([
  ['none', [], []],
  [
    'a lone pairing keeps the words it always had',
    [paired('Kitchen')],
    ['Open paired Umbrel wallet'],
  ],
  [
    'several go by their names',
    [paired('Kitchen'), paired('Savings', TWO)],
    ['Open Kitchen', 'Open Savings'],
  ],
  [
    'one name on two networks',
    [paired('Kitchen'), paired('Savings'), paired('Kitchen', TWO, 'regtest')],
    ['Open Kitchen · mainnet', 'Open Savings', 'Open Kitchen · regtest'],
  ],
  [
    'one name twice on a network',
    [
      paired('Kitchen'),
      paired('Kitchen', TWO),
      paired('Kitchen', TWO, 'regtest'),
    ],
    [
      'Open Kitchen · mainnet · 11111111',
      'Open Kitchen · mainnet · 22222222',
      'Open Kitchen · regtest',
    ],
  ],
  [
    'one wallet restored on two Umbrels',
    [paired('Kitchen'), paired('Kitchen', ONE, 'mainnet', OTHER)],
    [
      'Open Kitchen · mainnet · 11111111 · a1b2c3d4',
      'Open Kitchen · mainnet · 11111111 · e5f6a7b8',
    ],
  ],
  [
    'wallet IDs that start alike',
    [paired('Kitchen', 'wallet-01'), paired('Kitchen', 'wallet-02')],
    [
      'Open Kitchen · mainnet · wallet-0 · a1b2c3d4 · wallet-01',
      'Open Kitchen · mainnet · wallet-0 · a1b2c3d4 · wallet-02',
    ],
  ],
  [
    'names that only sound the same',
    [paired('My  savings\n'), paired('my savings', TWO)],
    [
      'Open My savings · mainnet · 11111111',
      'Open my savings · mainnet · 22222222',
    ],
  ],
  [
    'a name that is what another becomes',
    [
      paired('Kitchen · mainnet', TWO),
      paired('Kitchen'),
      paired('Kitchen', ONE, 'regtest'),
    ],
    [
      'Open Kitchen · mainnet · 22222222',
      'Open Kitchen · mainnet · 11111111',
      'Open Kitchen · regtest',
    ],
  ],
  [
    'a wallet without a name',
    [paired(' '), paired('Kitchen', TWO)],
    ['Open Umbrel wallet', 'Open Kitchen'],
  ],
  [
    'a name of nothing that shows',
    [paired(ZERO_WIDTH + FILLER), paired('Umbrel wallet', TWO)],
    [
      'Open Umbrel wallet · mainnet · 11111111',
      'Open Umbrel wallet · mainnet · 22222222',
    ],
  ],
  ...[ZERO_WIDTH, SOFT_HYPHEN, FILLER].map(
    (unseen): [string, ControllerProfile[], string[]] => [
      `names that differ in U+${unseen.codePointAt(0)!.toString(16)} alone`,
      [paired('Savings'), paired('Sav' + unseen + 'ings', TWO)],
      [
        'Open Savings · mainnet · 11111111',
        `Open Sav${unseen}ings · mainnet · 22222222`,
      ],
    ],
  ),
  [
    'a letter in one character and in two',
    [paired(CAFE), paired(CAFE.normalize('NFD'), TWO)],
    [
      `Open ${CAFE} · mainnet · 11111111`,
      `Open ${CAFE.normalize('NFD')} · mainnet · 22222222`,
    ],
  ],
  [
    'one wallet on two Umbrels whose keys start alike',
    [paired('Kitchen'), paired('Kitchen', ONE, 'mainnet', ALIKE)],
    [HOST, ALIKE].map(
      host => `Open Kitchen · mainnet · 11111111 · a1b2c3d4 · ${ONE} · ${host}`,
    ),
  ],
])('%s', (_name, pairings, labels) => {
  expect(pairingLabels(pairingNames(pairings))).toEqual(labels);
  expect(new Set(labels.map(label => label.toLowerCase())).size).toBe(
    labels.length,
  );
});
