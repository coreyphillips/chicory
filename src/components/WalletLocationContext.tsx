import { createContext } from 'react';
import type { ReactNode } from 'react';

/** A row of Settings that opens a wallet the phone is paired with. */
export interface PairedRow {
  /** Which wallet, and the row's key. */
  scope: string;
  label: string;
  open: () => void;
}

export const WalletLocationContext = createContext<{
  choose: () => void;
  pairings?: readonly PairedRow[];
  settings?: ReactNode;
  label?: string;
  readOnly?: boolean;
} | null>(null);
