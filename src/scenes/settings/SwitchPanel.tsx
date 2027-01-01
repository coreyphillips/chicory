import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { assetMessage } from '@beignet/wallet-core';
import type {
  AssetUnit,
  Conversion,
  ConversionReview,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { unitLabel, unitName } from '../../amount';
import type { Amount } from '../../amount';
import { announce } from '../../design/announce';
import { copy } from '../../design/copy';
import { Glyph } from '../../design/glyphs';
import { haptics } from '../../design/haptics';
import { palette } from '../../design/palette';
import { ExpiryRing } from '../../glyphs/ExpiryRing';
import { HoldButton } from '../../glyphs/HoldButton';
import { isStopped, waitOf } from '../../holding';
import { dropOut, riseIn } from '../../motion/presets';
import { overlap } from '../../motion/tokens';
import { useNow } from '../../services/clock';
import { errorMessage } from '../../services/useWalletSession';
import { usePaneActive } from '../../stage/panes/Pane';
import { amountText, space, type } from '../../theme';
import type { Unit } from '../../theme';
import type { Switching } from '../../useSwitch';
import { sideOf } from '../activity/visual';
import { aboutHours } from './heldChannelModel';
import { useSettingsHost } from './host';
import { saysUnit } from './hubModel';
import {
  Action,
  Body,
  CopyLine,
  Line,
  Link,
  Note,
  Row,
  testNetwork,
  wholeWords,
} from './ui';
import type { NoteTone } from './ui';
import { UnitPanel } from './UnitPanel';
import type { UnitPanelProps } from './UnitPanel';

const words = copy.settings.switching;

/** Why nothing can be asked for or agreed to now. */
const Blocked = ({ why }: { why: string }) => (
  <Note tone={why === words.waiting ? 'pending' : 'info'}>{why}</Note>
);

/** The ring round the hold. */
const RING = 104;

/** What a unit is called on a control: an asset by its ticker or its ID. */
const calledIn = (unit: AssetUnit | null, name: (unit: AssetUnit) => string) =>
  unit ? name(unit) : words.bitcoin;

/**
 * The price of a switch, and the hold that agrees to it: what the wallet gives
 * and about what it gets, the fee and who pays it, what stays as bitcoin, and
 * that the wallet pays and is paid nothing meanwhile. Its amounts are always
 * shown, as a review's are, whatever the balance's mask: it is drawn on a tap
 * alone.
 *
 * The hold is Send's (REDESIGN.md rule 5 and 5, HoldButton), inside the ring of
 * the price's time, and says the whole price to a screen reader. Once the price
 * has run out, or while the wallet does not answer, there is no hold. The one
 * that was made turns to an orbit until the wallet has answered it.
 *
 * It is keyed by the review, so the ring of a new one starts whole.
 */
function Price({
  review,
  blocked,
  starting,
  face,
  symbol,
  test,
  onHold,
  onAgain,
  onBack,
}: {
  review: ConversionReview;
  blocked: string | null;
  starting: boolean;
  face: Unit;
  symbol: boolean;
  test: boolean;
  onHold: () => void;
  onAgain: () => void;
  onBack: () => void;
}) {
  const { getsAbout, feeSats, expiresAt, keepsSats, receiveUnits } = review;
  const target = getsAbout.unit;
  const [gives, gets] = [sideOf(review.gives), sideOf(getsAbout)];
  const [shownAt] = useState(() => Date.now());
  const now = useNow(1000, !starting);
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const label = words.hold(calledIn(target, unitLabel));
  const text = (amount: Amount) => amountText(amount, face, symbol);
  const line = (name: string, amount: Amount, focus = false) => (
    <Line
      label={name}
      value={text(amount)}
      said={copy.amount.spoken(amount)}
      focus={focus}
    />
  );
  // What the person is to know before the hold, drawn and heard.
  const nothing = !target && getsAbout.sats === 0;
  const own = review.feeFromBalanceSats ?? 0;
  const cautions = (written: (amount: Amount) => string) => [
    ...(own > 0 ? [words.feeFromBalance(written(own))] : []),
    ...(nothing ? [words.nothingBack] : []),
    ...review.warnings.map(({ message }) => message),
  ];
  const spoken = cautions(copy.amount.spoken);
  const summary = [
    words.said(
      copy.amount.spoken(gives),
      copy.amount.spoken(gets),
      copy.amount.spoken(feeSats),
      own === 0,
    ),
    ...spoken,
  ].join(' ');
  return (
    <Reanimated.View
      entering={riseIn(overlap.rise, overlap.enterDelay)}
      exiting={dropOut(8)}
      style={styles.stack}
    >
      {line(copy.settings.holds.gives, gives, true)}
      {line(words.gets, gets)}
      {line(own > 0 ? words.fee : words.feeWithin, feeSats)}
      {target && keepsSats ? line(words.keeps, keepsSats) : null}
      {target && receiveUnits !== undefined
        ? line(words.receives, { unit: target, units: receiveUnits })
        : null}
      {target ? (
        <>
          <CopyLine
            label={copy.settings.holds.id}
            value={target.assetId}
            shown={target.assetId.match(/.{1,4}/g)?.join(' ')}
            copyLabel={copy.settings.holds.copyId}
            copiedLabel={copy.settings.holds.copied}
          />
          <Note>{words.compare}</Note>
        </>
      ) : null}
      {target && keepsSats ? <Note>{words.keepsNote}</Note> : null}
      {nothing ? null : <Note>{words.setByPrimary}</Note>}
      <Note glyph="clock">{words.wait}</Note>
      {cautions(text).map((caution, index) => (
        <Note key={caution} tone="warning" said={spoken[index]}>
          {caution}
        </Note>
      ))}
      {starting || (left > 0 && !blocked) ? (
        <View style={styles.hold}>
          <View style={styles.ring}>
            {starting ? null : (
              <View pointerEvents="none" style={styles.around}>
                <ExpiryRing
                  size={RING}
                  expiresAt={expiresAt}
                  createdAt={shownAt}
                  test={test}
                />
              </View>
            )}
            <HoldButton
              accessibilityLabel={words.hold(calledIn(target, unitName))}
              accessibilityHint={words.holdHint}
              accessibilityValue={{
                text: starting ? summary : `${summary} ${words.lasts(left)}`,
              }}
              onCommit={onHold}
              warning={spoken.length > 0}
              busy={starting}
              test={test}
            >
              <Glyph name="swap" size={32} color={palette.cream} />
            </HoldButton>
          </View>
          <Text
            {...wholeWords(label)}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.holdLabel}
          >
            {label}
          </Text>
        </View>
      ) : left > 0 && blocked ? (
        <Blocked why={blocked} />
      ) : (
        <>
          <Note tone="warning">{words.over}</Note>
          <Action
            label={words.again}
            glyph="refresh"
            tone="quiet"
            disabled={!!blocked}
            onPress={onAgain}
          />
        </>
      )}
      {starting ? null : (
        <Link label={words.notNow} tone="steam" onPress={onBack} />
      )}
    </Reanimated.View>
  );
}

/**
 * What the primary node offers, asked for as the row opens and again whenever
 * the wallet answers anew, or why nobody can say it.
 */
function useOffers(ask: () => Promise<AssetUnit[]>, on: boolean) {
  const [offers, setOffers] = useState<AssetUnit[]>();
  const [failure, setFailure] = useState('');
  const turn = useRef(0);
  const load = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    const take = (then: () => void) => mine === turn.current && then();
    setFailure('');
    ask().then(
      list => take(() => setOffers(list)),
      reason => take(() => setFailure(errorMessage(reason))),
    );
  }, [ask]);
  useEffect(() => {
    if (!on) return;
    load();
    return () => {
      turn.current += 1;
    };
  }, [on, load]);
  return { offers, failure, load };
}

/**
 * Why there is no price, or no switch. Where the network fee alone is in the
 * way, the note says it in figures, as a price does, and under it the price can
 * be asked for with that fee. Both stay while it is: whoever tapped there is
 * there when the answer comes, which can be another fee.
 */
function Refused({
  refused,
  asking,
  disabled,
  text,
  onAsk,
}: {
  refused: NonNullable<Switching['refused']>;
  asking: boolean;
  disabled: boolean;
  text: (amount: Amount) => string;
  onAsk: (to: string | null, satPerVbyte: number) => void;
}) {
  const { to, message, high } = refused;
  if (!high) return <Note tone="error">{message}</Note>;
  return (
    <>
      <Note tone="error" said={words.feeHigh(copy.amount.spoken(high.feeSats))}>
        {words.feeHigh(text(high.feeSats))}
      </Note>
      <Action
        label={words.askWithFee}
        glyph="refresh"
        tone="quiet"
        busy={asking}
        disabled={disabled}
        accessibilityHint={words.seeHint}
        onPress={() => onAsk(to, high.satPerVbyte)}
      />
    </>
  );
}

/**
 * What the wallet can switch to: bitcoin first, then each asset that the
 * primary node offers, by its name, its ticker and its ID, since a name proves
 * nothing. From one asset to another it goes by bitcoin, so the others are only
 * named meanwhile.
 *
 * A tap asks for the price of one, and nothing else does: the primary node
 * gives one at a time, and few in a day.
 */
function Targets({
  held,
  switching: { blocked, asking, refused },
  from: { offers, failure, load },
  landOn,
  text,
  onAsk,
}: {
  held: WalletSnapshot['unit'];
  switching: Switching;
  from: ReturnType<typeof useOffers>;
  /** The unit whose row a screen reader is to land on. */
  landOn: string | null | undefined;
  /** An amount as the wallet draws it. */
  text: (amount: Amount) => string;
  onAsk: (to: string | null, satPerVbyte?: number) => void;
}) {
  const heldId = held && held !== 'unknown' ? held.assetId : null;
  const others = offers?.filter(({ assetId }) => assetId !== heldId) ?? [];
  const row = (unit: AssetUnit | null) => {
    const to = unit?.assetId ?? null;
    const label = calledIn(unit, unitLabel);
    // One without a ticker goes by its ID, which is not said twice.
    const id = unit && !label.includes(unit.shortId) ? unit.shortId : null;
    return (
      <Row
        key={to}
        label={label}
        detail={unit ? words.asset(unit.name, id) : undefined}
        said={unit ? words.assetSaid(unit.name, id) : undefined}
        accessibilityLabel={words.see(calledIn(unit, unitName))}
        accessibilityHint={words.seeHint}
        busy={asking === to}
        disabled={!!blocked || asking !== undefined || !!(held && unit)}
        focus={landOn === to}
        onPress={() => onAsk(to)}
      />
    );
  };
  return (
    <View style={styles.stack}>
      <Text accessibilityRole="header" style={styles.heading}>
        {words.heading}
      </Text>
      {blocked ? (
        <Blocked why={blocked} />
      ) : held || others.length > 0 ? (
        <Body>{words.intro}</Body>
      ) : null}
      {refused ? (
        <Refused
          refused={refused}
          asking={asking !== undefined}
          disabled={!!blocked}
          text={text}
          onAsk={onAsk}
        />
      ) : null}
      {held ? row(null) : null}
      {others.map(row)}
      {asking !== undefined ? (
        <Note tone="pending">{words.askingPrice}</Note>
      ) : null}
      {held && others.length > 0 ? <Note>{words.throughBitcoin}</Note> : null}
      {failure ? (
        <>
          <Note tone="warning">{failure}</Note>
          <Link label={words.retry} glyph="refresh" onPress={load} />
        </>
      ) : !offers ? (
        blocked === words.waiting ? null : (
          <Note tone="pending">{words.asking}</Note>
        )
      ) : heldId && others.length === offers.length ? (
        <Note>{words.gone}</Note>
      ) : !held && offers.length === 0 ? (
        <Note>{words.none}</Note>
      ) : null}
    </View>
  );
}

const MINUTE = 60_000;

/**
 * What a switch waits for beside its blocks: wallet-core's words for it, for
 * how long once that is ten minutes, since a server can be away for a moment,
 * and where the person can set another one. Nothing else in the app says it.
 */
function Waits({ code, since }: { code: string; since?: number }) {
  const now = useNow(MINUTE, since !== undefined);
  const minutes = since === undefined ? 0 : Math.round((now - since) / MINUTE);
  const time =
    minutes < 60 ? `about ${minutes} minutes` : aboutHours(minutes / 60);
  return (
    <Note tone="warning">
      {[
        assetMessage(code),
        ...(minutes < 10 ? [] : [words.waited(time)]),
        words.serverThere,
      ].join(' ')}
    </Note>
  );
}

/** How the end of a switch is drawn. One that was not made took nothing. */
const endTone = ({ phase }: Conversion): NoteTone =>
  phase === 'done' ? 'success' : phase === 'closed' ? 'warning' : 'info';

/**
 * What "This wallet holds" opens for a paired wallet that can hold an asset,
 * one thing at a time: a switch that is under way, the price of one that was
 * tapped, or what the wallet holds and what it can switch to.
 *
 * It opens on the list however often it is opened, since a price's amounts are
 * drawn on a tap alone, and that tap finds a price that is still good. What
 * became of a hold waits here for whoever left before it was known: the
 * switch's end, or why there was none.
 *
 * That a switch begins or stops is Home's to say, wherever the person is
 * (`useSafetySignal`). What changes between, what it waits for, and its end, is
 * said and felt here while the row is open, and moves no one's focus.
 */
export function SwitchPanel({
  switching,
  ...wallet
}: UnitPanelProps & { switching: Switching }) {
  const { snapshot, unit: face, symbol } = wallet;
  const { price, starting, ended } = switching;
  const { conversion } = snapshot;
  const live = usePaneActive();
  const host = useSettingsHost();
  const [looking, setLooking] = useState(false);
  const [landOn, setLandOn] = useState<string | null>();
  const [agreed, setAgreed] = useState(false);
  const [checking, setChecking] = useState(false);
  const shown =
    looking && price && (starting || !conversion) ? price : undefined;
  const offers = useOffers(
    switching.offers,
    switching.blocked !== words.waiting && !conversion,
  );
  // What was drawn while the person was here is not said again when they return.
  const { refused, seen } = switching;
  const noticed = useRef(false);
  useEffect(() => {
    if (live) noticed.current = !!(refused || ended);
  }, [ended, live, refused]);
  useEffect(
    () => () => {
      if (noticed.current) seen();
    },
    [seen],
  );

  const ask = (to: string | null, satPerVbyte?: number) => {
    setLandOn(undefined);
    setAgreed(false);
    setLooking(true);
    switching.ask(to, satPerVbyte);
  };
  const back = () => {
    setLandOn(price?.to);
    setLooking(false);
  };
  const hold = async () => {
    if (await switching.start()) setAgreed(true);
    else setLandOn(shown?.to);
  };
  const check = () => {
    setChecking(true);
    switching.check().finally(() => setChecking(false));
  };
  host.useBack(() => {
    back();
    return true;
  }, !!shown && !starting && live);

  const word = conversion ?? ended;
  // Nobody knows whether it still waits while the wallet does not answer.
  const waits =
    conversion && switching.blocked !== words.waiting
      ? waitOf(conversion)
      : null;
  const last = useRef({ word, waits });
  useEffect(() => {
    const before = last.current;
    last.current = { word, waits };
    if (!word || !before.word || word.id !== before.word.id) return;
    const moved =
      word.message !== before.word.message &&
      !(conversion && (isStopped(conversion) || isStopped(before.word)));
    const begins = waits !== null && waits !== before.waits;
    if (!moved && !begins) return;
    if (word.phase === 'done') haptics.success();
    else haptics.soft();
    announce(
      [moved && word.message, begins && assetMessage(waits)]
        .filter(Boolean)
        .join(' '),
    );
  }, [conversion, waits, word]);

  if (shown) {
    return (
      <Price
        key={shown.id}
        review={shown}
        blocked={switching.blocked}
        starting={starting}
        face={face}
        symbol={symbol}
        test={testNetwork(snapshot.wallet.network)}
        onHold={hold}
        onAgain={() => ask(shown.to)}
        onBack={back}
      />
    );
  }
  return (
    <View style={styles.stack}>
      {ended && !conversion ? (
        <Note tone={endTone(ended)}>{ended.message}</Note>
      ) : null}
      {saysUnit(snapshot) ? <UnitPanel {...wallet} landed={agreed} /> : null}
      {waits ? <Waits code={waits} since={conversion?.since} /> : null}
      {conversion?.phase === 'uncertain' ? (
        <Link
          label={words.check}
          glyph="refresh"
          busy={checking}
          onPress={check}
        />
      ) : null}
      {conversion?.held || conversion?.phase === 'stuck' ? (
        <Note>{words.closeThere}</Note>
      ) : null}
      {conversion ? null : (
        <Targets
          held={snapshot.unit}
          switching={switching}
          from={offers}
          landOn={landOn}
          text={amount => amountText(amount, face, symbol)}
          onAsk={ask}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  heading: { ...type.label, color: palette.steam },
  // The hold, centred, with its name under it.
  hold: { alignItems: 'center', gap: space.sm, paddingTop: space.xs },
  ring: {
    width: RING,
    height: RING,
    alignItems: 'center',
    justifyContent: 'center',
  },
  around: { position: 'absolute', top: 0, left: 0 },
  holdLabel: {
    ...type.label,
    fontSize: 15,
    lineHeight: 20,
    color: palette.cream,
    textAlign: 'center',
  },
});
