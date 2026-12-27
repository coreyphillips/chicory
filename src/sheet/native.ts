import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * The payment sheet's activity (PaymentSheetActivity.kt). It draws and moves
 * the panel, and dims the app behind. Android alone has one: an iPhone lets
 * no app draw over another, so a link there opens the wallet itself.
 */
interface NativeSheet {
  /** Slides the sheet away, back to the app the link was tapped in. */
  close(): void;
  /**
   * `running` keeps the sheet alive off the screen, for a payment on its way
   * or while the phone asks for a fingerprint. `fixed` keeps a stray touch
   * from closing it.
   */
  hold(running: boolean, fixed: boolean): void;
  /** Opens the whole wallet, on `link` if one is given. */
  openWallet(link: string | null): void;
}

const native = (): NativeSheet | undefined =>
  Platform.OS === 'android' ? NativeModules.ChicoryPaymentSheet : undefined;

export const closeSheet = () => native()?.close();
export const holdSheet = (running: boolean, fixed: boolean) =>
  native()?.hold(running, fixed);
export const openWallet = (link: string | null = null) =>
  native()?.openWallet(link);

/** Another link was tapped while the sheet waited off the screen. */
export const onSheetRequest = (listener: (link: string) => void) =>
  DeviceEventEmitter.addListener('ChicoryPaymentSheetRequest', listener);

/** The sheet came on the screen, or left it. */
export const onSheetShown = (listener: (shown: boolean) => void) =>
  DeviceEventEmitter.addListener('ChicoryPaymentSheetShown', listener);

/** Back was pressed on the sheet. */
export const onSheetBack = (listener: () => void) =>
  DeviceEventEmitter.addListener('ChicoryPaymentSheetBack', listener);
