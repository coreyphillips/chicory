import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { spokenValue } from '../../design/spoken';
import { haptics } from '../../design/haptics';
import { colors, radius, space, type, MIN_TARGET } from '../../theme';

export function useExpired(until?: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => tick(n => n + 1), until - Date.now() + 10);
    return () => clearTimeout(timer);
  }, [until]);
  return !!until && until <= Date.now();
}
export function AssetButton({
  label,
  detail,
  style,
  onPress,
  children,
  disabled = false,
  selected,
}: React.PropsWithChildren<{
  label: string;
  detail?: string;
  style?: StyleProp<ViewStyle>;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
}>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={spokenValue(detail)}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={() => {
        haptics.tick();
        onPress();
      }}
      style={({ pressed }) => [styles.tap, style, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}
export function Details({ rows }: { rows: [string, string][] }) {
  return (
    <View style={styles.details}>
      {rows.map(([title, text]) => (
        <View key={title} style={styles.line} accessible>
          <Text style={styles.small}>{title}</Text>
          <Text style={styles.right}>{text}</Text>
        </View>
      ))}
    </View>
  );
}
export const styles = StyleSheet.create({
  backdrop: { flex: 1 },
  veil: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.64)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.pane,
    borderTopRightRadius: radius.pane,
    borderColor: colors.line,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  body: { paddingHorizontal: space.lg, gap: space.md },
  handle: {
    backgroundColor: colors.line,
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: space.sm,
  },
  title: { ...type.title, color: colors.text },
  tap: {
    minHeight: MIN_TARGET,
    minWidth: MIN_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pressed: { opacity: 0.6 },
  bold: { ...type.body, color: colors.text, fontWeight: '600' },
  right: {
    ...type.body,
    fontWeight: '600',
    color: colors.text,
    textAlign: 'right',
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  small: { ...type.whisper, color: colors.muted, flexShrink: 1 },
  reverse: { ...type.title, color: colors.primary },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.xs,
  },
  item: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: space.xs,
    minHeight: 66,
    paddingVertical: space.sm,
    borderColor: colors.line,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  coin: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.primarySoft,
  },
  gold: { backgroundColor: colors.warningSoft },
  initial: { ...type.word, color: colors.primary },
  btc: { color: colors.warning },
  identity: { flex: 1, gap: space.xxs },
  track: {
    height: 7,
    flex: 1,
    backgroundColor: colors.line,
    borderRadius: radius.round,
  },
  filled: { backgroundColor: colors.primary },
  box: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    alignItems: 'flex-start',
    gap: space.xxs,
    borderRadius: radius.md,
    padding: space.sm,
    backgroundColor: colors.raised,
    borderWidth: 1,
    borderColor: colors.line,
  },
  details: {
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
    gap: space.sm,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.md,
    backgroundColor: colors.raised,
    borderRadius: radius.md,
  },
  amount: {
    ...type.title,
    flex: 1,
    color: colors.text,
    paddingVertical: space.md,
  },
});
