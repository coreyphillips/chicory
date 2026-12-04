import React from 'react';
import { Button } from '../../components/ui';
import type { useControllerReceiptAlerts } from '../../services/controllerReceiptAlerts';
import { AppLockRow } from '../../screens/Settings';
import { Message } from './WalletLocation';

export function ControllerPreferences({
  name,
  network,
  canSpend,
  available,
  alerts,
  children,
}: React.PropsWithChildren<{
  name: string;
  network: string;
  canSpend: boolean;
  available: boolean;
  alerts: ReturnType<typeof useControllerReceiptAlerts>;
}>) {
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
      {alerts.error ? <Message>{alerts.error}</Message> : null}
      {children}
    </>
  );
}
