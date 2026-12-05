import { createContext } from 'react';
import type { ReactNode } from 'react';

export const WalletLocationContext = createContext<{
  choose: () => void;
  resumeUmbrel?: () => void;
  settings?: ReactNode;
  label?: string;
  readOnly?: boolean;
} | null>(null);
