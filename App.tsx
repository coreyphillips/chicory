import 'react-native-url-polyfill/auto';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import {
  SafeAreaProvider,
  initialWindowMetrics,
} from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { ToastProvider } from './src/components/Toast';
import { colors } from './src/theme';
import { useWalletSession } from './src/services/useWalletSession';
import type { Tab } from './src/services/useWalletSession';
import { setHapticsEnabled } from './src/services/haptics';
import { loadHapticsPreference } from './src/services/hapticsPreference';
import { loadAutoPayPreference } from './src/services/autoPayPreference';
import { useReducedMotion } from './src/services/motion';
import { useAppLock } from './src/services/useAppLock';
import { usePaymentWindow } from './src/services/paymentWindow';
import { PaymentLaunchContext, usePaymentLinks } from './src/services/links';
import { derivePhase, phaseInput } from './src/stage/phase';
import { PaneActive } from './src/stage/panes/Pane';
import { tabOf } from './src/stage/scene';
import { Stage } from './src/stage/Stage';
import {
  openLink,
  StageProvider,
  useStageStore,
} from './src/stage/StageContext';

import type { ControllerProfile } from './src/services/controllerSelection';
import type { PairedRow } from './src/components/WalletLocationContext';
import { WalletLocationGate } from './src/scenes/settings/WalletLocation';
import { ControllerWallet } from './src/screens/ControllerWallet';
import { WalletLocationContext } from './src/components/WalletLocationContext';
import {
  BehindSheet,
  useEndTurn,
  useShareSession,
  useSheetUp,
  useWalletTurn,
} from './src/sheet/share';

function WalletApp({
  choose,
  lock,
  pairings,
  pairingOpen,
}: {
  choose: () => void;
  pairings: readonly PairedRow[];
  pairingOpen: boolean;
  lock: ReturnType<typeof useAppLock>;
}) {
  // A terminal can start the app. Apply the phone's saved preference before
  // delivering its launch request to Send.
  const [autoPayLoaded, setAutoPayLoaded] = useState(false);
  useEffect(() => {
    loadAutoPayPreference().then(() => setAutoPayLoaded(true));
  }, []);
  const stage = useStageStore();
  const { dispatch, responders } = stage;
  // The session moves the wallet itself, a close, a switch or a wallet
  // created, and every such move outranks whatever scene is showing.
  const onTab = useCallback(
    (tab: Tab) => dispatch({ type: 'tab', tab }),
    [dispatch],
  );
  const onCloseSheet = useCallback(
    () => dispatch({ type: 'reset' }),
    [dispatch],
  );
  // A locked app does not restore: no engine is started and no balance is read
  // until whoever is holding the phone has authenticated. Nor does one opened
  // while a payment sheet still has the wallet, which it is about to close.
  const turn = useWalletTurn();
  const session = useWalletSession({
    tab: tabOf(stage.state),
    onTab,
    onCloseSheet,
    paused: lock.checking || lock.locked || !turn.mine,
  });
  useEndTurn(turn.token);
  // A payment sheet over another app pays from this wallet.
  useShareSession(session);

  // A payment on its way, or a request waiting to be paid, keeps the wallet
  // connected for a few minutes after the app is left.
  usePaymentWindow(session);

  const onLink = useCallback(
    (request: string, source?: 'tap') =>
      openLink({ dispatch, responders }, request, source),
    [dispatch, responders],
  );
  usePaymentLinks(
    !pairingOpen &&
      autoPayLoaded &&
      !lock.checking &&
      !lock.locked &&
      !!session.walletId &&
      !!session.snapshot,
    onLink,
  );

  const phase = derivePhase(phaseInput(lock, session));
  return (
    <WalletLocationContext.Provider value={{ choose, pairings }}>
      <StageProvider value={stage}>
        <Stage phase={phase} session={session} onUnlock={lock.prompt} />
      </StageProvider>
    </WalletLocationContext.Provider>
  );
}

/**
 * The whole app fades in on a worklet, so the first frame after launch already
 * proves the animation runtime is alive on the UI thread.
 */
function Root({ children }: { children: React.ReactNode }) {
  useReducedMotion();
  // Settings > Haptics holds from the first frame, not only once Settings
  // has been opened (REDESIGN.md rule 7). It only reads the secure store.
  useEffect(() => {
    loadHapticsPreference().then(setHapticsEnabled);
  }, []);
  const shown = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ opacity: shown.get() }));
  React.useEffect(() => {
    shown.set(withTiming(1, { duration: 220 }));
  }, [shown]);
  return (
    <Reanimated.View style={[styles.flex, style]}>{children}</Reanimated.View>
  );
}

function renderPhone(
  choose: () => void,
  lock: ReturnType<typeof useAppLock>,
  pairings: readonly PairedRow[],
  pairingOpen: boolean,
) {
  return (
    <WalletApp
      choose={choose}
      lock={lock}
      pairings={pairings}
      pairingOpen={pairingOpen}
    />
  );
}
function renderController(
  profile: ControllerProfile,
  choose: () => void,
  forget: () => Promise<void>,
  scan: () => void,
  pairings: readonly PairedRow[],
  pairingOpen: boolean,
) {
  return (
    <ControllerWallet
      key={profile.host + profile.network + profile.walletId}
      profile={profile}
      choose={choose}
      forget={forget}
      scan={scan}
      pairings={pairings}
      pairingOpen={pairingOpen}
    />
  );
}

export default function App() {
  const launch = useRef(false);
  const behind = useSheetUp();
  return (
    <GestureHandlerRootView style={styles.root}>
      {/* Without the window's insets to start from, nothing under this is
          mounted until native code has measured them. */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <ToastProvider>
          <Root>
            <BehindSheet.Provider value={behind}>
              <PaneActive.Provider value={!behind}>
                <PaymentLaunchContext.Provider value={launch}>
                  <WalletLocationGate
                    phone={renderPhone}
                    umbrel={renderController}
                  />
                </PaymentLaunchContext.Provider>
              </PaneActive.Provider>
            </BehindSheet.Provider>
          </Root>
        </ToastProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
});
