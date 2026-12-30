import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AssetAmount } from '../../amount';
import { palette } from '../../design/palette';
import { inlineAmount } from '../../glyphs/InlineAmount';
import { Odometer } from '../../glyphs/Odometer';
import { space, type as typography } from '../../theme';

/**
 * What a quote or a request for an asset asks for (REDESIGN.md 6, Receive), or
 * what one in it pays (Send): its units, and under them in steam the sats that
 * the invoice asks its payer for, which are the price. A screen reader hears
 * both from what it stands in.
 */
export function AskedUnits({
  amount,
  payerSats,
  variant,
  symbol,
}: {
  amount: AssetAmount;
  payerSats: number | null;
  variant: 'amount' | 'line';
  /** Sats are drawn as `₿2,000` (`unitAffixes`). */
  symbol: boolean;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.asked}
    >
      <Odometer sats={amount} unit="sats" variant={variant} />
      <Text style={styles.payer} maxFontSizeMultiplier={1.4}>
        {inlineAmount(
          payerSats ?? NaN,
          'sats',
          symbol,
          typography.meta.fontSize,
        )}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  asked: { alignItems: 'center', gap: space.xxs },
  payer: { ...typography.meta, color: palette.steam },
});
