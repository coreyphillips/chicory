import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '../../components/ui';
import { WhisperProvider } from '../../glyphs/Whisper';
import { newControllerNotes } from '../../services/controllerNotes';
import { Scanner } from '../../components/Scanner';
import { LockScreen } from '../../scenes/phases/Locked';
import {
  createControllerTransport,
  generateControllerKey,
  parseControllerInvitation,
} from '../../services/controllerTransport';
import type { ControllerInvitation } from '../../services/controllerTransport';
import { controllerStatus } from '../../services/controllerWallet';
import {
  loadWalletLocation,
  saveWalletLocation,
} from '../../services/controllerSelection';
import type {
  ControllerProfile,
  WalletLocation,
} from '../../services/controllerSelection';
import { useAppLock } from '../../services/useAppLock';
import { colors, space, type } from '../../theme';

export const problem = (error: unknown) =>
  error instanceof Error ? error.message : 'Please try again.';

export function ControllerPage({
  title,
  children,
}: React.PropsWithChildren<{ title: string }>) {
  return (
    <SafeAreaView style={styles.page}>
      <ScrollView contentContainerStyle={styles.stack}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}
export function Message({ children }: React.PropsWithChildren) {
  return (
    <Text style={styles.body} accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

function Pairing({
  invite,
  deviceSecret,
  onCancel,
  onApproved,
}: {
  invite: ControllerInvitation;
  deviceSecret: string;
  onCancel: () => void;
  onApproved: (profile: ControllerProfile) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [profile] = useState<ControllerProfile>(() => ({
    host: invite.host,
    relay: invite.relay,
    addresses: invite.addresses,
    network: invite.network,
    walletId: invite.walletId,
    deviceSecret,
    name: 'Umbrel wallet',
  }));
  useEffect(() => {
    const abort = new AbortController();
    const transport = createControllerTransport(profile);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = setTimeout(() => {
      abort.abort();
      setError('This pairing code expired. Create a new one on Umbrel.');
    }, Math.min(2147483647, Math.max(0, invite.expires - Date.now())));
    async function check() {
      const grant = await controllerStatus(profile, transport, abort.signal);
      if (abort.signal.aborted) return;
      if (grant.state === 'approved') {
        clearTimeout(expiry);
        await onApproved({
          ...profile,
          name: grant.name || profile.name,
          notes: newControllerNotes(),
        });
      } else {
        timer = setTimeout(() => {
          check().catch(failed);
        }, 1500);
      }
    }
    function failed(e: unknown) {
      if (!abort.signal.aborted) setError(problem(e));
      clearTimeout(expiry);
    }
    async function claim() {
      const reply = await transport.request<{ pending: boolean; code: string }>(
        {
          op: 'claim',
          walletId: profile.walletId,
          network: profile.network,
          invite: invite.invite,
          label:
            Platform.OS === 'ios' ? 'Chicory on iPhone' : 'Chicory on Android',
        },
        abort.signal,
      );
      if (abort.signal.aborted) return;
      if (!reply?.pending || !/^\d{6}$/.test(reply.code))
        throw new Error('Umbrel did not return a confirmation code.');
      setCode(reply.code);
      await check();
    }
    claim().catch(failed);
    return () => {
      clearTimeout(expiry);
      clearTimeout(timer);
      abort.abort();
      transport.close().catch(() => {});
    };
  }, [invite, profile, onApproved]);
  return (
    <ControllerPage title="Pair with Umbrel">
      {error ? (
        <Message>{error}</Message>
      ) : (
        <>
          <Message>
            {code
              ? 'Compare this code with the one in Chicory on Umbrel. Approve this phone there if both match.'
              : 'Connecting to your Umbrel wallet...'}
          </Message>
          {code ? (
            <Text selectable style={styles.title}>
              {code}
            </Text>
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
          <Message>
            {profile.network} · {profile.walletId}
          </Message>
        </>
      )}
      <Button label={error ? 'Back' : 'Cancel'} secondary onPress={onCancel} />
    </ControllerPage>
  );
}

export function WalletLocationGate({
  phone,
  umbrel,
}: {
  phone: (
    choose: () => void,
    lock: ReturnType<typeof useAppLock>,
  ) => React.ReactNode;
  umbrel: (
    profile: ControllerProfile,
    choose: () => void,
    forget: () => Promise<void>,
  ) => React.ReactNode;
}) {
  const lock = useAppLock();
  const [saved, setSaved] = useState<WalletLocation | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [invite, setInvite] = useState<{
    invitation: ControllerInvitation;
    deviceSecret: string;
  }>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  useEffect(() => {
    if (lock.checking || lock.locked || saved) return;
    let active = true;
    loadWalletLocation()
      .then(location => {
        if (active) {
          setSaved(location);
          setError('');
        }
      })
      .catch(e => {
        if (active) setError(problem(e));
      });
    return () => {
      active = false;
    };
  }, [lock.checking, lock.locked, saved, reload]);

  const select = useCallback(async (value: WalletLocation) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await saveWalletLocation(value);
      setSaved(value);
      setChoosing(false);
      setInvite(undefined);
      setScanning(false);
      setError('');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, []);
  const approve = useCallback(
    (profile: ControllerProfile) => select({ mode: 'umbrel', profile }),
    [select],
  );
  const choose = useCallback(() => {
    setError('');
    setChoosing(true);
  }, []);
  const cancel = useCallback(() => {
    if (saving.current) return;
    setInvite(undefined);
    setScanning(false);
    setError('');
  }, []);
  useEffect(() => {
    if (!scanning && !invite) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel();
      return true;
    });
    return () => sub.remove();
  }, [scanning, invite, cancel]);
  useEffect(() => {
    if (lock.locked) cancel();
  }, [lock.locked, cancel]);
  if (!choosing && saved?.mode === 'phone') return <>{phone(choose, lock)}</>;
  if (lock.checking) return <View style={styles.page} />;
  if (lock.locked)
    return (
      <WhisperProvider>
        <View style={styles.page}>
          <LockScreen
            prompting={lock.prompting}
            error={lock.error}
            onUnlock={lock.prompt}
          />
        </View>
      </WhisperProvider>
    );
  if (!saved)
    return (
      <ControllerPage title="Opening Chicory">
        {error ? (
          <>
            <Message>{error}</Message>
            <Button label="Retry" onPress={() => setReload(x => x + 1)} />
          </>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </ControllerPage>
    );
  if (!choosing && saved.mode === 'umbrel' && saved.profile) {
    return (
      <>{umbrel(saved.profile, choose, () => select({ mode: 'choose' }))}</>
    );
  }
  if (invite)
    return (
      <Pairing
        invite={invite.invitation}
        deviceSecret={invite.deviceSecret}
        onCancel={cancel}
        onApproved={approve}
      />
    );
  if (scanning)
    return (
      <Scanner
        purpose="controller"
        validate={value => {
          parseControllerInvitation(value);
          return value;
        }}
        onDetected={value => {
          try {
            setInvite({
              invitation: parseControllerInvitation(value),
              deviceSecret: generateControllerKey(),
            });
          } catch (e) {
            setError(problem(e));
          }
          setScanning(false);
        }}
        onCancel={cancel}
      />
    );
  return (
    <ControllerPage title="Choose your wallet">
      <Message>
        Your phone wallet and your Umbrel wallet have separate balances.
        Switching wallets leaves your funds where they are.
      </Message>
      {saved.profile ? (
        <Button
          label={'Open ' + saved.profile.name + ' on Umbrel'}
          disabled={busy}
          onPress={() =>
            approve(saved.profile!).catch(e => setError(problem(e)))
          }
        />
      ) : (
        <Button
          label="Scan Umbrel pairing code"
          icon="qr"
          disabled={busy}
          onPress={() => setScanning(true)}
        />
      )}
      <Button
        label="Use wallet on this phone"
        secondary
        disabled={busy}
        onPress={() =>
          select({ ...saved, mode: 'phone' }).catch(e => setError(problem(e)))
        }
      />
      {error ? <Message>{error}</Message> : null}
    </ControllerPage>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  stack: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space.md,
    padding: space.xl,
  },
  title: { ...type.title, color: colors.text },
  body: { ...type.body, color: colors.muted },
});
