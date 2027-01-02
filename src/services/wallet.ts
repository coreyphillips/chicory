import type {
  AssetBalances,
  PairedAssets,
  WalletClientInterface,
} from '@beignet/wallet-core';
import type { SeedBackupPayload } from '../embedded/fullBackup';
import type { PaymentNoteStore } from './paymentNotes';

export interface SeedBackupBundle {
  payload: SeedBackupPayload;
  mnemonic: string;
}

// Both the in-process engine and authenticated host implement this contract.
export type WalletAdapter = WalletClientInterface & {
  /** Namespaces phone preferences and drafts for a paired Umbrel wallet. */
  controllerScope?: string;
  readonly pairedAssets?: PairedAssets;
  readonly assetState?: AssetBalances;
  /** Private metadata lives in the device vault and never goes through a payment API. */
  openPaymentNotes?: () => PaymentNoteStore;
  /** Builds the wallet payload + seed for a seed-encrypted .chicory backup or cloud sync. */
  buildSeedBackupBundle?: () => Promise<SeedBackupBundle>;
  /** Exports a seed-encrypted .chicory backup via the OS document picker (no extra password). */
  exportMobileBackup?: () => Promise<boolean>;
};
