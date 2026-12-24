import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';
import {
  alertsAvailable,
  alertsOn,
  setAlerts,
} from '../src/services/paymentAlerts';

/** Settings > Payment alerts: on only while Android allows them too. */

const os = Platform.OS;
const version = Platform.Version;
let saved: string | null;
let request: jest.SpyInstance;
let check: jest.SpyInstance;

beforeEach(() => {
  saved = null;
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: 36, configurable: true });
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async () =>
      saved === null ? false : ({ password: saved } as never),
    );
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_name, value) => {
      saved = value;
      return { service: 'test' } as never;
    });
  request = jest
    .spyOn(PermissionsAndroid, 'request')
    .mockResolvedValue('granted' as never);
  check = jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
});
afterEach(() => {
  Platform.OS = os;
  Object.defineProperty(Platform, 'Version', {
    value: version,
    configurable: true,
  });
  delete NativeModules.ChicoryPaymentWindow;
  jest.restoreAllMocks();
});

test('they are off until turned on, which asks Android first', async () => {
  expect(await alertsOn()).toBe(false);
  expect(request).not.toHaveBeenCalled();
  await setAlerts(true);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await alertsOn()).toBe(true);
  await setAlerts(false);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await alertsOn()).toBe(false);
});

test('a refusal saves nothing and says where to allow them', async () => {
  request.mockResolvedValue('never_ask_again');
  await expect(setAlerts(true)).rejects.toThrow('Android Settings');
  expect(saved).toBeNull();
});

test('allowed once and since taken back in Android, they read as off', async () => {
  await setAlerts(true);
  check.mockResolvedValue(false);
  expect(await alertsOn()).toBe(false);
});

test('only a build with the native half offers them', () => {
  expect(alertsAvailable()).toBe(false);
  NativeModules.ChicoryPaymentWindow = {};
  expect(alertsAvailable()).toBe(true);
  Platform.OS = 'ios';
  expect(alertsAvailable()).toBe(false);
});
