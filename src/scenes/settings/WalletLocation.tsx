import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { Opening } from '../phases/Opening';
import {
  createControllerTransport,
  generateControllerKey,
  parseControllerInvitation,
} from '../../services/controllerTransport';
import type { ControllerInvitation } from '../../services/controllerTransport';
import { PaymentLaunchContext } from '../../services/links';
import { useDiscardControllerReceiptTaps } from '../../services/controllerReceiptAlerts';
import {
  controllerScope,
  controllerStatus,
} from '../../services/controllerWallet';
import { saveWalletLocation } from '../../services/controllerSelection';
import { takeLocation } from '../../services/readAhead';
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
export function Message({
  children,
  announce = false,
}: React.PropsWithChildren<{ announce?: boolean }>) {
  return (
    <Text
      style={styles.body}
      accessibilityLiveRegion={announce ? 'polite' : 'none'}
    >
      {children}
    </Text>
  );
}

export function Pairing({
  invite,
  deviceSecret,
  onCancel,
  onApproved,
  paused = false,
}: {
  invite: ControllerInvitation;
  deviceSecret: string;
  paused?: boolean;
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
  const confirmation = useRef('');
  const [approved, setApproved] = useState<ControllerProfile>();
  const [saveError, setSaveError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(-1);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (paused || approved || error) return;
    const abort = new AbortController();
    const transport = createControllerTransport(profile);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = () =>
      setError('This pairing code expired. Create a new one on Umbrel.');
    const remaining = invite.expires - Date.now();
    // After an unlock, an already claimed invite may have been approved while
    // the screen was locked. Its device key can still read that grant.
    const expiry =
      remaining > 0
        ? setTimeout(() => {
            abort.abort();
            expired();
          }, Math.min(2147483647, remaining))
        : undefined;
    function again() {
      if (Date.now() >= invite.expires) expired();
      else
        timer = setTimeout(() => {
          check();
        }, 1500);
    }
    async function check() {
      try {
        if (!confirmation.current) {
          if (Date.now() >= invite.expires) {
            expired();
            return;
          }
          const reply = await transport.request<{
            pending: boolean;
            code: string;
          }>(
            {
              op: 'claim',
              walletId: profile.walletId,
              network: profile.network,
              invite: invite.invite,
              label:
                Platform.OS === 'ios'
                  ? 'Chicory on iPhone'
                  : 'Chicory on Android',
            },
            abort.signal,
          );
          if (abort.signal.aborted) return;
          if (
            reply?.pending !== true ||
            typeof reply.code !== 'string' ||
            !/^\d{6}$/.test(reply.code)
          )
            throw new Error('Umbrel did not return a confirmation code.');
          confirmation.current = reply.code;
          setCode(reply.code);
        }
        const grant = await controllerStatus(profile, transport, abort.signal);
        if (abort.signal.aborted) return;
        if (grant.state === 'pending') {
          again();
          return;
        }
        clearTimeout(expiry);
        setApproved({
          ...profile,
          name: grant.name || profile.name,
          notes: newControllerNotes(),
        });
      } catch (e) {
        if (abort.signal.aborted) return;
        if ((e as { code?: string })?.code === 'CONTROLLER_OFFLINE') again();
        else setError(problem(e));
      }
    }
    check();
    return () => {
      clearTimeout(expiry);
      clearTimeout(timer);
      abort.abort();
      transport.close().catch(() => {});
    };
  }, [invite, profile, paused, approved, error]);
  useEffect(() => {
    if (!approved || paused || lastAttempt.current === attempt) return;
    lastAttempt.current = attempt;
    setSaveError('');
    onApproved(approved).catch(e => {
      if (mounted.current) setSaveError(problem(e));
    });
  }, [approved, attempt, onApproved, paused]);
  return (
    <ControllerPage title="Pair with Umbrel">
      {approved ? (
        <>
          <Message announce>
            {saveError || 'Saving your approved pairing on this phone...'}
          </Message>
          {saveError && (
            <Button
              label="Retry saving pairing"
              onPress={() => setAttempt(previous => previous + 1)}
            />
          )}
        </>
      ) : error ? (
        <Message announce>{error}</Message>
      ) : (
        <>
          {code ? (
            <>
              <Message>
                Compare these six digits with the code in Chicory on Umbrel. If
                they match, approve this phone there.
              </Message>
              <View style={styles.codePanel}>
                <Text
                  selectable
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.5}
                  accessibilityRole="text"
                  accessibilityLiveRegion="polite"
                  accessibilityLabel={
                    'Pairing code ' + code.split('').join(' ')
                  }
                  style={styles.pairingCode}
                >
                  {code}
                </Text>
              </View>
            </>
          ) : (
            <View style={styles.pairingProgress}>
              <ActivityIndicator color={colors.primary} />
              <Message announce>Connecting to your Umbrel wallet…</Message>
            </View>
          )}
          <Text selectable style={styles.pairingIdentity}>
            {profile.network + ' · ' + profile.walletId}
          </Text>
          <Message>Existing funds stay in your phone wallet.</Message>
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
    scan: () => void,
    lock: ReturnType<typeof useAppLock>,
    resumeUmbrel: (() => void) | undefined,
    pairingOpen: boolean,
  ) => React.ReactNode;
  umbrel: (
    profile: ControllerProfile,
    usePhone: () => void,
    forget: () => Promise<void>,
  ) => React.ReactNode;
}) {
  const lock = useAppLock();
  const launch = useContext(PaymentLaunchContext);
  const [saved, setSaved] = useState<WalletLocation | null>(null);
  const [scanning, setScanning] = useState(false);
  const [invite, setInvite] = useState<{
    invitation: ControllerInvitation;
    deviceSecret: string;
  }>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const saving = useRef(false);
  const blocked = lock.checking || lock.locked;
  useDiscardControllerReceiptTaps(
    saved?.mode === 'phone' && saved.profile
      ? controllerScope(saved.profile)
      : null,
  );

  useEffect(() => {
    if (blocked || saved) return;
    let active = true;
    takeLocation()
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
  }, [blocked, saved, reload]);

  const select = useCallback(
    async (value: WalletLocation) => {
      if (saving.current)
        throw new Error('A wallet change is already in progress.');
      saving.current = true;
      if (launch) launch.current = true;
      try {
        await saveWalletLocation(value);
        setSaved(value);
        setInvite(undefined);
        setScanning(false);
        setError('');
      } finally {
        saving.current = false;
      }
    },
    [launch],
  );
  const approve = useCallback(
    (profile: ControllerProfile) => select({ mode: 'umbrel', profile }),
    [select],
  );
  const cancel = useCallback(() => {
    if (saving.current) return;
    setInvite(undefined);
    setScanning(false);
  }, []);
  const pairingOpen = scanning || !!invite;
  useEffect(() => {
    if (blocked || !pairingOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel();
      return true;
    });
    return () => sub.remove();
  }, [blocked, pairingOpen, cancel]);
  const scan = useCallback(() => {
    if (launch) launch.current = true;
    setScanning(true);
  }, [launch]);
  const lockScreen = (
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

  if (saved?.mode === 'phone') {
    const previous = saved.profile;
    const resume = previous
      ? () => {
          approve(previous).catch(e =>
            Alert.alert('Could not open Umbrel wallet', problem(e)),
          );
        }
      : undefined;
    return (
      <View style={styles.page}>
        <View
          style={styles.page}
          pointerEvents={pairingOpen ? 'none' : 'auto'}
          accessibilityElementsHidden={pairingOpen}
          importantForAccessibility={
            pairingOpen ? 'no-hide-descendants' : 'auto'
          }
        >
          {phone(scan, lock, resume, pairingOpen)}
        </View>
        {pairingOpen && (
          <View style={styles.overlay} accessibilityViewIsModal>
            {invite && (
              <View
                style={styles.page}
                accessibilityElementsHidden={blocked}
                importantForAccessibility={
                  blocked ? 'no-hide-descendants' : 'auto'
                }
              >
                <Pairing
                  invite={invite.invitation}
                  deviceSecret={invite.deviceSecret}
                  paused={blocked}
                  onCancel={cancel}
                  onApproved={approve}
                />
              </View>
            )}
            {!blocked && scanning && !invite && (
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
                    setScanning(false);
                  } catch (e) {
                    cancel();
                    Alert.alert('Could not pair with Umbrel', problem(e));
                  }
                }}
                onCancel={cancel}
              />
            )}
            {blocked && (
              <View style={styles.overlay}>
                {lock.locked ? lockScreen : null}
              </View>
            )}
          </View>
        )}
      </View>
    );
  }
  const opening = (
    <WhisperProvider>
      <Opening known={false} />
    </WhisperProvider>
  );
  if (lock.checking) return opening;
  if (lock.locked) return lockScreen;
  if (!saved) {
    if (!error) return opening;
    return (
      <ControllerPage title="Opening Chicory">
        <Message>{error}</Message>
        <Button
          label="Retry"
          onPress={() => {
            setError('');
            setReload(n => n + 1);
          }}
        />
        <Button
          label="Settings"
          secondary
          onPress={() =>
            Alert.alert(
              'Wallet settings',
              'You can retry the saved wallet location or replace it with the wallet on this phone.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Use wallet on this phone',
                  onPress: () => {
                    select({ mode: 'phone' }).catch(e => setError(problem(e)));
                  },
                },
              ],
            )
          }
        />
      </ControllerPage>
    );
  }
  return (
    <>
      {umbrel(
        saved.profile!,
        () => {
          select({ ...saved, mode: 'phone' }).catch(e =>
            Alert.alert('Could not open phone wallet', problem(e)),
          );
        },
        () => select({ mode: 'phone' }),
      )}
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  overlay: { ...StyleSheet.absoluteFill, backgroundColor: colors.background },
  stack: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space.md,
    padding: space.xl,
  },
  title: { ...type.title, color: colors.text },
  codePanel: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  pairingCode: {
    // Let the fitted font set its own line height. Keep some breathing room
    // inside the selectable text so the native view cannot crop the digits.
    fontSize: type.amountDetail.fontSize,
    fontWeight: type.amountDetail.fontWeight,
    fontVariant: type.amountDetail.fontVariant,
    paddingVertical: space.xxs,
    color: colors.text,
    letterSpacing: 2,
    textAlign: 'center',
  },
  pairingIdentity: { ...type.caption, color: colors.muted },
  pairingProgress: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  body: { ...type.body, color: colors.muted },
});
