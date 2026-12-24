import { useCallback, useEffect, useState } from 'react';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';

/**
 * Settings > Payment alerts, on Android: a notification when a payment
 * arrives while another app is in front, during a payment window
 * (services/paymentWindow). Off until the owner turns it on, which is when
 * Android asks whether Chicory may show notifications at all.
 *
 * Kept in the secure store beside the haptics preference, the same way: one
 * entry holding "on" or "off". It reads as on only while Android also allows
 * notifications, so a switch that shows on is one that works.
 */
const PREFERENCE = 'com.beignet.wallet.payment-alerts';

/** Whether this build can say a payment arrived. An iPhone's cannot yet. */
export const alertsAvailable = () =>
  Platform.OS === 'android' && !!NativeModules.ChicoryPaymentWindow;

/** Before Android 13 an app needs no permission to notify. */
const asks = () => Platform.OS === 'android' && Number(Platform.Version) >= 33;

/** Whether an arrival should be said. An unreadable store means it is not. */
export async function alertsOn(): Promise<boolean> {
  try {
    const saved = await Keychain.getGenericPassword({ service: PREFERENCE });
    if (!saved || saved.password !== 'on') return false;
    return (
      !asks() ||
      (await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ))
    );
  } catch {
    return false;
  }
}

/** Asks Android first, then saves. A refusal or a failed save changes nothing. */
export async function setAlerts(on: boolean): Promise<void> {
  if (on && asks()) {
    const answer = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    );
    if (answer !== PermissionsAndroid.RESULTS.GRANTED)
      throw new Error('Allow Chicory notifications in Android Settings.');
  }
  const saved = await Keychain.setGenericPassword(
    'beignet-payment-alerts',
    on ? 'on' : 'off',
    {
      service: PREFERENCE,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    },
  );
  if (!saved) throw new Error('Could not save the payment alerts setting.');
}

/** The saved choice, and a setter that asks, saves and applies a change. */
export function useAlerts(): {
  on: boolean;
  set: (on: boolean) => Promise<void>;
} {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let active = true;
    alertsOn().then(value => {
      if (active) setOn(value);
    });
    return () => {
      active = false;
    };
  }, []);
  const set = useCallback(async (next: boolean) => {
    await setAlerts(next);
    setOn(next);
  }, []);
  return { on, set };
}
