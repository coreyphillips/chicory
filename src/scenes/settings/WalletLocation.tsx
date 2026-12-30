import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { AlertButton } from 'react-native';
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
import {
  MAX_PAIRINGS,
  PAIRINGS_FULL,
  addPairing,
  changePairings,
  chosenPairing,
  forgetFurther,
  forgetPairing,
  openPairing,
  openPhone,
  pairingsOf,
  replaceLocation,
} from '../../services/controllerPairings';
import type {
  PairingChange,
  StoredPairings,
} from '../../services/controllerPairings';
import { clearControllerSnapshot } from '../../services/controllerSnapshot';
import { takeFurther, takeLocation } from '../../services/readAhead';
import type { ControllerProfile } from '../../services/controllerSelection';
import type { PairedRow } from '../../components/WalletLocationContext';
import { pairingLabels, pairingNames } from './pairingLabels';
import { useAppLock } from '../../services/useAppLock';
import { useShareGate } from '../../sheet/share';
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

const notPaired = (reason: string, choices?: AlertButton[]) =>
  Alert.alert('Could not pair with Umbrel', reason, choices);

/**
 * A scan is asked for, and the other pairings cannot be read. They can be
 * tried again or forgotten, which says what it does before it is done.
 */
function askAboutUnread(again: () => void, forget: () => void) {
  const cancel: AlertButton = { text: 'Cancel', style: 'cancel' };
  const forgetThem = (onPress: () => void): AlertButton => ({
    text: 'Forget them',
    style: 'destructive',
    onPress,
  });
  notPaired('The other paired wallets on this phone could not be read.', [
    cancel,
    { text: 'Try again', onPress: again },
    forgetThem(() =>
      Alert.alert(
        'Forget the other pairings?',
        'The other pairings on this phone are forgotten, and nothing changes on Umbrel or in the wallets.',
        [cancel, forgetThem(forget)],
      ),
    ),
  ]);
}

/** What the gate draws of what is stored. */
interface Shown {
  mode: 'phone' | 'umbrel';
  pairings: ControllerProfile[];
  /** The paired wallet that is open; unset while the phone's own is. */
  open?: ControllerProfile;
  /** Counts the changes, so that each opens its wallet afresh. */
  turn: number;
}

export function WalletLocationGate({
  phone,
  umbrel,
}: {
  phone: (
    scan: () => void,
    lock: ReturnType<typeof useAppLock>,
    pairings: readonly PairedRow[],
    pairingOpen: boolean,
  ) => React.ReactNode;
  umbrel: (
    profile: ControllerProfile,
    usePhone: () => void,
    forget: () => Promise<void>,
    scan: () => void,
    pairings: readonly PairedRow[],
    pairingOpen: boolean,
  ) => React.ReactNode;
}) {
  const lock = useAppLock();
  const launch = useContext(PaymentLaunchContext);
  const stored = useRef<StoredPairings>({ first: { mode: 'phone' } });
  const [saved, setSaved] = useState<Shown | null>(null);
  const [scanning, setScanning] = useState(false);
  const [invite, setInvite] = useState<{
    invitation: ControllerInvitation;
    deviceSecret: string;
  }>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const saving = useRef(false);
  const blocked = lock.checking || lock.locked;
  useShareGate(lock, saved?.mode ?? null);
  useDiscardControllerReceiptTaps(
    (saved?.pairings ?? []).filter(p => p !== saved?.open).map(controllerScope),
  );

  /**
   * Opens the wallet that is stored as the open one. A paired one may not be
   * the one its owner expects while the others cannot be read, so it says so.
   */
  const show = useCallback(() => {
    const now = stored.current;
    const { mode } = now.first;
    const open = mode === 'umbrel' ? chosenPairing(now) : undefined;
    setSaved(was => ({
      mode,
      pairings: pairingsOf(now),
      open,
      turn: (was?.turn ?? 0) + 1,
    }));
    if (open && !now.further)
      Alert.alert(
        `Opened ${pairingNames([open])[0]}`,
        'Chicory could not read your other paired wallets, or which one was open last. Settings lists them once it can.',
      );
  }, []);
  /**
   * Lists the pairings that are stored, and leaves open what is open, unless
   * its own is gone, as when the others could not be saved after it went.
   */
  const relist = useCallback(() => {
    const pairings = pairingsOf(stored.current);
    const scopes = pairings.map(controllerScope);
    setSaved(was =>
      !was?.open || scopes.includes(controllerScope(was.open))
        ? was && { ...was, pairings }
        : { mode: 'phone', pairings, turn: was.turn + 1 },
    );
  }, []);
  /** Lists the further pairings once they are read. */
  const readFurther = useCallback(async () => {
    const further = await takeFurther();
    // A change made meanwhile has read them itself, and may have changed them.
    if (!further || stored.current.further) return;
    stored.current = { ...stored.current, further };
    relist();
  }, [relist]);

  useEffect(() => {
    if (blocked || saved) return;
    let active = true;
    const load = async () => {
      const first = await takeLocation();
      // Which paired wallet is open is in the second entry. A store that was
      // busy can answer when it is asked again.
      const further =
        first.mode === 'umbrel'
          ? (await takeFurther()) ?? (await takeFurther())
          : undefined;
      if (!active) return;
      stored.current = { first, further };
      show();
      setError('');
    };
    load().catch(e => {
      if (active) setError(problem(e));
    });
    return () => {
      active = false;
    };
  }, [blocked, saved, reload, show]);
  // The phone's own wallet does not wait for the further pairings, and no
  // wallet does while they cannot be read: they are asked for again as the
  // app comes back.
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (blocked || !saved?.pairings.length || stored.current.further) return;
    readFurther();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') setAsks(n => n + 1);
    });
    return () => sub.remove();
  }, [blocked, saved, asks, readFurther]);

  const change = useCallback(
    async (writes: PairingChange) => {
      if (saving.current)
        throw new Error('A wallet change is already in progress.');
      saving.current = true;
      if (launch) launch.current = true;
      try {
        await changePairings(stored, writes);
        show();
        setInvite(undefined);
        setScanning(false);
        setError('');
      } catch (e) {
        relist();
        throw e;
      } finally {
        saving.current = false;
      }
    },
    [launch, show, relist],
  );
  const approve = useCallback(
    (profile: ControllerProfile) =>
      change(async now => {
        const writes = addPairing(now, profile);
        // The new key keeps the private notes, which the cached overview is
        // filed under, and two enrollment keys never share one.
        const scope = controllerScope(profile);
        const earlier = pairingsOf(now).find(p => controllerScope(p) === scope);
        if (earlier) await clearControllerSnapshot(earlier);
        return writes;
      }),
    [change],
  );
  const forget = useCallback(
    async (scope: string) => {
      try {
        await change(now => forgetPairing(now, scope));
      } catch (e) {
        const left = pairingsOf(stored.current).map(controllerScope);
        if (left.includes(scope)) throw e;
        // It is gone and its wallet with it, where the reason would be read.
        Alert.alert('Pairing forgotten', problem(e));
      }
    },
    [change],
  );
  const pairings = saved?.pairings;
  const rows = useMemo(() => {
    const names = pairingNames(pairings ?? []);
    const labels = pairingLabels(names);
    return (pairings ?? []).map((p, index): PairedRow => {
      const scope = controllerScope(p);
      return {
        scope,
        name: names[index],
        label: labels[index],
        open: () => {
          change(now => openPairing(now, scope)).catch(e =>
            Alert.alert('Could not open Umbrel wallet', problem(e)),
          );
        },
      };
    });
  }, [pairings, change]);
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
  const scan = useCallback(
    function again() {
      const now = stored.current;
      // A new pairing is saved with the others, so they have to be known
      // before the owner goes and approves one.
      if (now.first.profile && !now.further) {
        readFurther().then(() =>
          stored.current.further
            ? again()
            : askAboutUnread(again, () => {
                change(forgetFurther).then(again, e => notPaired(problem(e)));
              }),
        );
        return;
      }
      if (pairingsOf(now).length >= MAX_PAIRINGS) {
        notPaired(PAIRINGS_FULL);
        return;
      }
      if (launch) launch.current = true;
      setScanning(true);
    },
    [launch, change, readFurther],
  );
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

  const opening = (
    <WhisperProvider>
      <Opening known={false} />
    </WhisperProvider>
  );
  // The phone's own wallet draws the lock itself, and a pairing under way
  // waits behind it. A paired wallet is not drawn at all while locked.
  if (saved?.mode !== 'phone' && !pairingOpen) {
    if (lock.checking) return opening;
    if (lock.locked) return lockScreen;
  }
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
                    change(replaceLocation).catch(e => setError(problem(e)));
                  },
                },
              ],
            )
          }
        />
      </ControllerPage>
    );
  }
  let wallet: React.ReactNode;
  if (!saved.open) wallet = phone(scan, lock, rows, pairingOpen);
  else if (!blocked) {
    const scope = controllerScope(saved.open);
    wallet = (
      <React.Fragment key={saved.turn}>
        {umbrel(
          saved.open,
          () => {
            change(openPhone).catch(e =>
              Alert.alert('Could not open phone wallet', problem(e)),
            );
          },
          () => forget(scope),
          scan,
          rows,
          pairingOpen,
        )}
      </React.Fragment>
    );
  }
  return (
    <View style={styles.page}>
      <View
        style={styles.page}
        pointerEvents={pairingOpen ? 'none' : 'auto'}
        accessibilityElementsHidden={pairingOpen}
        importantForAccessibility={pairingOpen ? 'no-hide-descendants' : 'auto'}
      >
        {wallet}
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
