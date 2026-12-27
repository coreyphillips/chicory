import { createContext } from 'react';
import type { ReactNode } from 'react';

/** A row of Settings that opens a wallet the phone is paired with. */
export interface PairedRow {
  /** Which wallet, and the row's key. */
  scope: string;
  /** What the wallet is called among those the phone is paired with. */
  name: string;
  label: string;
  open: () => void;
}

export const WalletLocationContext = createContext<{
  choose: () => void;
  pairings?: readonly PairedRow[];
  settings?: ReactNode;
  /** What the status row says of a paired wallet, and how it is. */
  label?: string;
  /** Its name alone. A lone one is just "Umbrel". */
  name?: string;
  /** Whether it is one of several, which go by names of any length. */
  several?: boolean;
  readOnly?: boolean;
} | null>(null);
