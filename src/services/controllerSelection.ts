import * as Keychain from 'react-native-keychain';
import type { Network } from '@beignet/wallet-core';
import { isNetwork } from './networks';
import type { ControllerTarget } from './controllerTransport';

export interface ControllerProfile extends ControllerTarget {
  walletId: string;
  network: Network;
  name: string;
  deviceSecret: string;
  notes?: { file: string; key: string };
}
export interface WalletLocation {
  mode: 'phone' | 'umbrel';
  profile?: ControllerProfile;
}
const service = 'com.chicory.wallet.location';

/** Whether `value` is a pairing the app can use, whatever is in the store. */
export function isPairing(value: unknown): value is ControllerProfile {
  const p = value as Partial<ControllerProfile> | null | undefined;
  return (
    !!p &&
    typeof p.name === 'string' &&
    typeof p.host === 'string' &&
    /^[0-9a-f]{64}$/.test(p.host) &&
    typeof p.deviceSecret === 'string' &&
    /^[A-Za-z0-9+/]{43}=$/.test(p.deviceSecret) &&
    (p.notes === undefined ||
      (!!p.notes &&
        typeof p.notes.file === 'string' &&
        /^[a-zA-Z0-9_-]{43}$/.test(p.notes.file) &&
        typeof p.notes.key === 'string' &&
        /^[A-Za-z0-9+/]{43}=$/.test(p.notes.key))) &&
    typeof p.walletId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(p.walletId) &&
    isNetwork(p.network) &&
    typeof p.relay === 'string' &&
    (p.addresses === undefined ||
      (Array.isArray(p.addresses) &&
        p.addresses.every(a => typeof a === 'string')))
  );
}

export async function loadWalletLocation(): Promise<WalletLocation> {
  const saved = await Keychain.getGenericPassword({ service });
  if (!saved) return { mode: 'phone' };
  const value = JSON.parse(saved.password) as Omit<WalletLocation, 'mode'> & {
    mode: WalletLocation['mode'] | 'choose';
  };
  if (
    !['phone', 'umbrel', 'choose'].includes(value?.mode) ||
    (value.mode === 'umbrel' && !value.profile) ||
    (value.profile !== undefined && !isPairing(value.profile))
  ) {
    throw new Error('The saved wallet location could not be read.');
  }
  // Earlier builds saved 'choose' when the owner forgot a pairing.
  return { ...value, mode: value.mode === 'choose' ? 'phone' : value.mode };
}

export async function saveWalletLocation(value: WalletLocation) {
  const result = await Keychain.setGenericPassword(
    'wallet-location',
    JSON.stringify(value),
    {
      service,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    },
  );
  if (!result)
    throw new Error('Could not save the wallet location on this phone.');
}
