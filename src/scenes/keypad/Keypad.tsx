import React, { memo, useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AccessibilityActionEvent } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { copy } from '../../design/copy';
import { Glyph } from '../../design/glyphs';
import { haptics } from '../../design/haptics';
import { palette } from '../../design/palette';
import { riseIn } from '../../motion/presets';
import { overlap, springs } from '../../motion/tokens';
import { useMotionPrefs } from '../../motion/useMotionPrefs';
import { usePaneActive } from '../../stage/panes/Pane';
import { type as typography } from '../../theme';
import { keyIdle } from './keys';
import type { KeyName, pointKey } from './keys';

/**
 * 1 to 9, then a blank, 0 and backspace (REDESIGN.md 5, Keypad). The blank is
 * where an asset that has decimals has its point.
 */
const ROWS: (KeyName | null)[][] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  [null, '0', 'back'],
];

/**
 * The rows rise in after the scene has started to arrive, one after another
 * (REDESIGN.md 7, T1).
 */
const FIRST_ROW_MS = 120;
const ROW_STEP_MS = 30;

/** Holding backspace this long clears the whole amount. */
export const CLEAR_AFTER_MS = 450;

/**
 * The hold that clears, as an action a screen reader can take: TalkBack
 * offers it as double tap and hold, which it cannot pass through as a touch,
 * and VoiceOver lists it among the actions by its label.
 */
const CLEAR_ACTIONS = [
  { name: 'longpress' as const, label: copy.keypad.clear },
];

const KEY_HEIGHT = 60;

/**
 * Lets a key be pressed while another is held. The gesture handler's button
 * takes `exclusive` and its Pressable hands it on, but its types leave it
 * out, and it is on unless told otherwise. On Android it also takes the patch
 * in `patches/`: as published, a button is refused while anything else is
 * being touched, whatever this says.
 */
const SHARED = { exclusive: false } as object;

/**
 * How far a finger may slide off a key and still press it, as React Native's
 * own Pressable allows. Without it a press that slips over the edge is lost.
 */
const SLIP = { top: 20, left: 20, right: 20, bottom: 30 };

/**
 * One key: a button labelled with its digit, or backspace and the point with
 * their words.
 * While it would do nothing, as zero and backspace do to an empty amount
 * (`idle`), it is dimmed and disabled, and a screen reader hears so.
 *
 * Its pressed disc always springs back. A key can go idle under the finger,
 * as backspace does when holding it clears the amount, and a release that
 * waited for the key to be live again would leave the disc up on a key
 * that does nothing.
 *
 * It is the gesture handler's Pressable, told to share the touch (`SHARED`),
 * so each finger is heard on its own. React Native's gives the touch to one
 * key at a time, so a second thumb that landed before the first had lifted
 * was never heard: 5 then 0, typed quickly, entered 5.
 */
const Key = memo(function KeyView({
  name,
  live: inUse,
  idle,
  onKey,
  onClear,
}: {
  name: KeyName;
  live: boolean;
  idle: boolean;
  onKey: (key: KeyName) => void;
  onClear: () => void;
}) {
  const live = inUse && !idle;
  const { reduced } = useMotionPrefs();
  const pressed = useSharedValue(0);
  // The disc springs in behind the key; under Reduce Motion it only fades.
  const disc = useAnimatedStyle(
    () => ({
      opacity: pressed.get(),
      transform: [{ scale: reduced ? 1 : 0.6 + 0.4 * pressed.get() }],
    }),
    [reduced],
  );
  const back = name === 'back';
  const point = name === 'point';
  const release = () => pressed.set(withSpring(0, springs.snap));
  useEffect(() => {
    if (!live) pressed.set(withSpring(0, springs.snap));
  }, [live, pressed]);
  return (
    <Pressable
      {...SHARED}
      pressRetentionOffset={SLIP}
      accessible
      accessibilityRole="button"
      accessibilityLabel={
        back
          ? copy.keypad.backspace
          : point
          ? copy.amount.point
          : copy.keypad.digits[Number(name)]
      }
      accessibilityHint={back ? copy.keypad.backspaceHint : undefined}
      accessibilityState={{ disabled: !live }}
      disabled={!live}
      onPressIn={
        live
          ? () => {
              haptics.tick();
              pressed.set(withSpring(1, springs.snap));
            }
          : undefined
      }
      onPressOut={release}
      onPress={live ? () => onKey(name) : undefined}
      onLongPress={live && back ? onClear : undefined}
      accessibilityActions={back ? CLEAR_ACTIONS : undefined}
      onAccessibilityAction={
        live && back
          ? (event: AccessibilityActionEvent) => {
              if (event.nativeEvent.actionName === 'longpress') onClear();
            }
          : undefined
      }
      delayLongPress={CLEAR_AFTER_MS}
      style={styles.key}
    >
      <Reanimated.View style={[styles.disc, disc]} />
      {back ? (
        <Glyph
          name="backspace"
          size={26}
          color={idle ? palette.dust : palette.steam}
        />
      ) : (
        <Text
          style={[styles.digit, idle && styles.idle]}
          maxFontSizeMultiplier={1.2}
        >
          {point ? '.' : name}
        </Text>
      )}
    </Pressable>
  );
});

/**
 * The amount keypad, in place of the system keyboard (REDESIGN.md 10.3). It
 * only reports keys: `onKey` for a digit, a point or backspace, `onClear`
 * when backspace is held. What a key does to the amount is the caller's.
 *
 * The container is labelled "Amount keypad", each digit with its digit and
 * backspace with its own words, which is how the suites find and press them.
 * Holding backspace clears the amount, and a screen reader clears it with
 * backspace's `longpress` action. While the amount is `blank`, zero and
 * backspace do nothing, so they are disabled until a digit comes. The point is
 * on the pad of an asset that has decimals, and disabled once the amount has
 * one (`pointKey`).
 * While `disabled`, or while its pane is out of use, no key takes a touch.
 */
export const Keypad = memo(function KeypadView({
  onKey,
  onClear,
  blank = false,
  point = 'none',
  disabled = false,
}: {
  onKey: (key: KeyName) => void;
  onClear: () => void;
  /** The amount has no digit but zeros yet. */
  blank?: boolean;
  /** Whether the pad has a point, and one that can be pressed. */
  point?: ReturnType<typeof pointKey>;
  disabled?: boolean;
}) {
  const live = usePaneActive() && !disabled;
  return (
    <View
      accessibilityLabel={copy.keypad.label}
      accessibilityState={{ disabled }}
      style={styles.pad}
    >
      {ROWS.map((row, index) => (
        <Reanimated.View
          key={index}
          entering={riseIn(overlap.rise, FIRST_ROW_MS + index * ROW_STEP_MS)}
          style={styles.row}
        >
          {row.map(slot => {
            const name = slot ?? (point === 'none' ? null : 'point');
            return name ? (
              <Key
                key={name}
                name={name}
                live={live}
                idle={
                  name === 'point' ? point === 'idle' : keyIdle(blank, name)
                }
                onKey={onKey}
                onClear={onClear}
              />
            ) : (
              <View key="blank" style={styles.key} />
            );
          })}
        </Reanimated.View>
      ))}
    </View>
  );
});

Keypad.displayName = 'Keypad';

const styles = StyleSheet.create({
  pad: { alignSelf: 'stretch' },
  row: { flexDirection: 'row' },
  key: {
    flex: 1,
    height: KEY_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disc: {
    position: 'absolute',
    width: KEY_HEIGHT,
    height: KEY_HEIGHT,
    borderRadius: KEY_HEIGHT / 2,
    backgroundColor: palette.mocha,
  },
  digit: { ...typography.keypad, color: palette.cream },
  idle: { color: palette.dust },
});
