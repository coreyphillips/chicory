import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type {
  LayoutChangeEvent,
  StyleProp,
  TextStyle,
  ViewStyle,
} from 'react-native';
import type { PropsWithChildren, ReactNode, Ref } from 'react';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import type { Activity } from '@beignet/wallet-core';
import { isAsset, isKnown } from '../../amount';
import type { Amount, AssetAmount } from '../../amount';
import { copy } from '../../design/copy';
import { Glyph } from '../../design/glyphs';
import { haptics } from '../../design/haptics';
import { palette } from '../../design/palette';
import { fitUnits } from '../../glyphs/fitUnits';
import { InlineSign, inlineAmount } from '../../glyphs/InlineAmount';
import { StatusRing } from '../../glyphs/StatusRing';
import { Whisper } from '../../glyphs/Whisper';
import { riseIn } from '../../motion/presets';
import { curves, overlap } from '../../motion/tokens';
import { useBuild } from '../../stage/panes/Build';
import { usePaneActive } from '../../stage/panes/Pane';
import type { Rect } from '../../stage/scene';
import { dateLabel, radius, space, type as typography } from '../../theme';
import type { Unit } from '../../theme';
import {
  NOTE_GAP,
  ROW_BAND,
  ROW_GAP,
  ROW_HEIGHT,
  ROW_OPEN,
  ROW_RING,
  activityStatus,
  timeLabel,
} from './model';
import type { Band } from './model';
import { measureNode, registerRow } from './rowRects';
import type { RowNode } from './rowRects';
import { rowBeat, rowReturn } from './sheet';
import {
  EXPIRED_OPACITY,
  RAIL_GLYPH,
  amountVisual,
  figureOf,
  railOf,
  ringFlags,
  ringVisual,
} from './visual';
import type { AmountVisual } from './visual';

/**
 * What the list tells the rows it draws: whether a payment has been shown
 * before, so only a new one arrives with a fade, and that rows here register
 * where they are, for a detail to grow out of. On the sheet, `back` is the
 * clock of the rows coming back in as the canvas returns home from Send or
 * Receive (`rowReturn`), which each row reads by its place in the list, and
 * `lifted` is the payment whose detail is open, whose row steps out at once:
 * its ring and amount are the ones flying to the detail's header (T4).
 */
export interface RowList {
  seen: (id: string) => boolean;
  back?: SharedValue<number>;
  lifted?: SharedValue<string>;
}

export const RowListContext = createContext<RowList | null>(null);

/** How far a new payment falls into place from above. */
const ARRIVE = -8;

/** The strike through a failed or expired amount draws over this long. */
const STRIKE_MS = 300;
/** The size a row's amount is set at, and how far its text grows. */
const FIGURE_SIZE = typography.row.fontSize;
const TEXT_SCALE = 1.4;
/** The size of the note, and of the unit beside the amount. */
const NOTE_SIZE = typography.meta.fontSize;
/** About as wide as the time on the right ever is, before the text grows. */
const TIME_WIDTH = 56;

const TONES: Record<AmountVisual['tone'], string> = {
  sage: palette.sage,
  cream: palette.cream,
  steam: palette.steam,
  dust: palette.dust,
};

/**
 * One payment (REDESIGN.md 6, Activity row): its ring on the left, the amount
 * and the note in the middle, and the time over the rail it took on the
 * right. The engine's title only goes to a screen reader.
 *
 * The amount is the payment's own, `amount`, which may be in an asset
 * (`amountsOf`): its figures and its name step down until they fit the middle.
 * A switch between bitcoin and an asset shows what it got, over what it
 * `gave`.
 *
 * Memoized, and its `onPress` takes the row it belongs to, and where the row
 * is on screen when that can be measured, for the detail to grow out of.
 * A per-row closure is a new prop on every render of the list, which defeats
 * the memo; handing the item back lets every call site pass one stable
 * handler.
 */
export const ActivityRow = React.memo(function ActivityRowItem({
  item,
  amount = item.amountSats,
  gave,
  privateNote,
  onPress,
  hidden = false,
  unit = 'sats',
  symbol = false,
  band,
  test = false,
  index = 0,
}: {
  item: Activity;
  /** What it moved, where that is not the item's own sats. */
  amount?: Amount;
  /** The other side of a switch, which `amount` was got for. */
  gave?: Amount;
  privateNote?: string;
  onPress: (item: Activity, rect?: Rect) => void;
  hidden?: boolean;
  unit?: Unit;
  /** Sats are drawn as `₿2,000` (`unitAffixes`). */
  symbol?: boolean;
  /** Pinned to the honey band at the top of the list, and where in it. */
  band?: Band;
  /** On a test network, whose rings are slate where they would be bloom. */
  test?: boolean;
  /** Where the row sits in the list, for the rows to stagger in by. */
  index?: number;
}) {
  const list = useContext(RowListContext);
  const ref = useRef<RowNode>(null);
  // Decided once, as the row mounts. As the canvas builds in, each row in
  // the list rises in on the rows' beat, 30ms after the one above (R-1 and
  // R-3). Otherwise only a payment the list has not shown before arrives,
  // falling into place; one scrolled back into view does not.
  const build = useBuild();
  const [entering] = useState(() =>
    list && build
      ? riseIn(
          overlap.rise,
          rowBeat(build.beats, index, Date.now() - build.began),
        )
      : list && !list.seen(item.id)
      ? riseIn(ARRIVE)
      : undefined,
  );
  // Coming back home from Send or Receive, the rows come back in one after
  // another (T1, reversed).
  const back = list?.back;
  const lifted = list?.lifted;
  const id = item.id;
  const returning = useAnimatedStyle(
    () => ({
      opacity:
        lifted && lifted.get() === id
          ? 0
          : back
          ? rowReturn(back.get(), index)
          : 1,
    }),
    [back, lifted, id, index],
  );
  useEffect(
    () => (list ? registerRow(item.id, ref) : undefined),
    [list, item.id],
  );

  const status = activityStatus(item);
  const ring = ringVisual(item);
  const look = amountVisual(item);
  const figure = figureOf(amount, unit, symbol, hidden);
  // An amount that is not known went neither way.
  const sign = hidden || !isKnown(amount) ? null : look.sign;
  const style = [
    styles.figure,
    { color: TONES[look.tone], fontWeight: look.weight },
  ];
  const label = hidden
    ? copy.activity.rowHidden(item.title, status)
    : look.open
    ? copy.activity.rowOpen(item.title, status)
    : gave !== undefined
    ? copy.activity.rowSwitch(item.title, gave, amount, status)
    : copy.activity.row(item.title, amount, status);
  const note = privateNote || item.description;
  // What a switch gave stands before its note, on the one line a row has room
  // for under its amount. Nothing went if the switch was not made.
  const went =
    hidden || look.struck || gave === undefined || !isKnown(gave)
      ? undefined
      : gave;
  const after = note ? (
    <Text>
      {' · '}
      <Text>{note}</Text>
    </Text>
  ) : null;
  const value = [
    ...ringFlags(ring),
    note,
    dateLabel(item.timestamp),
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <Reanimated.View entering={entering}>
      <Reanimated.View style={returning}>
        <RowPress
          rowRef={ref}
          // Hiding the balance has to hide it from the screen reader too, or
          // the amount is simply announced out loud instead of shown.
          label={label}
          value={value}
          onPress={() => onPress(item, measureNode(ref.current) ?? undefined)}
          band={band}
          expired={item.status === 'expired'}
        >
          {/* Held, the ring whispers what it shows (REDESIGN.md rule 3). */}
          <Whisper label={[status, ...ringFlags(ring)].join('. ')}>
            <StatusRing size={ROW_RING} visual={ring} test={test} />
          </Whisper>
          <View style={styles.middle}>
            {look.open ? (
              <Glyph name="infinity" size={ROW_OPEN} color={TONES[look.tone]} />
            ) : isAsset(amount) && !hidden ? (
              <UnitLine
                amount={amount}
                sign={look.sign}
                size={FIGURE_SIZE}
                style={style}
              >
                <Strike struck={look.struck} />
              </UnitLine>
            ) : (
              <View style={styles.amount}>
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={TEXT_SCALE}
                  style={style}
                >
                  {figure.prefix ? (
                    // The payment's sign, then the bitcoin sign at its share
                    // of the line, then the figures.
                    <>
                      {sign}
                      <InlineSign prefix={figure.prefix} size={FIGURE_SIZE} />
                      {figure.value}
                    </>
                  ) : sign === null ? (
                    figure.value
                  ) : (
                    `${sign}${figure.value}`
                  )}
                  {/* A BTC amount's trailing zeros, in dust, as the hero. */}
                  {figure.dim ? (
                    <Text style={styles.dim}>{figure.dim}</Text>
                  ) : null}
                  {figure.suffix ? (
                    <Text style={styles.unit}> {figure.suffix}</Text>
                  ) : null}
                </Text>
                <Strike struck={look.struck} />
              </View>
            )}
            {went !== undefined && isAsset(went) ? (
              <UnitLine
                amount={went}
                sign="−"
                size={NOTE_SIZE}
                style={styles.note}
                after={after}
              />
            ) : went !== undefined || note ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={TEXT_SCALE}
                style={styles.note}
              >
                {went === undefined ? (
                  note
                ) : (
                  <>
                    −{inlineAmount(went, unit, symbol, NOTE_SIZE)}
                    {after}
                  </>
                )}
              </Text>
            ) : null}
          </View>
          <View style={styles.side}>
            <Text maxFontSizeMultiplier={TEXT_SCALE} style={styles.time}>
              {timeLabel(item.timestamp)}
            </Text>
            <Glyph
              name={RAIL_GLYPH[railOf(item)]}
              size={14}
              color={palette.dust}
            />
          </View>
        </RowPress>
      </Reanimated.View>
    </Reanimated.View>
  );
});
ActivityRow.displayName = 'ActivityRow';

/**
 * An amount of an asset on a line of the row's middle, set at `size` or as
 * near to it as the middle has room for (`fitUnits`). Until the middle has
 * measured itself it is taken as what the ring and the time leave of the page.
 * `after` follows it as far as there is room, and is cut where there is not.
 */
function UnitLine({
  amount,
  sign,
  size,
  style,
  after = null,
  children,
}: PropsWithChildren<{
  amount: AssetAmount;
  sign: string;
  size: number;
  style: StyleProp<TextStyle>;
  after?: ReactNode;
}>) {
  const { width, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState<number | null>(null);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.width),
    [],
  );
  const scale = Math.min(fontScale, TEXT_SCALE);
  const { value, dim } = figureOf(amount, 'sats');
  // An amount that is not known went neither way.
  const drawn = `${isKnown(amount) ? sign : ''}${value}`;
  const fit = fitUnits(`${drawn}${dim}`, amount.unit, {
    figure: size,
    unit: NOTE_SIZE,
    room:
      room ?? width - 2 * (space.xl + ROW_GAP) - ROW_RING - TIME_WIDTH * scale,
    scale,
  });
  return (
    <View onLayout={measure}>
      <View style={styles.amount}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={TEXT_SCALE}
          style={[style, { fontSize: fit.size }]}
        >
          {drawn}
          {dim ? <Text style={styles.dim}>{dim}</Text> : null}
          {fit.label ? (
            <Text style={[styles.unit, { fontSize: fit.unit }]}>
              {' '}
              {fit.label}
            </Text>
          ) : null}
          {after}
        </Text>
        {children}
      </View>
    </View>
  );
}

/** How the wash behind a row comes in under a finger, and goes after it. */
const WASH_IN_MS = 90;
const WASH_OUT_MS = 220;
/** A finger that sets off to scroll within this long never lights a row. */
const WASH_AFTER_MS = 60;

/**
 * The part of a row that answers a finger. It alone knows whether its pane
 * is in use, which changes on every trip to another scene and back, so those
 * redraw this and not the ring, the amount and the note inside it.
 *
 * Under a finger a wash fades in behind the row, as wide and as round as the
 * honey band, and fades out after it.
 */
function RowPress({
  rowRef,
  label,
  value,
  onPress,
  band,
  expired,
  children,
}: PropsWithChildren<{
  rowRef: Ref<RowNode>;
  label: string;
  value: string;
  onPress: () => void;
  band?: Band;
  expired: boolean;
}>) {
  const live = usePaneActive();
  const lit = useSharedValue(0);
  const wash = useAnimatedStyle(() => ({ opacity: lit.get() }));
  const press = () => {
    haptics.tick();
    onPress();
  };
  return (
    <Pressable
      ref={rowRef}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={copy.activity.rowHint}
      accessibilityValue={{ text: value }}
      unstable_pressDelay={WASH_AFTER_MS}
      onPressIn={() => lit.set(withTiming(1, { duration: WASH_IN_MS }))}
      onPressOut={() => lit.set(withTiming(0, { duration: WASH_OUT_MS }))}
      onPress={live ? press : undefined}
      style={[
        styles.row,
        band && [styles.band, BANDS[band]],
        expired && styles.expired,
      ]}
    >
      <Reanimated.View
        pointerEvents="none"
        style={[styles.wash, band ? styles.washBand : null, wash]}
      />
      {children}
    </Pressable>
  );
}

/**
 * A line through an amount that never moved. It draws across when a payment
 * fails or expires on screen, and is simply there for one that already had.
 */
function Strike({ struck }: { struck: boolean }) {
  const reach = useSharedValue(struck ? 1 : 0);
  useEffect(() => {
    reach.set(
      withTiming(struck ? 1 : 0, {
        duration: STRIKE_MS,
        easing: curves.standard,
      }),
    );
  }, [struck, reach]);
  const style = useAnimatedStyle(() => ({
    transform: [{ scaleX: reach.get() }],
  }));
  return (
    <Reanimated.View pointerEvents="none" style={[styles.strike, style]} />
  );
}

const BANDS: Record<Band, ViewStyle> = {
  solo: { borderRadius: radius.md },
  start: { borderTopLeftRadius: radius.md, borderTopRightRadius: radius.md },
  middle: {},
  end: {
    borderBottomLeftRadius: radius.md,
    borderBottomRightRadius: radius.md,
  },
};

const styles = StyleSheet.create({
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: ROW_GAP,
  },
  // The honey band runs a little wider than the rows, so what sits in it
  // still lines up with the rows below.
  band: {
    marginHorizontal: -ROW_BAND,
    paddingHorizontal: ROW_BAND,
    backgroundColor: palette.honeyWash,
  },
  expired: { opacity: EXPIRED_OPACITY },
  wash: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -ROW_BAND,
    right: -ROW_BAND,
    borderRadius: radius.md,
    backgroundColor: palette.mocha,
  },
  // The band already reaches that far.
  washBand: { left: 0, right: 0 },
  middle: { flex: 1, gap: NOTE_GAP, justifyContent: 'center' },
  amount: { alignSelf: 'flex-start' },
  figure: { ...typography.row },
  dim: { color: palette.dust },
  unit: { ...typography.meta, color: palette.steam, fontWeight: '400' },
  strike: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    height: 1.5,
    borderRadius: 1,
    backgroundColor: palette.dust,
    transformOrigin: 'left',
  },
  note: { ...typography.meta, color: palette.steam },
  side: { alignItems: 'flex-end', gap: space.xxs },
  time: { ...typography.meta, color: palette.steam },
});
