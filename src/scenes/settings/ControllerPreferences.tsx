import React, { useCallback, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { copy } from '../../design/copy';
import { Glyph } from '../../design/glyphs';
import { isShut } from '../../holding';
import { AppLockRow } from '../../screens/Settings';
import type { useControllerReceiptAlerts } from '../../services/controllerReceiptAlerts';
import { space } from '../../theme';
import type { Switching } from '../../useSwitch';
import { useSettingsHost } from './host';
import { DisclosureRow, GroupHeader, ROW_GLYPH, ToggleRow } from './hub';
import { nextOpen, saysUnit, unitWords } from './hubModel';
import type { HubRow } from './hubModel';
import { Assets } from './AssetSheet';
import type { AssetOptions } from './AssetSheet';
import { SwitchPanel } from './SwitchPanel';
import { UnitPanel } from './UnitPanel';
import type { UnitPanelProps } from './UnitPanel';
import {
  accentFor,
  Line,
  Note,
  Section,
  SettingsNetwork,
  testNetwork,
  useGlyphSize,
} from './ui';

/** What a paired wallet holds, as the row of Settings that says and changes it. */
function HoldsRow({
  switching,
  ...wallet
}: UnitPanelProps & { switching?: Switching }) {
  const { asked = null } = useSettingsHost();
  const [open, setOpen] = useState<HubRow | null>(asked);
  const toggle = useCallback(
    (id: HubRow) => setOpen(at => nextOpen(at, id)),
    [],
  );
  const { words, look, attention, said } = unitWords(wallet.snapshot);
  return (
    <DisclosureRow
      id="unit"
      edge="only"
      step={1}
      glyph="swap"
      label={copy.settings.holds.heading}
      value={words}
      look={look}
      attention={attention}
      said={said}
      pip={attention}
      open={open === 'unit'}
      onToggle={toggle}
    >
      {open !== 'unit' ? null : switching ? (
        <SwitchPanel {...wallet} switching={switching} />
      ) : (
        <UnitPanel {...wallet} />
      )}
    </DisclosureRow>
  );
}

export function ControllerPreferences({
  name,
  network,
  wallet,
  switching,
  assetOptions,
  canSpend,
  problem,
  available,
  supportsDetails,
  alerts,
  children,
}: React.PropsWithChildren<{
  name: string;
  network: string;
  /** What the wallet last said it holds, once it has. */
  wallet?: UnitPanelProps;
  /** Its switch between bitcoin and an asset, where it can hold one. */
  switching?: Switching;
  assetOptions?: AssetOptions;
  canSpend?: boolean;
  /** Why the wallet has not said what this phone may do, once that is known. */
  problem?: string;
  available?: boolean;
  supportsDetails: boolean;
  alerts: ReturnType<typeof useControllerReceiptAlerts>;
}>) {
  const { accent } = accentFor(testNetwork(network));
  const glyphSize = useGlyphSize(ROW_GLYPH);
  const android = Platform.OS === 'android';
  const showPreviewSwitch =
    android && alerts.enabled && (supportsDetails || alerts.showDetails);
  const busy = alerts.busy || alerts.changingDetails;
  return (
    <SettingsNetwork network={network}>
      <View>
        <Section title={name} glyph="wallet">
          <Line label="Wallet location" value={'Umbrel · ' + network} />
          <Line
            label="Phone access"
            value={
              canSpend === undefined
                ? problem || 'Checking access…'
                : canSpend
                ? 'Send and receive'
                : wallet && isShut(wallet.snapshot)
                ? 'View only'
                : 'View and receive'
            }
          />
        </Section>
        {assetOptions ? (
          <Assets options={assetOptions} />
        ) : wallet && (switching || saysUnit(wallet.snapshot)) ? (
          <>
            <GroupHeader title={copy.settings.wallet.heading} step={1} />
            <HoldsRow {...wallet} switching={switching} />
            {switching ? (
              <View style={styles.under}>
                <Note tone="warning">{copy.settings.holds.atRisk}</Note>
              </View>
            ) : null}
          </>
        ) : null}
        <GroupHeader title="This phone" step={1} />
        <AppLockRow edge="only" step={2} />
        <GroupHeader title="Notifications" step={3} />
        {available || alerts.enabled ? (
          <ToggleRow
            edge={showPreviewSwitch ? 'first' : 'only'}
            step={4}
            glyph={<Glyph name="inflow" size={glyphSize} color={accent} />}
            label={
              alerts.enabled
                ? 'Incoming payment notifications'
                : 'Enable incoming payment notifications'
            }
            accessibilityLabel="Incoming payment notifications"
            value={alerts.enabled}
            disabled={busy}
            onValueChange={() => alerts.toggle()}
          />
        ) : (
          <Note>
            {available === undefined
              ? problem || 'Checking notification support on Umbrel…'
              : android
              ? 'In Chicory on Umbrel, open Settings, then Paired phones to set up Android payment notifications.'
              : 'Configure an iPhone notification provider on Umbrel to receive payment alerts.'}
          </Note>
        )}
        {showPreviewSwitch && (
          <ToggleRow
            edge="last"
            step={5}
            glyph={
              <Glyph
                name={alerts.showDetails ? 'eye' : 'eyeOff'}
                size={glyphSize}
                color={accent}
              />
            }
            label="Show payment details in notifications"
            accessibilityLabel="Show payment details in notifications"
            value={alerts.showDetails}
            disabled={busy}
            onValueChange={alerts.setShowDetails}
          />
        )}
        {alerts.error ? (
          <Note tone="error">{alerts.error}</Note>
        ) : (
          alerts.enabled && (
            <Note tone={alerts.ready ? 'success' : 'pending'}>
              {alerts.ready
                ? 'Umbrel confirmed notifications for this phone.'
                : 'Finishing setup. Keep Chicory open until Umbrel confirms.'}
            </Note>
          )
        )}
        {android && alerts.enabled && available && !supportsDetails && (
          <Note>
            Update Chicory on Umbrel to show amounts and payment types in
            notifications.
          </Note>
        )}
        {children && (
          <>
            <GroupHeader title="Wallet connection" step={6} />
            <View style={styles.actions}>{children}</View>
          </>
        )}
      </View>
    </SettingsNetwork>
  );
}

const styles = StyleSheet.create({
  actions: { gap: space.sm },
  under: { marginTop: space.sm },
});
