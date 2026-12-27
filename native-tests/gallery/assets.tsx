/**
 * A wallet in an asset (REDESIGN.md 5), over what wallet-core's demo client
 * holds of one: the balance over its split, the keypad that enters an amount,
 * and Activity's rows, one of them a switch from bitcoin. No screen shows an
 * asset yet, so each is put together here as its screen puts it together.
 */
import React, { useEffect, useState } from 'react';
import type { ComponentProps, ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { DEMO_ASSETS, DemoWalletClient } from '@beignet/wallet-core';
import type { AssetUnit, WalletSnapshot } from '@beignet/wallet-core';
import type { Amount, AssetAmount } from '../../src/amount';
import { copy } from '../../src/design/copy';
import { Odometer } from '../../src/glyphs/Odometer';
import type { OdometerVariant } from '../../src/glyphs/Odometer';
import { Vessel } from '../../src/glyphs/Vessel';
import { ActivityRow } from '../../src/scenes/activity/ActivityRow';
import { amountsOf } from '../../src/scenes/activity/visual';
import { AmountReadout } from '../../src/scenes/keypad/AmountReadout';
import { HOME } from '../../src/stage/layout';
import { space } from '../../src/theme';
import { changing, glyph, touched } from './glyphs';
import { press } from './shots';
import type { Shot, Step } from './shots';

const [DOLLAR] = DEMO_ASSETS;
/** As many decimals and as long a name as the figures have to share a line with. */
const EIGHT: AssetUnit = { ...DOLLAR, decimals: 8 };
const LONG: AssetUnit = { ...DOLLAR, ticker: 'WMWMWMWMWMWMWMWM' };
const LONG_EIGHT: AssetUnit = { ...LONG, decimals: 8 };
/** All that is known of an asset until a module says what it is called. */
const NAMELESS: AssetUnit = {
  ...DOLLAR,
  name: null,
  ticker: null,
  decimals: null,
  source: null,
};
/** The most units an asset can have, 20 digits of them. */
const MOST = '18446744073709551615';

const of = (
  units: string | null,
  unit: AssetAmount['unit'] = DOLLAR,
): AssetAmount => ({ unit, units });

type Draw = (read: WalletSnapshot) => ReactElement;

/** What `draw` makes of the demo wallet, once that has answered. */
function Demo({ draw }: { draw: Draw }) {
  const [read, setRead] = useState<WalletSnapshot | null>(null);
  useEffect(() => {
    let live = true;
    new DemoWalletClient({ unit: DOLLAR.assetId }).snapshot().then(snapshot => {
      if (live) setRead(snapshot);
    });
    return () => {
      live = false;
    };
  }, []);
  return read && draw(read);
}

const demo = (name: string, draw: Draw) =>
  glyph(name, () => <Demo draw={draw} />);

/** What the demo wallet holds of its asset. */
const held = ({ assetBalance }: WalletSnapshot) =>
  of(assetBalance?.totalUnits ?? null);

/** `total` over how much of it can be sent, stacked as Home stacks them. */
function Balance({
  total,
  available = total,
  masked,
  stale,
}: {
  total: Amount;
  available?: Amount;
  masked?: boolean;
  stale?: boolean;
}) {
  const look = { unit: 'sats', symbol: true, masked, stale } as const;
  return (
    <View style={styles.balance}>
      <Odometer sats={total} variant="hero" {...look} />
      <View style={styles.vessel}>
        <Vessel
          availableSats={available}
          pendingSats={0}
          totalSats={total}
          {...look}
        />
      </View>
    </View>
  );
}

/** The balance as `looks` have it, in turn. */
const balances = (
  name: string,
  ...looks: Array<(read: WalletSnapshot) => ComponentProps<typeof Balance>>
) =>
  changing(name, () =>
    looks.map(look => <Demo draw={read => <Balance {...look(read)} />} />),
  );

const VARIANTS: OdometerVariant[] = ['amount', 'amountDetail', 'line', 'row'];
const TOUCH = { nativeEvent: { pageX: 0, pageY: 0 } };

const wallets: Shot[] = [
  balances('asset wallet', read => ({ total: held(read) })),
  balances('asset wallet, hidden', read => ({
    total: held(read),
    masked: true,
  })),
  balances('asset wallet, stale', read => ({ total: held(read), stale: true })),
  balances('asset wallet, the longest amount', () => ({
    total: of(MOST, EIGHT),
  })),
  balances('asset wallet, a long ticker', read => ({
    total: { ...held(read), unit: LONG },
  })),
  balances('asset wallet, the longest amount and a long ticker', () => ({
    total: of(MOST, LONG_EIGHT),
  })),
  balances('asset wallet, an asset without a name', read => ({
    total: { ...held(read), unit: NAMELESS },
  })),
  balances('asset wallet, the longest amount without a name', () => ({
    total: of(MOST, NAMELESS),
  })),
  balances('asset wallet, part of it held back', read => ({
    total: held(read),
    available: of('45000'),
  })),
  balances('asset wallet, not known yet', () => ({ total: of(null) })),
  balances(
    'asset wallet, hiding and showing',
    read => ({ total: held(read) }),
    read => ({ total: held(read), masked: true }),
    read => ({ total: held(read) }),
  ),
  // Through both halves of a roll, a small change of a long amount, and away.
  balances(
    'asset wallet, rolling',
    ...['174580', MOST, '18446744073709551516', '9999999999', '0'].map(
      units => () => ({ total: of(units, EIGHT) }),
    ),
  ),
  balances(
    'asset wallet, switching from bitcoin and back',
    () => ({ total: 250_000 }),
    read => ({ total: held(read) }),
    () => ({ total: 250_000 }),
  ),
  ...VARIANTS.map(variant =>
    demo(`odometer in an asset, ${variant}`, read => (
      <Odometer sats={held(read)} unit="sats" variant={variant} sign="+" />
    )),
  ),
  ...VARIANTS.map(variant =>
    glyph(`odometer in an asset, ${variant}, the longest amount`, () => (
      <Odometer
        sats={of(MOST, LONG_EIGHT)}
        unit="sats"
        variant={variant}
        sign="+"
      />
    )),
  ),
  touched('vessel in an asset, opened by a tap', () => {
    const [available, pending, total] = ['45000', '4580', '174580'].map(units =>
      of(units),
    );
    const label = copy.home.split(available, pending, of('125000'));
    return {
      view: (
        <View style={styles.vessel}>
          <Vessel
            availableSats={available}
            pendingSats={pending}
            totalSats={total}
            unit="sats"
          />
        </View>
      ),
      steps: [
        drive => drive.fire(label, 'onResponderGrant', TOUCH),
        drive => drive.fire(label, 'onResponderRelease', TOUCH),
      ],
    };
  }),
];

// The keypad.

/** An amount of `asset`, entered from `start` on. */
function Entry({ asset, start = '' }: { asset: AssetUnit; start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <View style={styles.entry}>
      <AmountReadout
        accessibilityLabel={copy.amount.fieldIn(asset)}
        value={value}
        onChangeText={setValue}
        asset={asset}
      />
    </View>
  );
}

/** Keys `text` in, one key a step. */
const keyed = (text: string): Step[] =>
  [...text].map(key =>
    press(key === '.' ? copy.amount.point : copy.keypad.digits[Number(key)]),
  );

const keypads: Shot[] = [
  // Its point can be pressed until there is one.
  touched('keypad for an asset, before its point', () => ({
    view: <Entry asset={DOLLAR} />,
    steps: keyed('12'),
  })),
  touched('keypad for an asset, with a point', () => ({
    view: <Entry asset={DOLLAR} />,
    steps: keyed('12.5'),
  })),
  // The third decimal is one too many.
  touched('keypad for an asset, a key refused', () => ({
    view: <Entry asset={DOLLAR} start="1234.56" />,
    steps: keyed('7'),
  })),
  touched('keypad for an asset, the longest amount', () => ({
    view: <Entry asset={LONG_EIGHT} start="184467440737.0955161" />,
    steps: keyed('5'),
  })),
  glyph('keypad for an asset in whole units', () => (
    <Entry asset={DEMO_ASSETS[1]} start="1708" />
  )),
];

// Activity.

/** The three rows that say how the demo wallet came by what it holds. */
function Rows({
  read,
  hidden = false,
  unit = DOLLAR,
  units,
}: {
  read: WalletSnapshot;
  hidden?: boolean;
  /** What the rows are in, and how much each moved, in place of its own. */
  unit?: AssetUnit;
  units?: string;
}) {
  const own = read.activity.slice(0, 3).map(item => ({
    item,
    amounts: amountsOf(item),
  }));
  return (
    <View style={styles.rows}>
      {own.map(({ item, amounts }) => (
        <ActivityRow
          key={item.id}
          item={item}
          {...amounts}
          {...(units ? { amount: of(units, unit) } : null)}
          onPress={() => {}}
          hidden={hidden}
          symbol
        />
      ))}
    </View>
  );
}

const activities: Shot[] = [
  demo('activity in an asset, with a switch', read => <Rows read={read} />),
  demo('activity in an asset, hidden', read => <Rows read={read} hidden />),
  demo('activity in an asset, the longest amounts', read => (
    <Rows read={read} unit={LONG_EIGHT} units={MOST} />
  )),
];

export const ASSETS: Shot[] = [...wallets, ...keypads, ...activities];

const styles = StyleSheet.create({
  balance: { alignSelf: 'stretch', alignItems: 'center', gap: HOME.gap },
  vessel: { alignSelf: 'stretch', paddingHorizontal: HOME.vesselInset },
  entry: { alignSelf: 'stretch', height: 440, paddingBottom: space.lg },
  rows: { alignSelf: 'stretch' },
});
