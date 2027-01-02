import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { WhisperProvider } from '../glyphs/Whisper';
import { Button } from '../components/ui';
import { copy } from '../design/copy';
import { WalletLocationContext } from '../components/WalletLocationContext';
import type { PairedRow } from '../components/WalletLocationContext';
import { clearSwap } from '../services/pendingSwap';
import { closedBy, isShut } from '../holding';
import { WalletNotesProvider } from '../scenes/activity/WalletNotes';
import { useOverdue } from '../scenes/home/signals';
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
import { useSwitch } from '../useSwitch';
import { OpeningWallet } from '../scenes/phases/Loading';
import { Opening } from '../scenes/phases/Opening';
import {
  clearControllerSnapshot,
  loadControllerSnapshot,
  saveControllerSnapshot,
} from '../services/controllerSnapshot';
import { ControllerPreferences } from '../scenes/settings/ControllerPreferences';
import { HubItem } from '../scenes/settings/hub';
import { Link, Note } from '../scenes/settings/ui';
import {
  ControllerPage,
  Message,
  problem,
} from '../scenes/settings/WalletLocation';

interface Props {
  profile: ControllerProfile;
  choose: () => void;
  forget: () => Promise<void>;
  /** Pairs another wallet, over this one. */
  scan: () => void;
  /** The wallets this phone is paired with, this one among them. */
  pairings: readonly PairedRow[];
  pairingOpen: boolean;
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
        {transport ? (
          <RemoteCanvas {...props} transport={transport} />
        ) : (
          <Opening network={props.profile.network} />
        )}
      </WhisperProvider>
    </StageProvider>
  );
}

/**
 * How long a payment link waits for the wallet to answer where its kept view
 * says that it cannot send, which may have passed since.
 */
export const LINK_WAIT_MS = 5_000;

const unavailable = async (): Promise<never> => {
  throw new Error('Manage this wallet on Umbrel.');
};

function RemoteCanvas({
  profile,
  transport,
  choose,
  forget,
  scan,
  pairings,
  pairingOpen,
}: Props & { transport: ControllerTransport }) {
  const stage = useStage();
  const { dispatch, responders, state } = stage;
  const view = useCanvasView();
  const active = useAppActive();
  const [status, setStatus] = useState<ControllerStatus>();
  const [latest, setSnapshot] = useState<WalletSnapshot>();
  const [lastRead, setLastRead] = useState<number>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState('');
  const spend = useRef(false);
  const balances = useRef(false);
  const client = useMemo(
    () =>
      controllerWallet(
        profile,
        transport,
        () => spend.current,
        () => balances.current,
        setSnapshot,
      ),
    [profile, transport],
  );
  const read = useRef<
    (manual?: boolean, afterWrite?: boolean) => Promise<void>
  >(async () => {});
  const refresh = useCallback(() => read.current(), []);
  const confirmSelection = useCallback(
    async (unit: string) => {
      const before = client.assetState;
      await read.current(false, true);
      if (client.assetState === before || client.assetState?.selected !== unit)
        throw new Error('Check your selected balance.');
    },
    [client],
  );
  const manualRefresh = useCallback(() => read.current(true), []);
  const [resuming, setResuming] = useState(true);
  const stale = useStale(lastRead);
  const cacheBlocked = useRef(false);
  /** The wallet said that it does not know this phone, and nothing since. */
  const refused = useRef(false);
  const restored = useRef(false);
  const removing = useRef(false);
  const live =
    active &&
    !resuming &&
    !stale &&
    !error &&
    lastRead !== undefined &&
    !!latest;
  spend.current = live && !forgetting && status?.permissions?.spend === true;
  const save = useCallback(
    async (wallet: WalletSnapshot) => {
      if (cacheBlocked.current || removing.current) return;
      await saveControllerSnapshot(profile, wallet);
    },
    [profile],
  );
  const {
    wallet: snapshot,
    switching,
    toKeep,
    resume,
  } = useSwitch({
    client,
    snapshot: latest,
    live,
    maySpend: status?.permissions?.spend === true && !forgetting,
    refresh,
    save,
  });
  useBackHandler(
    snapshot || state.scene.name === 'settings' ? 'wallet' : 'offline',
  );

  useEffect(() => {
    if (!active || cacheBlocked.current || restored.current) return;
    let current = true;
    loadControllerSnapshot(profile)
      .then(cached => {
        if (!current) return;
        restored.current = true;
        if (cached && !cacheBlocked.current) {
          resume(cached);
          setSnapshot(previous => previous ?? cached);
        }
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [active, profile, resume]);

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
        if (!current || removing.current) return;
        if (grant.state !== 'approved')
          throw Object.assign(
            new Error('Approve this phone in Chicory on Umbrel.'),
            { code: 'DEVICE_NOT_PAIRED' },
          );
        if (!grant.permissions?.spend) spend.current = false;
        balances.current = grant.assetBalances === true;
        setStatus(grant);
        refused.current = false;
        // Measure the live request on the phone so host clock skew cannot disable it.
        const requestedAt = Date.now();
        const next = await client.snapshot(abort.signal);
        if (!current || removing.current) return;
        cacheBlocked.current = false;
        setSnapshot(next);
        saveControllerSnapshot(profile, toKeep(next))?.catch(() => {});
        setLastRead(requestedAt);
        setError('');
      } catch (e) {
        if (!current || removing.current) return;
        spend.current = false;
        const refusal = [
          'DEVICE_NOT_PAIRED',
          'WALLET_SCOPE_MISMATCH',
          'SCOPE_MISMATCH',
        ].includes((e as { code?: string })?.code || '');
        if (refusal) {
          balances.current = false;
          refused.current = true;
          cacheBlocked.current = true;
          clearControllerSnapshot(profile).catch(() => {});
          setLastRead(undefined);
          setStatus(undefined);
          setSnapshot(undefined);
        }
        // An Umbrel stops listening when its last phone is gone, so the reason
        // it gave stands over one that it cannot be reached.
        if (refusal || !refused.current) setError(problem(e));
      } finally {
        if (current) {
          setRefreshing(false);
          setResuming(false);
        }
      }
    }
    function poll(manual = false, afterWrite = false): Promise<void> {
      // A pull may join a background read already in progress.
      if (manual) setRefreshing(true);
      if (pending)
        return afterWrite
          ? pending.then(() => (current ? poll() : undefined))
          : pending;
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
      balances.current = false;
      spend.current = false;
      abort.abort();
      clearTimeout(timer);
      read.current = async () => {};
    };
  }, [profile, active, client, toKeep, transport]);

  const scope = controllerScope(profile);
  const swapScope = [scope, profile.notes?.file ?? ''].join(':');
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
  const closed = !!snapshot && closedBy(snapshot, 'send') !== null;
  const late = useOverdue(active && closed && !live, LINK_WAIT_MS);
  const pays = live && !!status?.permissions?.spend;
  // One that brings the app to the front finds the wallet still to be read.
  usePaymentLinks(
    !pairingOpen && (pays || late || (live && closed)),
    link,
    !pairingOpen,
  );
  const available =
    Platform.OS === 'ios'
      ? status?.notifications?.apns
      : status?.notifications?.unifiedpush &&
        !!status.notifications.vapidPublicKey;

  async function remove(remote: boolean) {
    if (removing.current) return;
    removing.current = true;
    spend.current = false;
    setForgetError('');
    setForgetting(true);
    try {
      if (remote)
        await transport.request({
          op: 'forget',
          walletId: profile.walletId,
          network: profile.network,
        });
      cacheBlocked.current = true;
      await clearControllerSnapshot(profile);
      await clearSwap(swapScope);
      await forgetControllerAlerts(scope);
      notes.erase();
      await forget();
    } catch (e) {
      setForgetError(problem(e));
    } finally {
      removing.current = false;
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
  const others = pairings.filter(row => row.scope !== scope);
  const locationControls = (
    <>
      <View>
        <HubItem edge="first" step={7}>
          <Link
            label="Use wallet on this phone"
            glyph="wallet"
            tone="steam"
            onPress={choose}
            disabled={forgetting}
          />
        </HubItem>
        {others.map(({ scope: other, label, open }) => (
          <HubItem key={other} edge="middle" step={8}>
            <Link
              label={label}
              glyph="wallet"
              tone="steam"
              inset
              onPress={open}
              disabled={forgetting}
            />
          </HubItem>
        ))}
        <HubItem edge="middle" step={8}>
          <Link
            label={copy.settings.scanUmbrel}
            glyph="qr"
            tone="steam"
            inset
            onPress={scan}
            disabled={forgetting}
          />
        </HubItem>
        <HubItem edge="last" step={8}>
          <Link
            label="Forget pairing"
            glyph="unplug"
            tone="radish"
            onPress={confirmRemoval}
            busy={forgetting}
          />
        </HubItem>
      </View>
      {forgetError ? <Note tone="error">{forgetError}</Note> : null}
    </>
  );
  const settings = (
    <ControllerPreferences
      name={status?.name || profile.name}
      network={profile.network}
      wallet={
        snapshot && {
          snapshot,
          hidden: view.hidden,
          unit: view.unit,
          symbol: view.symbol,
        }
      }
      assetOptions={
        live && snapshot && client.assetState?.available && client.pairedAssets
          ? {
              api: client.pairedAssets,
              data: client.assetState,
              sats: snapshot.balance.totalSats,
              canSpend: pays,
              hidden: view.hidden,
              refresh,
              scope: swapScope,
              confirmSelection,
            }
          : undefined
      }
      switching={switching}
      canSpend={status?.permissions?.spend}
      problem={status ? undefined : error}
      available={status?.state === 'approved' ? !!available : undefined}
      supportsDetails={status?.notifications?.receiptDetails === true}
      alerts={alerts}
    >
      {locationControls}
    </ControllerPreferences>
  );
  if (!snapshot) {
    if (!active)
      return <View style={styles.cover} accessibilityLabel="Chicory" />;
    if (state.scene.name === 'settings') {
      return (
        <ControllerPage title={copy.settings.title}>
          {settings}
          <Button label="Close" secondary onPress={stage.actions.back} />
        </ControllerPage>
      );
    }
    if (!error)
      return (
        <OpeningWallet
          name={profile.name}
          network={profile.network}
          onSettings={stage.actions.openSettings}
        />
      );
    return (
      <ControllerPage title={profile.name}>
        <Message>{error}</Message>
        <Button label="Reconnect" busy={refreshing} onPress={manualRefresh} />
        <Button
          label="Settings"
          secondary
          onPress={stage.actions.openSettings}
        />
      </ControllerPage>
    );
  }
  // One of several says which it is, in the words of its row in Settings.
  const own = others.length
    ? pairings.find(row => row.scope === scope)?.name
    : undefined;
  const name = own ?? 'Umbrel';
  return (
    <WalletLocationContext.Provider
      value={{
        choose,
        settings,
        readOnly: !status?.permissions?.spend,
        name,
        several: !!own,
        label: error
          ? `${name} offline`
          : !status
          ? `Connecting to ${name}`
          : status.permissions?.spend
          ? name
          : `${name} · ${isShut(snapshot) ? 'View only' : 'View and receive'}`,
      }}
    >
      <View style={styles.flex}>
        <View
          style={styles.flex}
          accessibilityElementsHidden={!active}
          importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
        >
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
                connecting: !lastRead && !error,
                resuming: resuming && !error,
                refreshing,
                refresh,
                manualRefresh,
                disconnect: unavailable,
                switchNetwork: unavailable,
                eraseDevice: unavailable,
              }}
            />
          </WalletNotesProvider>
        </View>
        {!active && <View style={styles.cover} accessibilityLabel="Chicory" />}
      </View>
    </WalletLocationContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: colors.background },
});
