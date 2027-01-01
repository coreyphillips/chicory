import { WalletLocationContext } from '../../components/WalletLocationContext';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Activity } from '@beignet/wallet-core';
import { copy } from '../../design/copy';
import { coinsStay } from '../../holding';
import { SendScreen } from '../../screens/Send';
import type { SendHandle } from '../../screens/Send';
import type { RegionProps } from '../../stage/Canvas';
import { MINI_STRIP, STATUS_ROW } from '../../stage/layout';
import { Arriving } from '../../stage/panes/Arriving';
import { usePaneActive } from '../../stage/panes/Pane';
import { SceneSlot } from '../../stage/panes/SceneSlot';
import {
  useIsCurrentScene,
  useResponder,
  useSceneBack,
  useStage,
} from '../../stage/StageContext';
import type { ScanSource } from '../../stage/scene';
import { useScanReceiver } from '../../stage/useScanReceiver';
import { anyPrimaryConnected, isTestNetwork } from '../home/visual';
import type { Origin } from './RequestEntry';

/**
 * Send, in the top slot under the status row and the mini strip. `prefill`
 * carries the incoming request. Its source travels with it so Send can
 * apply the user's Auto-pay settings to camera and terminal reads.
 *
 * `sceneKey` is the key of the scene this Send is. A scan started from this
 * Send delivers its code here: the receiver is armed by this Send's own scan
 * button and stays registered, through `useIsCurrentScene(sceneKey)`, while
 * the overlay covers the pane (REDESIGN.md 2.3). Android back steps from the
 * review to compose before the stage closes the scene. A completed payment
 * goes home on its own, and a held one opens the payment it waits on.
 * Amounts follow the balance: hidden while it is, and in its unit. On a
 * test network slate stands in for bloom, as it does across the canvas.
 *
 * Send lays no ground of its own: the canvas's backdrop shows through, with
 * the tints the screen asks for, honey while an outcome is unknown and a
 * radish flash as a payment fails (REDESIGN.md 3.2, G3).
 *
 * It is for one unit. Should the wallet come to hold another, it starts afresh,
 * as Receive does. The sats of a wallet that holds an asset are what is under
 * its units, so they are not read, and nothing waits for a primary that is
 * away: a primary gives few prices, and each is asked for by a tap.
 */
export function SendScene({
  prefill,
  client,
  snapshot,
  stale,
  opening = false,
  primaryExpected = false,
  session,
  view,
  sceneKey,
  source,
}: RegionProps & {
  sceneKey: number;
  prefill: string;
  source?: ScanSource;
}) {
  const { actions, state, dispatch, felt, responders } = useStage();
  const insets = useSafeAreaInsets();
  const screen = useRef<SendHandle>(null);
  const current = useIsCurrentScene(sceneKey);

  // An old balance closes Send's gate, which Send feels, logs and says
  // itself, while Home waits for it to go (REDESIGN.md rule 4). So the state
  // counts as felt for the wallet from then on, and Home, back in front
  // while it still holds, owes nothing more for it: it is felt once across
  // both. While the wallet is still opening the gate stays open and Send
  // waits for the live read instead, so nothing is felt then.
  const { unit, assetSend: limit } = snapshot;
  const asset = unit && unit !== 'unknown' ? unit : null;
  // While something stops it for now, how much can be sent is not known, and
  // whoever asks for a review is told why.
  const sendableUnits = limit?.reason ? null : limit?.maxUnits;
  const readOnly = React.useContext(WalletLocationContext)?.readOnly;
  const gated = stale && !opening;
  const wallet = snapshot.wallet.id;
  useEffect(() => {
    felt.set(wallet, 'stale', gated);
  }, [felt, wallet, gated]);

  // Armed from the scan button until the overlay it opened closes, so only
  // a scan this Send asked for fills in its request.
  const [armed, setArmed] = useState(false);
  const scanOpen = state.overlay?.name === 'scan';
  useEffect(() => {
    if (armed && !scanOpen) setArmed(false);
  }, [armed, scanOpen]);
  const scan = useCallback(
    (origin: Origin | null) => {
      setArmed(true);
      actions.openScan(origin ?? undefined);
    },
    [actions],
  );
  useScanReceiver(
    useCallback(
      (code: string, scanSource: ScanSource) =>
        screen.current?.receive(code, scanSource),
      [],
    ),
    current && armed,
  );
  useSceneBack(() => screen.current?.back() ?? false, usePaneActive());
  // A link for the request this Send is already on changes nothing here: a
  // tag read a second time must not start the review over
  // (docs/TAP-TO-PAY.md).
  useResponder(
    responders.link,
    useCallback(
      (request: string) => screen.current?.holds(request) ?? false,
      [],
    ),
    current,
  );

  // Send opens no payment's detail itself, so a held payment opens by way
  // of Activity, which does. Back from its detail then returns to the
  // history the payment sits in.
  const openHeld = useCallback(
    (item: Activity) => {
      dispatch({ type: 'open', scene: { name: 'activity' } });
      dispatch({ type: 'open', scene: { name: 'detail', item, from: null } });
    },
    [dispatch],
  );

  return (
    <Arriving>
      {/* The balance rests here as the mini strip, so Send leaves it
          clear. */}
      <View style={styles.mini} />
      <View style={styles.fill}>
        <SceneSlot label={copy.scene.send} offset={STATUS_ROW + MINI_STRIP}>
          <View style={[styles.fill, { paddingBottom: insets.bottom }]}>
            <SendScreen
              key={asset?.assetId ?? ''}
              ref={screen}
              client={client}
              initialRequest={prefill}
              source={source}
              disabled={gated || readOnly}
              opening={opening}
              {...(asset
                ? { asset, sendableUnits }
                : {
                    primaryConnected: anyPrimaryConnected(snapshot),
                    primaryExpected,
                    balance: snapshot.balance,
                    hold: snapshot.fundingHold,
                    coinsStay: coinsStay(snapshot),
                  })}
              quoteRevision={snapshot.updatedAt}
              activity={snapshot.activity}
              onActivity={actions.openActivity}
              onRefresh={session.refresh}
              onBusy={actions.setBusy}
              onScan={scan}
              onDetail={openHeld}
              onDone={actions.home}
              masked={view.hidden}
              unit={view.unit}
              symbol={view.symbol}
              test={isTestNetwork(snapshot.wallet.network)}
              network={snapshot.wallet.network}
              leaving={!current}
            />
          </View>
        </SceneSlot>
      </View>
    </Arriving>
  );
}

const styles = StyleSheet.create({
  mini: { height: MINI_STRIP },
  fill: { flex: 1 },
});
