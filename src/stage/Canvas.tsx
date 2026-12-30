import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import Reanimated, {
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { WalletSnapshot } from '@beignet/wallet-core';
import { scheduleOnRN } from 'react-native-worklets';
import { haptics } from '../design/haptics';
import {
  DEFAULT_FACE,
  loadFacePreference,
  saveFacePreference,
} from '../services/facePreference';
import type { Face } from '../services/facePreference';
import { useBalanceVisibility } from '../services/useBalanceVisibility';
import { assetIdOf, closedBy, isShut } from '../holding';
import type { Way } from '../holding';
import { beginTransition } from '../motion/idle';
import { dropAway, riseFrom } from '../motion/presets';
import { ENTRY_GRACE_MS, useSureEntry } from '../motion/sureEntry';
import { steady } from '../motion/steady';
import { curves, durations } from '../motion/tokens';
import { useMotionPrefs } from '../motion/useMotionPrefs';
import { SheetPane } from '../scenes/activity/SheetPane';
import { DetailLayer } from '../scenes/detail/DetailLayer';
import { Backdrop } from '../scenes/home/Backdrop';
import { HomePane } from '../scenes/home/HomePane';
import { useOpening, usePrimaryExpected } from '../scenes/home/signals';
import { rowBack } from '../scenes/home/motion';
import { StatusRow } from '../scenes/home/StatusRow';
import { anyPrimaryConnected, isTestNetwork } from '../scenes/home/visual';
import { ReceiveScene } from '../scenes/receive/ReceiveScene';
import { channelsWaiting } from '../scenes/send/model';
import { SendScene } from '../scenes/send/SendScene';
import { SettingsLayer } from '../scenes/settings/SettingsLayer';
import { markBoot } from '../services/perf';
import {
  loadMobileCloudBackupStatus,
  syncMobileCloudBackupIfChanged,
} from '../services/cloudBackup';
import type { useWalletSession } from '../services/useWalletSession';
import type { WalletAdapter } from '../services/wallet';
import { colors, radius, space } from '../theme';
import type { Unit } from '../theme';
import { ScanReveal } from './layers/ScanReveal';
import {
  COVERED,
  PANE_SETTLE_MS,
  SCANNING,
  STATUS_ROW,
  buildBeats,
  canvasLayout,
  canvasScene,
  launchLanding,
  veilOpacity,
} from './layout';
import type { Arrival } from './layout';
import { BuildProvider, beganAt } from './panes/Build';
import type { Build } from './panes/Build';
import {
  CORNER_REACH,
  CORNER_ROOM,
  CornerControl,
} from './panes/CornerControl';
import { EdgeBack } from './panes/EdgeBack';
import { LaunchProvider, Launched } from './panes/Launch';
import type { Launch } from './panes/Launch';
import { SceneLeave } from './panes/Leaving';
import { Pane, PanesProvider } from './panes/Pane';
import { PrimaryFor, usePrimaryFocus } from './panes/Primary';
import type { Primaries } from './panes/Primary';
import { STALL_ALLOWANCE, usePaneMotion } from './panes/usePaneMotion';
import type { Overlay, ScanSource, Scene } from './scene';
import { newestFirst, useStage } from './StageContext';
import { useIncoming } from './useIncoming';

type Session = ReturnType<typeof useWalletSession>;

/** What the canvas and the regions drawn on it use of the wallet session. */
export type CanvasSession = Pick<
  Session,
  | 'error'
  | 'switchError'
  | 'refreshing'
  | 'connecting'
  | 'refresh'
  | 'manualRefresh'
  | 'disconnect'
  | 'switchNetwork'
  | 'eraseDevice'
> &
  // Back in front on figures that went old while away; absent, it is false.
  Partial<Pick<Session, 'resuming'>>;

/**
 * A recovery phrase backup, as data, for each region to draw its own way.
 * `pending` holds until the user confirms the phrase is saved.
 */
export interface Backup {
  pending: boolean;
  loadPhrase: () => Promise<string>;
  onSaved: () => void;
}

/**
 * How the wallet is being looked at. The stage keeps it rather than the
 * canvas, because the canvas goes away under a lock or a network switch and a
 * hidden balance must still be hidden when it comes back.
 *
 * `unit` and `symbol` are the face a tap on the balance rolls through
 * (`nextFace`): sats drawn as `₿2,000`, BTC, and sats. It opens on `₿`, or on
 * the face last tapped to, which `setFace` saves for the next launch. A tap
 * before the saved face is read wins over it.
 */
export function useCanvasView() {
  const [hidden, setHidden] = useBalanceVisibility();
  const [unit, setUnit] = useState<Unit>(DEFAULT_FACE.unit);
  const [symbol, setSymbol] = useState(DEFAULT_FACE.symbol);
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const chosen = useRef(false);
  useEffect(() => {
    let active = true;
    loadFacePreference().then(face => {
      if (!active || chosen.current) return;
      setUnit(face.unit);
      setSymbol(face.symbol);
    });
    return () => {
      active = false;
    };
  }, []);
  const setFace = useCallback((face: Face) => {
    chosen.current = true;
    setUnit(face.unit);
    setSymbol(face.symbol);
    saveFacePreference(face);
  }, []);
  return {
    hidden,
    setHidden,
    unit,
    setUnit,
    symbol,
    setSymbol,
    setFace,
    filter,
    setFilter,
    query,
    setQuery,
  };
}

export type CanvasView = ReturnType<typeof useCanvasView>;

/**
 * What the canvas gives every region it draws, whole, plus what is the
 * region's own. A region reads what it needs of it, so a region that comes
 * to need more of the wallet, the session or the view takes it without the
 * canvas changing.
 */
export interface RegionProps {
  snapshot: WalletSnapshot;
  client: WalletAdapter;
  session: CanvasSession;
  view: CanvasView;
  /** The balance is too old to spend against. */
  stale: boolean;
  /**
   * The wallet is opening on the figures it last saw (a cached launch, or a
   * return to figures that went old while the app was away) and its first
   * live read is not yet overdue (LIVE_OVERDUE_MS). Send and Receive open
   * and wait for that read rather than refuse, and nothing warns about the
   * old balance yet. Only ever true while `stale` is. Absent, it is false.
   */
  opening?: boolean;
  /**
   * A primary that is away is expected back shortly (`usePrimaryExpected`):
   * Send keeps a review refused for it waiting rather than say so. Absent,
   * it is false.
   */
  primaryExpected?: boolean;
  backup: Backup | null;
  /**
   * A count that goes up with each read that brought money in
   * (`useIncoming`), counted once for the whole canvas so every region keys
   * its flash, burst or roll on the same arrival.
   */
  arrived: number;
}

/**
 * The wallet as one surface (REDESIGN.md 2.3). A top pane at the back holds
 * the backdrop, the status row, Home and the corner control, and takes Send
 * and Receive in its slot. A sheet
 * over it holds the one Activity list and moves only by its top edge, the
 * seam. A payment's detail is a card on the sheet at its compact stop, and
 * Settings slides over the whole canvas from the right.
 *
 * Every scene keeps the panes mounted and only moves them, so the list keeps
 * its instance, its scroll and its search from Home to Activity. What a scene
 * does not use stays drawn while it moves away, but inactive: it cannot be
 * touched, a screen reader skips it, and its controls have no handlers.
 *
 * The canvas owns where each region sits, which panes are in use and how
 * they move. What each region draws lives with its scene, under src/scenes.
 *
 * Scan opens over all of it. The panes stay drawn beneath, out of use, and a
 * code it reads goes to the Send already open, or opens a new one.
 *
 * As each scene settles, and as an overlay over it closes, a screen reader
 * lands on the scene's primary element (REDESIGN.md 9): the header of its
 * slot, Home's balance, or the first filter of the open list. Each region
 * names its own with `usePrimary`.
 *
 * Given how it came, `arrival`, the canvas builds in rather than appearing
 * at rest (REDESIGN.md 7, R-1, R-3 and R-5): the hero counts up, the sheet
 * rises, the actions pop in and the rows follow, each on its beat of the
 * build (`useBuild`), and a wallet that was offline bursts its mark with a
 * success. While the build plays, work that waits for a transition, such
 * as moving focus, waits for it too. Leaving, the sheet drops away and the
 * figures roll out (R-6); the lock alone takes it away with no exits.
 */
export function Canvas({
  scene,
  overlay,
  client,
  snapshot,
  session,
  stale,
  backup,
  view,
  arrival,
}: {
  scene: Scene;
  overlay: Overlay;
  client: WalletAdapter;
  snapshot: WalletSnapshot;
  session: CanvasSession;
  stale: boolean;
  backup: Backup | null;
  view: CanvasView;
  arrival?: Arrival;
}) {
  const { state, dispatch, responders } = useStage();
  const { reduced } = useMotionPrefs();
  // Read once, as the canvas mounts: a build only ever plays then. It
  // begins with the canvas's first painted frame (`beganAt`), however long
  // that frame takes to come.
  const [build] = useState<Build | null>(() =>
    arrival ? { arrival, beats: buildBeats(arrival), began: Date.now() } : null,
  );
  useEffect(() => {
    if (!build) return;
    const frame = requestAnimationFrame(() => {
      beganAt(build, Date.now());
      // The first wallet page anyone could see, for the boot report
      // (services/perf): stalls in the seconds after it land on a page that
      // looks ready to use, so the report counts them on their own.
      markBoot('canvas-painted');
    });
    return () => cancelAnimationFrame(frame);
  }, [build]);
  const [primaries] = useState<Primaries>(() => new Map());
  usePrimaryFocus(primaries, scene, overlay);
  const arrived = useIncoming(snapshot);
  // Keep opt-in automatic encrypted backups fresh when structural wallet or
  // channel state changes (new channel open/splice/close, primary updates, or
  // guardian changes) even while Settings is closed. Hash comparison inside
  // syncMobileCloudBackupIfChanged skips writes on routine payments.
  const backupSignal = [
    snapshot.wallet.id,
    snapshot.wallet.name,
    snapshot.wallet.lfbw?.primaries
      ?.map(p => `${p.uri ?? ''}:${p.fallbackUri ?? ''}`)
      .join(',') ??
      snapshot.wallet.lfbw?.primaryUri ??
      '',
    snapshot.wallet.lfbw?.retainedPeers
      ?.map(p => `${p.pubkey}:${p.channelCount}`)
      .join(',') ?? '',
    snapshot.balance.pending?.openingSats ?? 0,
    snapshot.balance.pending?.splicingSats ?? 0,
    snapshot.balance.pending?.closingSats ?? 0,
    snapshot.activity.length,
  ].join('|');
  useEffect(() => {
    if (!client.buildSeedBackupBundle) return;
    let active = true;
    const timer = setTimeout(() => {
      loadMobileCloudBackupStatus()
        .then(st => {
          if (!active || !st.enabled || !st.autoSync) return null;
          return client.buildSeedBackupBundle?.();
        })
        .then(bundle => {
          if (!active || !bundle) return null;
          return syncMobileCloudBackupIfChanged(
            bundle.payload,
            bundle.mnemonic,
          );
        })
        .catch(() => {});
    }, 3000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [backupSignal, client]);
  // Counted once for the whole canvas, so every region agrees on when a
  // cached launch's first read is overdue. A return on figures that went
  // old while the app was away waits for its first read the same way.
  const coming = session.connecting || !!session.resuming;
  const opening = useOpening(stale, coming);
  // Send and Receive each draw the last wallet they could be used in (`slotOf`).
  const payable = useRef({ send: snapshot, receive: snapshot });
  // What the wallet cannot do now (`closedBy`). A reason that passes by itself,
  // as a primary that is away does, stops a new Send or Receive and leaves an
  // open one, and a scan that is up for one: somebody may be paying its request.
  const closes = (way: Way, open: boolean) =>
    closedBy(snapshot, way) !== null && (isShut(snapshot) || !open);
  const scans = overlay?.name === 'scan' && overlay.target === 'home';
  const sendClosed =
    closes('send', scene.name === 'send' || scans) ||
    // A payment that is out stays on the wallet it was made in.
    (state.busy &&
      assetIdOf(payable.current.send.unit) !== assetIdOf(snapshot.unit));
  const receiveClosed = closes('receive', scene.name === 'receive');
  // Counted here too, for as long as the wallet is drawn, so a Send opened
  // now knows a primary that has been away a while from one just gone. No
  // channel of an asset, or of a switch, is waited for.
  const primaryExpected = usePrimaryExpected(
    anyPrimaryConnected(snapshot) &&
      (!!snapshot.unit ||
        isShut(snapshot) ||
        !channelsWaiting(snapshot.balance, snapshot.fundingHold)),
    coming,
  );
  const region: RegionProps = {
    snapshot,
    client,
    session,
    view,
    stale,
    opening,
    primaryExpected,
    backup,
    arrived,
  };

  // The stage hears what the wallet is closed for before anything else acts on
  // this read, a payment link that waited for it among them.
  const { send, receive } = state.closed;
  useLayoutEffect(() => {
    if (send === sendClosed && receive === receiveClosed) return;
    const closed = { send: sendClosed, receive: receiveClosed };
    dispatch({ type: 'close', closed });
  }, [send, receive, sendClosed, receiveClosed, dispatch]);
  // One that goes as the wallet closes, or stays for the answer to a payment
  // that is out, would take the sats under an asset's units for what it can
  // spend.
  if (!sendClosed) payable.current.send = snapshot;
  if (!receiveClosed) payable.current.receive = snapshot;
  const slotOf = (way: Way): RegionProps =>
    (way === 'send' ? sendClosed : receiveClosed)
      ? { ...region, snapshot: payable.current[way] }
      : region;

  // Measured rather than assumed. The canvas draws edge to edge, top to
  // bottom under the system bars, and each region keeps its own content
  // clear of them. Only a side cutout, in landscape, narrows it. The
  // window's height stands in until the first layout.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Where the regions under the status row start.
  const belowStatus = insets.top + STATUS_ROW;
  const [measured, setMeasured] = useState(0);
  const height = measured || windowHeight;
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setMeasured(event.nativeEvent.layout.height),
    [],
  );

  const { stack } = state;
  const layout = useMemo(
    () => canvasLayout({ scene, stack, overlay }),
    [scene, stack, overlay],
  );
  const { panes, blocking } = usePaneMotion(height, layout, !!snapshot.fundingHold);

  // The hand-over from the action circle that opens Send or Receive to the
  // scene's own control (REDESIGN.md 7, T1 and T2; `panes/Launch`): the
  // circle travels whole to where the control is drawn, and stays whole
  // once it has landed while the control comes in over it, going once the
  // control is whole.
  const landingAt = launchLanding(windowWidth, height, insets);
  const launchX = useSharedValue(landingAt.x);
  const launchY = useSharedValue(landingAt.y);
  const handover = useSharedValue(0);
  const handingBack = useSharedValue(false);
  // Kept whole from the first draw, so every region reads the same values.
  const [launch] = useState<Launch>(() => ({
    x: launchX,
    y: launchY,
    handover,
    leaving: handingBack,
  }));
  // As Send or Receive opens, the circle starts over at the slot's bottom
  // centre. Home hands it over once it is on the scene's control, whenever
  // the move gets it there (`landedAt`); in case it never travels, as when
  // Home is not drawn, the hand-over comes by HANDOVER_LATEST all the same,
  // and at once under Reduce Motion, where the circle fades with its row.
  // As the scene goes, the circle comes back up over the control as the
  // content leaves, `leaving` until that hand-back has run.
  const launchOpen = useCallback(() => {
    launch.x.set(landingAt.x);
    launch.y.set(landingAt.y);
    launch.leaving.set(false);
    launch.handover.set(reduced ? 1 : 0);
    if (reduced) return;
    launch.handover.set(
      steady(
        withDelay(
          HANDOVER_LATEST,
          withTiming(1, { duration: durations.exit, easing: curves.standard }),
        ),
      ),
    );
  }, [launch, landingAt.x, landingAt.y, reduced]);
  const launchLeave = useCallback(() => {
    const { leaving } = launch;
    leaving.set(true);
    launch.handover.set(
      steady(
        withTiming(
          0,
          { duration: durations.exit, easing: curves.standard },
          done => {
            'worklet';
            if (done) leaving.set(false);
          },
        ),
      ),
    );
  }, [launch]);

  // The sheet rises from past the bottom edge on its beat, and drops away
  // as the canvas leaves.
  const [sheetIn] = useState(() =>
    build
      ? riseFrom(panes.stops.gone - panes.stops.home, build.beats.sheet)
      : undefined,
  );
  const [sheetOut] = useState(dropAway);
  // The sheet holds the history, so it is sure to rise however its entrance
  // fares: one that has not ended well past its beat is drawn again at
  // rest, its rows with it (`useSureEntry`).
  const sheetEntry = useSureEntry(
    sheetIn,
    (build ? build.beats.sheet : 0) + ENTRY_GRACE_MS,
  );
  // The build is a transition: focus, and what is said after it, wait for
  // it to land. A wallet back from offline bursts with a success (R-5).
  // Both happen once, as the canvas mounts.
  const landed = useSharedValue(0);
  const played = useRef(false);
  useEffect(() => {
    if (!build || played.current) return;
    played.current = true;
    // Under Reduce Motion the build is a crossfade and holds for that long;
    // left to the system setting, Reanimated would skip the wait.
    const hold = reduced ? durations.crossfade : build.beats.done;
    const end = beginTransition(hold);
    landed.set(
      steady(
        withDelay(
          hold,
          withTiming(1, { duration: 0 }, done => {
            'worklet';
            if (done) scheduleOnRN(end);
          }),
          ReduceMotion.Never,
        ),
      ),
    );
    if (build.arrival === 'reconnect') haptics.success();
    return end;
  }, [build, reduced, landed]);
  const shown = canvasScene({ scene, stack });
  const live = !overlay && !layout.covered;
  const home = shown === 'home';

  // Coming home from Send or Receive, the circle that opened it comes back
  // up where it landed, near the foot of the screen, where the sheet rises
  // on its way home (REDESIGN.md 7). Drawn under the sheet, it went behind
  // it and came out from its top edge late. So until the row is back, Home
  // is drawn over the sheet and what the scene leaves: the two never
  // overlap at rest, so only the circle is seen over it.
  const [came, setCame] = useState(shown);
  const [rising, setRising] = useState(false);
  if (came !== shown) {
    setCame(shown);
    setRising(home && (came === 'send' || came === 'receive'));
  }
  useAnimatedReaction(
    () => panes.bar.get(),
    (bar, before) => {
      if (rising && rowBack(bar, before)) scheduleOnRN(setRising, false);
    },
    [rising, panes.bar],
  );
  // Should the row never report back, it is back by the time the move's
  // lock lets go at the latest.
  useEffect(() => {
    if (!rising) return;
    const back = setTimeout(() => setRising(false), RISEN_BY);
    return () => clearTimeout(back);
  }, [rising]);

  // A payment's detail follows the live history, so a status that changes
  // while it is open changes on screen too.
  const opened = scene.name === 'detail' ? scene.item : null;
  const detail = useMemo(
    () =>
      opened
        ? snapshot.activity.find(item => item.id === opened.id) || opened
        : null,
    [snapshot.activity, opened],
  );

  // Settings dims and shrinks what it covers, and so, a little less, does
  // the scan overlay. Under Reduce Motion each only dims, since a shrinking
  // canvas is movement too.
  const coveredStyle = useAnimatedStyle(() => {
    const cover = panes.cover.get();
    const scan = panes.scan.get();
    const opacity =
      (1 - (1 - COVERED.opacity) * cover) * (1 - (1 - SCANNING.opacity) * scan);
    if (reduced) return { opacity };
    const scale =
      (1 - (1 - COVERED.scale) * cover) * (1 - (1 - SCANNING.scale) * scan);
    return { opacity, transform: [{ scale }] };
  }, [reduced]);
  // Settings is a layer over the canvas rather than a part of it, so the
  // scan overlay dims and shrinks it on its own, as it does the canvas
  // under it (REDESIGN.md 2.3). It shrinks on the pane that holds it, inside
  // the view Settings slides in and out on, so the two never fight. It dims
  // by a roast veil drawn over it rather than by its own opacity: Settings
  // at half opacity let the canvas it covers show through it, a ghost of
  // the balance behind the page, where the canvas itself dims toward the
  // roast under it. Under Reduce Motion it only dims.
  const settingsScanned = useAnimatedStyle(() => {
    if (reduced) return {};
    const scale = 1 - (1 - SCANNING.scale) * panes.scan.get();
    return { transform: [{ scale }] };
  }, [reduced]);
  const settingsVeil = useAnimatedStyle(() => ({
    opacity: (1 - SCANNING.opacity) * panes.scan.get(),
  }));
  // Under Reduce Motion the sheet fades out and back in around its jump
  // instead of travelling (`veilOpacity`); otherwise the veil rests at 1.
  const sheetStyle = useAnimatedStyle(() => ({
    opacity: veilOpacity(panes.veil?.get() ?? 1),
    transform: [{ translateY: panes.seam.get() }],
  }));

  // A Send that is open, or the Settings field that asked, takes the code
  // through its receiver. Either way the reducer closes the overlay, and
  // from home it opens Send with the code.
  const scanning = overlay?.name === 'scan' ? overlay : null;
  const onScanned = useCallback(
    (value: string, source: ScanSource) => {
      const [receiver] = newestFirst(responders.scan);
      if (scanning && scanning.target !== 'home')
        receiver?.receive(value, source);
      dispatch({ type: 'scanned', value, source });
    },
    [scanning, responders, dispatch],
  );
  // A Settings field checks a code its own way, for a node or a Bitcoin
  // address. Its check is a function, kept by its receiver rather than by
  // the stage, and the receiver registers only once the overlay has drawn,
  // so the scanner asks for it as each code is read. With none armed, a
  // code is taken as it is and goes nowhere.
  const validateForField = useCallback(
    (value: string) => {
      const [receiver] = newestFirst(responders.scan);
      return receiver?.validate ? receiver.validate(value) : value;
    },
    [responders],
  );
  const onScanCancelled = useCallback(
    () => dispatch({ type: 'back' }),
    [dispatch],
  );

  // The top slot draws Send or Receive, and keeps one that has gone drawn
  // where it was, with what it last showed, while it fades out there
  // (`SceneLeave`): under the sheet and Home as they come back, which a
  // layout exit drew it over on the device. Out of use, it names no
  // primary element, so a scene opened while it fades claims its own.
  const topScene =
    scene.name === 'send' || scene.name === 'receive' ? scene : null;
  const [drawnTop, setDrawnTop] = useState<TopScene | null>(topScene);
  const [leaving, setLeaving] = useState<Leaving[]>([]);
  if (drawnTop?.key !== topScene?.key) {
    setDrawnTop(topScene);
    if (drawnTop) {
      const left = { scene: drawnTop, region: slotOf(drawnTop.name) };
      setLeaving(list => [...list, left]);
    }
  }
  const [nowhere] = useState<Primaries>(() => new Map());
  const letGo = useCallback(
    (key: number) =>
      setLeaving(list => list.filter(item => item.scene.key !== key)),
    [],
  );
  const drawTop = (at: TopScene, drawn: RegionProps, gone: boolean) => (
    <PrimaryFor
      key={at.key}
      primaries={gone ? nowhere : primaries}
      scene={at.name}
    >
      <SceneLeave leaving={gone} onGone={() => letGo(at.key)}>
        <Launched onOpen={launchOpen} onLeave={launchLeave} leaving={gone}>
          {at.name === 'send' ? (
            <SendScene
              {...drawn}
              sceneKey={at.key}
              prefill={at.prefill}
              source={at.source}
            />
          ) : (
            <ReceiveScene {...drawn} sceneKey={at.key} />
          )}
        </Launched>
      </SceneLeave>
    </PrimaryFor>
  );
  const top: ReactNode[] = leaving.map(item =>
    drawTop(item.scene, item.region, true),
  );
  if (topScene) top.push(drawTop(topScene, slotOf(topScene.name), false));

  // Settings is drawn on the cover (`SettingsSlide`), so it is kept drawn
  // as it leaves, out of use, until the cover is back down, and let go
  // then. One opened again while the last leaves takes its place.
  const settingsScene = scene.name === 'settings' ? scene : null;
  const [drawnSettings, setDrawnSettings] = useState(settingsScene);
  if (settingsScene && settingsScene.key !== drawnSettings?.key) {
    setDrawnSettings(settingsScene);
  }
  const settingsLeaving = !settingsScene && !!drawnSettings;
  const settingsActive = !!settingsScene && !overlay;
  const settingsGone = useCallback(
    (key: number) =>
      setDrawnSettings(drawn => (drawn?.key === key ? null : drawn)),
    [],
  );

  return (
    <PanesProvider value={panes}>
      <LaunchProvider value={launch}>
        <BuildProvider value={build}>
          <View
            style={[
              styles.canvas,
              { marginLeft: insets.left, marginRight: insets.right },
            ]}
            onLayout={onLayout}
          >
            <Pane active={live} style={[styles.fill, coveredStyle]}>
              {/* The ground, behind everything, under the status bar too. */}
              <Backdrop {...region} />
              <StatusRow {...region} shown={shown} />
              <Pane
                active={home}
                style={[
                  styles.home,
                  { top: belowStatus, height: panes.stops.home - belowStatus },
                  rising ? styles.over : null,
                ]}
              >
                <PrimaryFor primaries={primaries} scene="home">
                  <HomePane {...region} home={home} />
                </PrimaryFor>
              </Pane>
              {/* Drawn at the right of the status row, but after Home, so a
              screen reader reaches it after the actions and before the
              sheet (REDESIGN.md 9). TalkBack follows the tree. VoiceOver
              orders what shares a container by where each part starts, so
              the control hangs from an anchor that starts just under the
              home pane's top edge: it sorts after Home and before the
              sheet, while drawn, and pressed, in the status row above. */}
              <View
                testID="corner"
                pointerEvents="box-none"
                style={[styles.cornerAnchor, { top: belowStatus + 1 }]}
              >
                <View style={styles.corner}>
                  <CornerControl home={home} />
                </View>
              </View>
              <View
                testID="slot-top"
                style={[styles.topSlot, { top: belowStatus }]}
                pointerEvents={blocking ? 'none' : 'box-none'}
              >
                {top}
              </View>
              <Pane
                active={home || shown === 'activity'}
                style={[styles.sheet, { height }, sheetStyle]}
              >
                {/* The sheet as it is seen, which rises in as the canvas
                  builds and drops away as it leaves. It moves inside the
                  pane rather than the pane moving, so the pane's own place,
                  where VoiceOver orders it, is always the seam. */}
                <Reanimated.View
                  key={sheetEntry.key}
                  testID="sheet"
                  entering={sheetEntry.entering}
                  exiting={sheetOut}
                  style={styles.sheetFace}
                >
                  {/* Sized for the compact stop, the highest the sheet rests,
                    so the end of the list is reachable there. Lower down the
                    rest simply runs past the bottom edge. */}
                  <LayoutAnimationConfig
                    skipEntering={sheetEntry.state === 'stalled'}
                  >
                    <View style={{ height: height - panes.stops.compact }}>
                      <PrimaryFor primaries={primaries} scene="activity">
                        <SheetPane {...region} shown={shown} />
                      </PrimaryFor>
                    </View>
                  </LayoutAnimationConfig>
                </Reanimated.View>
              </Pane>
              <View
                testID="slot-detail"
                style={[styles.detailSlot, { top: panes.stops.compact }]}
                pointerEvents={blocking ? 'none' : 'box-none'}
              >
                {scene.name === 'detail' && detail ? (
                  <PrimaryFor
                    key={scene.key}
                    primaries={primaries}
                    scene="detail"
                  >
                    <DetailLayer {...region} item={detail} from={scene.from} />
                  </PrimaryFor>
                ) : null}
              </View>
            </Pane>
            <View
              testID="slot-settings"
              style={styles.fill}
              pointerEvents={blocking ? 'none' : 'box-none'}
              accessibilityViewIsModal={settingsActive}
            >
              {drawnSettings ? (
                <SettingsSlide
                  key={drawnSettings.key}
                  cover={panes.cover}
                  width={windowWidth}
                  leaving={settingsLeaving}
                  onGone={() => settingsGone(drawnSettings.key)}
                >
                  {/* Out of use under an overlay, and the swipe in it with
                  it: a swipe back while the scan is open would close the
                  scan and leave Settings drawn where the finger let go.
                  Out of use as it leaves, too. */}
                  <Pane
                    active={settingsActive}
                    style={[styles.flex, settingsScanned]}
                  >
                    {/* A swipe in from the left edge takes Settings back, the
                    canvas coming back under the finger (REDESIGN.md 7, T6). */}
                    <EdgeBack style={styles.settings}>
                      <PrimaryFor
                        primaries={settingsLeaving ? nowhere : primaries}
                        scene="settings"
                      >
                        <SettingsLayer
                          {...region}
                          row={drawnSettings.row}
                          refused={drawnSettings.refused}
                        />
                      </PrimaryFor>
                    </EdgeBack>
                    <Reanimated.View
                      testID="settings-scan-veil"
                      pointerEvents="none"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                      style={[styles.veil, settingsVeil]}
                    />
                  </Pane>
                </SettingsSlide>
              ) : null}
            </View>
            {scanning ? (
              <ScanReveal
                key={`${snapshot.wallet.network}:${snapshot.wallet.id}:${scanning.key}`}
                origin={scanning.origin}
                target={scanning.target}
                purpose={scanning.purpose}
                into={scanning.into}
                validate={
                  scanning.target === 'settings' ? validateForField : undefined
                }
                onDetected={onScanned}
                onCancel={onScanCancelled}
                test={isTestNetwork(snapshot.wallet.network)}
              />
            ) : null}
          </View>
        </BuildProvider>
      </LaunchProvider>
    </PanesProvider>
  );
}
Canvas.displayName = 'Canvas';

/** A scene the top slot draws. */
type TopScene = Extract<Scene, { name: 'send' | 'receive' }>;

/** A scene that has gone from the top slot, fading out with what it showed. */
interface Leaving {
  scene: TopScene;
  region: RegionProps;
}

/**
 * The latest the launched circle hands over to the scene's control, in ms
 * of the move's steady clock: well past where it lands, about 300ms, so it
 * only ever stands in for an arrival that never came.
 */
export const HANDOVER_LATEST = 2 * PANE_SETTLE_MS;

/**
 * The latest the circle that opened Send or Receive is back in the row,
 * coming home, in ms: the row waits for the scene's content to go
 * (`rowWait`), then settles with the panes, and a long frame on the way
 * holds the steady clock back by at most about as long again.
 */
export const RISEN_BY = 2 * (PANE_SETTLE_MS + durations.exit);

/**
 * The latest a Settings that is leaving is let go, in ms: the cover's
 * spring reports rest well after it looks settled, and a long frame at a
 * cold start holds its steady clock back by about as much again.
 */
export const SETTINGS_GONE_BY = 2 * PANE_SETTLE_MS + STALL_ALLOWANCE;

/** A cover this far down, or less, has Settings off the canvas. */
const GONE_AT = 0.001;

/**
 * Settings over the canvas, drawn where the cover has it: off the right
 * edge with the cover down, over the whole canvas with it up, and under
 * Reduce Motion fading in and out with it instead. The cover is the one
 * spring the cog's tap starts on the UI thread as the tap lands, the one a
 * swipe back follows with the finger, and the one the panes carry on, so
 * Settings, the canvas receding under it and the cog's turn are one move,
 * and Settings is on screen the moment it is drawn.
 *
 * It was a layout entrance before, and Reanimated could stall one as the
 * app started: it keeps an entering view at nothing until the entrance
 * starts, so a stall left the canvas covered, as the tap had it, with an
 * unseen Settings over it that still took touches. A style on a shared
 * value has no start to miss.
 *
 * Leaving, it stays drawn where the cover has it until the cover is down,
 * and is let go then (`onGone`), or by SETTINGS_GONE_BY at the latest. It
 * plays no exits of its own as it goes: it is off the canvas by then.
 */
export function SettingsSlide({
  cover,
  width,
  leaving,
  onGone,
  children,
}: {
  cover: SharedValue<number>;
  width: number;
  leaving: boolean;
  onGone: () => void;
  children: ReactNode;
}) {
  const { reduced } = useMotionPrefs();
  const latest = useRef(onGone);
  useLayoutEffect(() => {
    latest.current = onGone;
  });
  const gone = useRef(false);
  const letGo = useCallback(() => {
    if (gone.current) return;
    gone.current = true;
    latest.current();
  }, []);
  useAnimatedReaction(
    () => cover.get(),
    value => {
      if (leaving && value <= GONE_AT) scheduleOnRN(letGo);
    },
    [leaving, cover, letGo],
  );
  useEffect(() => {
    if (!leaving) return;
    const deadline = setTimeout(letGo, SETTINGS_GONE_BY);
    return () => clearTimeout(deadline);
  }, [leaving, letGo]);
  // Both keys always, so a Reduce Motion change mid-move cannot leave the
  // one it stops writing where it was.
  const slide = useAnimatedStyle(() => {
    const up = cover.get();
    return {
      opacity: reduced ? up : 1,
      transform: [{ translateX: reduced ? 0 : (1 - up) * width }],
    };
  }, [reduced, width]);
  return (
    <LayoutAnimationConfig skipExiting={leaving}>
      {/* The view itself takes no touches: it fills the canvas wherever the
          cover has it, and a leaving Settings, out of use under Reduce
          Motion where it only fades, must not catch what is meant for the
          canvas behind it. */}
      <Reanimated.View pointerEvents="box-none" style={[styles.fill, slide]}>
        {children}
      </Reanimated.View>
    </LayoutAnimationConfig>
  );
}

const styles = StyleSheet.create({
  canvas: { flex: 1, overflow: 'hidden' },
  fill: StyleSheet.absoluteFill,
  flex: { flex: 1 },
  home: { position: 'absolute', left: 0, right: 0 },
  // Over the sheet and the top slot, while the circle comes home.
  over: { zIndex: 1 },
  // Its glyph sits where the page edge puts it; the target around it
  // reaches a little nearer the screen's edge.
  cornerAnchor: {
    position: 'absolute',
    right: space.xl - CORNER_REACH,
    width: CORNER_ROOM,
    height: STATUS_ROW,
  },
  corner: {
    position: 'absolute',
    top: -(STATUS_ROW + 1),
    right: 0,
    height: STATUS_ROW,
    justifyContent: 'center',
  },
  topSlot: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  sheet: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  sheetFace: {
    flex: 1,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.pane,
    borderTopRightRadius: radius.pane,
  },
  detailSlot: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  settings: { flex: 1, backgroundColor: colors.background },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: colors.background },
});
