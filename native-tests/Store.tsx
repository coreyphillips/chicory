/**
 * Development-only entry: the states the store listing shows, drawn as the
 * gallery draws them (native-tests/gallery) over its fake wallet, without the
 * gallery's index, and each held still long enough to be captured.
 *
 * Build it as the gallery is built (docs/DEVELOPMENT.md, State gallery), with
 * ENTRY_FILE=native-tests/Store.tsx, and run scripts/store-screenshots.sh,
 * which writes fastlane/metadata/android/en-US/images/phoneScreenshots. Each
 * state logs `STORE <index> <name>` once it has settled, when it is
 * captured, and STORE COMPLETE follows the last. A name the gallery no longer
 * has logs `STORE MISSING <name>` and is skipped.
 */
import 'react-native-url-polyfill/auto';
// First, so nothing drawn after it can reach the real store.
import { forgetFace, setBiometry } from './gallery/sealed';
import React, { useEffect, useRef, useState } from 'react';
import { AppRegistry, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ToastProvider } from '../src/components/Toast';
import { wakeAmbient } from '../src/motion/ambient';
import { clearHeldRequests } from '../src/stage/heldRequests';
import { colors } from '../src/theme';
import { Probe, perform } from './gallery/drive';
import { PAYMENTS } from './gallery/payments';
import { SCENES } from './gallery/scenes';
import type { Shot, Take } from './gallery/shots';

/** The listing's screenshots, in order, by their names in the gallery. */
export const LISTING = [
  'home, money arriving',
  'activity, every payment on mainnet',
  'send, an amount keyed in',
  'send, review in sats',
  'send, review, over Bitcoin',
  'receive, the request',
  'settings, on mainnet',
];

/** How long a state settles after its steps, so its entrance has finished. */
export const SETTLE_MS = 2500;

/** How long a settled state then holds still for its capture. */
export const CAPTURE_MS = 2500;

const ALL: Shot[] = [...SCENES, ...PAYMENTS];

export function Store() {
  const [index, setIndex] = useState<number | 'complete'>(0);
  const [drawn, setDrawn] = useState<{
    take: Take;
    name: string;
    key: number;
  } | null>(null);
  const probe = useRef<Probe>(null);

  useEffect(() => {
    if (index === 'complete') return;
    const next = () =>
      setIndex(index + 1 < LISTING.length ? index + 1 : 'complete');
    const name = LISTING[index];
    const shot = ALL.find(candidate => candidate.name === name);
    if (!shot) {
      console.log(`STORE MISSING ${name}`);
      const timer = setTimeout(next, 0);
      return () => clearTimeout(timer);
    }
    // Each state starts from nothing held, the balance on its first face and
    // a phone with no biometry, with decoration awake, as the gallery does.
    clearHeldRequests();
    forgetFace();
    setBiometry(null);
    wakeAmbient();
    const take = shot.make();
    setDrawn(last => ({ take, name, key: (last?.key ?? 0) + 1 }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = perform(
      probe,
      name,
      take.steps ?? [],
      Math.max(SETTLE_MS, shot.hold ?? 0),
      () => {
        console.log(`STORE ${index} ${name}`);
        timer = setTimeout(next, CAPTURE_MS);
      },
    );
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [index]);

  useEffect(() => {
    if (index === 'complete') console.log('STORE COMPLETE');
  }, [index]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ToastProvider>
          {drawn && index !== 'complete' ? (
            <Probe key={drawn.key} ref={probe} name={drawn.name}>
              {drawn.take.view}
            </Probe>
          ) : (
            <View />
          )}
        </ToastProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
});

AppRegistry.registerComponent('chicory', () => Store);
