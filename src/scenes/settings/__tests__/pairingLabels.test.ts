import type { ControllerProfile } from '../../../services/controllerSelection';
import { pairingLabels } from '../pairingLabels';

/** What the rows that open a paired wallet say, so that no two say the same. */

const HOST = 'a1b2c3d4' + '0'.repeat(56);
const OTHER = 'e5f6a7b8' + '0'.repeat(56);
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
])('%s', (_name, pairings, labels) => {
  expect(pairingLabels(pairings)).toEqual(labels);
  expect(new Set(labels.map(label => label.toLowerCase())).size).toBe(
    labels.length,
  );
});
