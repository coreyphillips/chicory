import type { WalletClientInterface } from '@beignet/wallet-core';
import type { MobileBackupPayload } from '../embedded/fullBackup';
import type { PaymentNoteStore } from './paymentNotes';

// Both the in-process engine and authenticated host implement this contract.
export type WalletAdapter = WalletClientInterface & {
  /** Namespaces phone preferences and drafts for a paired Umbrel wallet. */
  controllerScope?: string;
  /** Private metadata lives in the device vault and never goes through a payment API. */
  openPaymentNotes?: () => PaymentNoteStore;
  /** Builds the wallet payload for a passphrase-encrypted .chicory backup or cloud sync. */
  buildMobileBackupPayload?: () => Promise<MobileBackupPayload>;
  /** Exports a passphrase-encrypted .chicory backup via the OS document picker. */
  exportMobileBackup?: (passphrase: string) => Promise<boolean>;
};
