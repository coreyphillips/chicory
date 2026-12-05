import React from 'react';
import { Platform } from 'react-native';
import { Glyph } from '../../design/glyphs';
import { ROW_GLYPH, ToggleRow } from './hub';
import { useAccent, useGlyphSize } from './ui';
import { Button } from '../../components/ui';
import type { useControllerReceiptAlerts } from '../../services/controllerReceiptAlerts';
import { AppLockRow } from '../../screens/Settings';
import { Message } from './WalletLocation';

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
  canSpend: boolean;
  available: boolean;
  supportsDetails: boolean;
  alerts: ReturnType<typeof useControllerReceiptAlerts>;
}>) {
  const { accent } = useAccent();
  const glyphSize = useGlyphSize(ROW_GLYPH);
  return (
    <>
      <Message>{name + ' on Umbrel · ' + network}</Message>
      <Message>
        {canSpend
          ? 'This phone can send and receive payments.'
          : 'This phone can view activity and receive payments. Enable spending on Umbrel to send.'}
      </Message>
      <Message>
        Manage recovery, primaries and channels in Chicory on Umbrel.
      </Message>
      <AppLockRow edge="only" step={0} />
      {available || alerts.enabled ? (
        <Button
          secondary
          busy={alerts.busy}
          disabled={alerts.changingDetails}
          label={
            alerts.enabled
              ? 'Turn off incoming payment notifications'
              : 'Enable incoming payment notifications'
          }
          onPress={() => {
            alerts.toggle();
          }}
        />
      ) : (
        <Message>
          Incoming payment notifications need a push provider on Umbrel.
        </Message>
      )}
      {alerts.enabled && !alerts.error && (
        <Message>
          {alerts.ready
            ? 'Umbrel confirmed notifications for this phone.'
            : 'Finishing setup. Keep Chicory open until Umbrel confirms.'}
        </Message>
      )}
      {Platform.OS === 'android' &&
        alerts.enabled &&
        (supportsDetails || alerts.showDetails) && (
          <ToggleRow
            edge="only"
            step={0}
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
            disabled={alerts.busy || alerts.changingDetails}
            onValueChange={alerts.setShowDetails}
          />
        )}
      {Platform.OS === 'android' &&
        alerts.enabled &&
        available &&
        !supportsDetails && (
          <Message>
            Update Chicory on Umbrel to show amounts and payment types in
            notifications.
          </Message>
        )}
      {alerts.error ? <Message>{alerts.error}</Message> : null}
      {children}
    </>
  );
}
