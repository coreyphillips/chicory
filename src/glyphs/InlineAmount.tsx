import React from 'react';
import type { ReactNode } from 'react';
import { Text } from 'react-native';
import type { Amount } from '../amount';
import { TEXT_SYMBOL_SCALE, amountIn } from '../theme';
import type { Unit } from '../theme';

/**
 * An amount's prefix inside a line of text set at `size`, the line's own
 * style carrying on around it: the bitcoin sign at TEXT_SYMBOL_SCALE of the
 * line, standing on its baseline, its top level with the figures' tops.
 * Nothing when there is no prefix.
 */
export function InlineSign({ prefix, size }: { prefix: string; size: number }) {
  if (!prefix) return null;
  return <Text style={{ fontSize: size * TEXT_SYMBOL_SCALE }}>{prefix}</Text>;
}

/**
 * One amount inside a line of text set at `size`: `₿2,000` with the sign
 * set as `InlineSign` sets it, and otherwise the one run it always was,
 * `2,000 sats` or `0.00002000 BTC`. An asset's is one run too, `12.50 USDT`,
 * and its figures alone while nobody has named it.
 */
export function inlineAmount(
  sats: Amount,
  unit: Unit,
  symbol: boolean,
  size: number,
): ReactNode {
  const shown = amountIn(sats, unit, symbol);
  if (!shown.prefix) {
    return shown.suffix ? `${shown.value} ${shown.suffix}` : shown.value;
  }
  return (
    <>
      <InlineSign prefix={shown.prefix} size={size} />
      {shown.value}
    </>
  );
}
