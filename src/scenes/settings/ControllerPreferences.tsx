import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Glyph } from '../../design/glyphs';
import { AppLockRow } from '../../screens/Settings';
import type { useControllerReceiptAlerts } from '../../services/controllerReceiptAlerts';
import { space } from '../../theme';
import { GroupHeader, ROW_GLYPH, ToggleRow } from './hub';
import {
  accentFor,
  Line,
  Note,
  Section,
  SettingsNetwork,
  testNetwork,
  useGlyphSize,
} from './ui';

export function ControllerPreferences({
  name,
  network,
  canSpend,
  available,
  supportsDetails,
  alerts,
  children,
}: React.PropsWithChildren<{
  name: string;
  network: string;
  canSpend?: boolean;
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
                ? 'Checking access…'
                : canSpend
                ? 'Send and receive'
                : 'View and receive'
            }
          />
        </Section>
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
              ? 'Checking notification support on Umbrel…'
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

const styles = StyleSheet.create({ actions: { gap: space.sm } });
