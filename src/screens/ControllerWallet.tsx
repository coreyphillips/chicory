import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { WhisperProvider } from '../glyphs/Whisper';
import { Button } from '../components/ui';
import { WalletLocationContext } from '../components/WalletLocationContext';
import { WalletNotesProvider } from '../scenes/activity/WalletNotes';
import { useAppActive } from '../scenes/home/useAppActive';
import { controllerNotes } from '../services/controllerNotes';
import { createControllerTransport } from '../services/controllerTransport';
import type { ControllerProfile } from '../services/controllerSelection';
import {
  controllerScope,
  controllerStatus,
  controllerWallet,
} from '../services/controllerWallet';
import type {
  ControllerStatus,
  ControllerTransport,
} from '../services/controllerWallet';
import {
  forgetControllerAlerts,
  useControllerReceiptAlerts,
} from '../services/controllerReceiptAlerts';
import type { ReceiptSubscription } from '../services/controllerReceiptAlerts';
import { usePaymentLinks } from '../services/links';
import { Canvas, useCanvasView } from '../stage/Canvas';
import { useBackHandler } from '../stage/useBackHandler';
import {
  openLink,
  StageProvider,
  useStage,
  useStageStore,
} from '../stage/StageContext';
import { useStale } from '../stage/Stage';
import { colors } from '../theme';
import { ControllerPreferences } from '../scenes/settings/ControllerPreferences';
import {
  ControllerPage,
  Message,
  problem,
} from '../scenes/settings/WalletLocation';

interface Props {
  profile: ControllerProfile;
  choose: () => void;
  forget: () => Promise<void>;
}

export function ControllerWallet(props: Props) {
  const stage = useStageStore();
  const [transport, setTransport] = useState<ControllerTransport>();
  useEffect(() => {
    const connection = createControllerTransport(props.profile);
    setTransport(connection);
    return () => {
      connection.close().catch(() => {});
    };
  }, [props.profile]);
  return (
    <StageProvider value={stage}>
      <WhisperProvider>
        {transport ? <RemoteCanvas {...props} transport={transport} /> : null}
      </WhisperProvider>
    </StageProvider>
  );
}

const unavailable = async (): Promise<never> => {
  throw new Error('Manage this wallet on Umbrel.');
};

function RemoteCanvas({
  profile,
  transport,
  choose,
  forget,
}: Props & { transport: ControllerTransport }) {
  const stage = useStage();
  const { dispatch, responders, state } = stage;
  const view = useCanvasView();
  const active = useAppActive();
  const [status, setStatus] = useState<ControllerStatus>();
  const [snapshot, setSnapshot] = useState<WalletSnapshot>();
  const [lastRead, setLastRead] = useState<number>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState('');
  const spend = useRef(false);
  const client = useMemo(
    () => controllerWallet(profile, transport, () => spend.current),
    [profile, transport],
  );
  const read = useRef<(manual?: boolean) => Promise<void>>(async () => {});
  const refresh = useCallback(() => read.current(), []);
  const manualRefresh = useCallback(() => read.current(true), []);
  const [resuming, setResuming] = useState(true);
  const stale = useStale(lastRead);
  useBackHandler(snapshot ? 'wallet' : 'offline');

  useEffect(() => {
    setRefreshing(false);
    if (!active) {
      spend.current = false;
      setResuming(true);
      return;
    }
    let current = true;
    let pending: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    async function update() {
      try {
        const grant = await controllerStatus(profile, transport, abort.signal);
        if (!current) return;
        if (grant.state !== 'approved')
          throw Object.assign(
            new Error('Approve this phone in Chicory on Umbrel.'),
            { code: 'DEVICE_NOT_PAIRED' },
          );
        // Measure the live request on the phone so host clock skew cannot disable it.
        const requestedAt = Date.now();
        const next = await client.snapshot();
        if (!current) return;
        setStatus(grant);
        setSnapshot(next);
        setLastRead(requestedAt);
        setError('');
      } catch (e) {
        if (!current) return;
        spend.current = false;
        if (
          [
            'DEVICE_NOT_PAIRED',
            'WALLET_SCOPE_MISMATCH',
            'SCOPE_MISMATCH',
          ].includes((e as { code?: string })?.code || '')
        ) {
          setStatus(undefined);
          setSnapshot(undefined);
        }
        setError(problem(e));
      } finally {
        if (current) {
          setRefreshing(false);
          setResuming(false);
        }
      }
    }
    function poll(manual = false) {
      // A pull may join a background read already in progress.
      if (manual) setRefreshing(true);
      if (pending) return pending;
      clearTimeout(timer);
      pending = update().finally(() => {
        pending = undefined;
        if (current) timer = setTimeout(poll, 10000);
      });
      return pending;
    }
    read.current = poll;
    poll();
    return () => {
      current = false;
      abort.abort();
      clearTimeout(timer);
      read.current = async () => {};
    };
  }, [profile, active, client, transport]);

  const live = active && !resuming && !stale && !error && !!snapshot;
  spend.current = live && status?.permissions?.spend === true;
  const scope = controllerScope(profile);
  const notes = useMemo(() => controllerNotes(profile), [profile]);
  useEffect(() => notes.close, [notes]);
  const sendSubscription = useCallback(
    async (subscription: ReceiptSubscription | null) => {
      await transport.request({
        op: 'notifications',
        walletId: profile.walletId,
        network: profile.network,
        subscription,
      });
    },
    [profile, transport],
  );
  const onOpenActivity = useCallback(() => {
    dispatch({ type: 'receipt' });
    refresh();
  }, [dispatch, refresh]);
  const alerts = useControllerReceiptAlerts({
    scope: status?.state === 'approved' ? scope : null,
    vapidKey: status?.notifications?.vapidPublicKey,
    send: sendSubscription,
    onOpenActivity,
  });
  const link = useCallback(
    (request: string, source?: 'tap') =>
      openLink({ dispatch, responders }, request, source),
    [dispatch, responders],
  );
  usePaymentLinks(live && !!status?.permissions?.spend, link);
  const available =
    Platform.OS === 'ios'
      ? status?.notifications?.apns
      : status?.notifications?.unifiedpush &&
        !!status.notifications.vapidPublicKey;

  async function remove(remote: boolean) {
    if (forgetting) return;
    setForgetError('');
    setForgetting(true);
    try {
      if (remote)
        await transport.request({
          op: 'forget',
          walletId: profile.walletId,
          network: profile.network,
        });
      await forgetControllerAlerts(scope);
      notes.erase();
      await forget();
    } catch (e) {
      setForgetError(problem(e));
    } finally {
      setForgetting(false);
    }
  }
  function confirmRemoval() {
    Alert.alert(
      'Forget this pairing?',
      'Forgetting removes this pairing and its private payment notes from this phone. If Umbrel is offline, revoke this phone on Umbrel when available.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Forget on phone',
          onPress: () => {
            remove(false);
          },
        },
        {
          text: 'Revoke on Umbrel',
          style: 'destructive',
          onPress: () => {
            remove(true);
          },
        },
      ],
    );
  }
  const locationControls = (
    <>
      <Button
        label="Use wallet on this phone"
        secondary
        onPress={choose}
        disabled={forgetting}
      />
      <Button
        label="Forget pairing"
        variant="ghost"
        onPress={confirmRemoval}
        busy={forgetting}
      />
      {forgetError ? <Message>{forgetError}</Message> : null}
    </>
  );
  if (!snapshot)
    return (
      <ControllerPage title={profile.name}>
        <Message>{'Umbrel · ' + profile.network}</Message>
        {error ? (
          <>
            <Message>{error}</Message>
            <Button
              label="Reconnect"
              busy={refreshing}
              onPress={manualRefresh}
            />
          </>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
        {locationControls}
      </ControllerPage>
    );
  return (
    <WalletLocationContext.Provider
      value={{
        choose,
        settings: (
          <ControllerPreferences
            name={status?.name || profile.name}
            network={profile.network}
            canSpend={!!status?.permissions?.spend}
            available={!!available}
            supportsDetails={status?.notifications?.receiptDetails === true}
            alerts={alerts}
          >
            {locationControls}
          </ControllerPreferences>
        ),
        readOnly: !status?.permissions?.spend,
        label: error
          ? 'Umbrel offline'
          : status?.permissions?.spend
          ? 'Umbrel'
          : 'Umbrel · View and receive',
      }}
    >
      <View style={styles.flex}>
        <WalletNotesProvider
          wallet={{ network: profile.network, id: scope }}
          open={notes.open}
          activity={snapshot.activity}
        >
          <Canvas
            scene={state.scene}
            overlay={state.overlay}
            client={client}
            snapshot={snapshot}
            view={view}
            stale={!live}
            backup={null}
            session={{
              error,
              switchError: '',
              connecting: false,
              refreshing,
              refresh,
              manualRefresh,
              disconnect: unavailable,
              switchNetwork: unavailable,
              eraseDevice: unavailable,
            }}
          />
        </WalletNotesProvider>
        {!active && <View style={styles.cover} accessibilityLabel="Chicory" />}
      </View>
    </WalletLocationContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: colors.background },
});
