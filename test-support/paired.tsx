/**
 * A wallet that the phone is paired with, over an Umbrel that answers as a
 * state has it: the app's own Settings and its own switch, with nothing made up
 * but the connection. For the guards and for the gallery.
 */
import React, { useState } from 'react';
import type { ReactNode } from 'react';
import { refusalMessage } from '@beignet/wallet-core';
import type {
  AssetUnit,
  Conversion,
  ConversionReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { WalletLocationContext } from '../src/components/WalletLocationContext';
import { ControllerPreferences } from '../src/scenes/settings/ControllerPreferences';
import { useSwitch } from '../src/useSwitch';
import { assetUnitOf, hex } from './fixtures';

/** What the Umbrel answers. What is left out it never gets round to. */
export interface PairedUmbrel {
  offers?: AssetUnit[] | Error;
  price?: ConversionReview | Error;
  /** The same, asked for with the fee that it was refused for. */
  priceAtFee?: ConversionReview | Error;
  start?: Conversion | Error;
  /** What the wallet is read as after a hold, if that is another. */
  after?: WalletSnapshot;
  /** Whether it answers at all. */
  live?: boolean;
  /** Whether this phone may spend. */
  spend?: boolean;
}

/** A price for 50,000 sats, good for two minutes from now. */
export const priceOf = (
  over: Partial<ConversionReview> = {},
): ConversionReview => ({
  id: hex(940, 32),
  to: assetUnitOf().assetId,
  gives: { unit: null, sats: 50_000 },
  getsAbout: { unit: assetUnitOf(), units: '3210' },
  feeSats: 420,
  feeFromBalanceSats: 0,
  keepsSats: 5_000,
  receiveUnits: '90000',
  expiresAt: Date.now() + 120_000,
  warnings: [],
  ...over,
});

/** Why there is no price: the switch costs `feeSats` now, which is a lot for it. */
export const feeHigh = (feeSats: number) =>
  Object.assign(new Error(refusalMessage('SWITCH_FEE_HIGH', { feeSats })), {
    code: 'SWITCH_FEE_HIGH',
    feeSats,
    satPerVbyte: 20.5,
  });

const told = <T,>(answer: T | Error | undefined) =>
  new Promise<T>((resolve, reject) => {
    if (answer instanceof Error) reject(answer);
    else if (answer !== undefined) resolve(answer);
  });
const nothing = async () => {};

function Preferences({
  read,
  hidden,
  offers,
  price,
  priceAtFee,
  start,
  after,
  live = true,
  spend = true,
}: PairedUmbrel & { read: WalletSnapshot; hidden: boolean }) {
  const [client] = useState(() => ({
    listAssets: () => told(offers),
    quoteConversion: ({ satPerVbyte }: { satPerVbyte?: number | null }) =>
      told(satPerVbyte ? priceAtFee : price),
    convert: () => told(start),
    getConversion: () => told<Conversion>(undefined),
  }));
  const [snapshot, setSnapshot] = useState(read);
  // The switch reads the wallet again once a hold is answered.
  const [refresh] = useState(() => async () => {
    if (after) setSnapshot(after);
  });
  const { wallet, switching } = useSwitch({
    client,
    snapshot,
    live,
    maySpend: spend,
    refresh,
    save: nothing,
  });
  return (
    <ControllerPreferences
      name={read.wallet.name}
      network={read.wallet.network}
      wallet={{ snapshot: wallet!, hidden, unit: 'sats', symbol: true }}
      switching={switching}
      canSpend={spend}
      available={false}
      supportsDetails={false}
      alerts={
        {} as React.ComponentProps<typeof ControllerPreferences>['alerts']
      }
    />
  );
}

/** `children`, a stage over `read`, as those of a wallet on that Umbrel. */
export function Paired({
  children,
  read,
  hidden = false,
  ...umbrel
}: PairedUmbrel & {
  children: ReactNode;
  read: WalletSnapshot;
  hidden?: boolean;
}) {
  return (
    <WalletLocationContext.Provider
      value={{
        choose: nothing,
        name: 'Umbrel',
        label: 'Umbrel',
        settings: <Preferences read={read} hidden={hidden} {...umbrel} />,
      }}
    >
      {children}
    </WalletLocationContext.Provider>
  );
}
