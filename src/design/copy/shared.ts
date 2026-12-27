import type { AssetUnit } from '@beignet/wallet-core';
import { isAsset, isKnown, unitName, unitsText } from '../../amount';
import type { Amount } from '../../amount';
import { number } from '../../theme';

/**
 * The words more than one area speaks: how an amount is read out, what a
 * scene is called, and the one notice still written on screen, in Settings.
 *
 * Bitcoin is always spoken in sats, whatever unit is on screen, except where
 * the unit is part of what is being read out.
 */
export const sats = (value: number) => `${number(value)} sats`;

/**
 * Any amount, read out: sats, or the units of an asset with its name whole.
 * One that is not known says so, and never says 0.
 */
export const spoken = (value: Amount): string => {
  if (!isAsset(value)) {
    return isKnown(value) ? sats(value) : 'an unknown amount of sats';
  }
  const name = unitName(value.unit) || 'an asset';
  const figures = unitsText(value);
  return figures === null
    ? `an unknown amount of ${name}`
    : `${figures} ${name}`;
};

/** What a screen reader calls a scene, where a title bar used to say it. */
export const scene = {
  send: 'Send',
  receive: 'Receive',
  detail: 'Payment details',
  create: 'New wallet',
  backup: 'Recovery phrase',
};

export const amount = {
  /** How any amount is read out, whatever unit is on screen. */
  spoken,
  hidden: 'Amount hidden',
  field: 'Amount in sats',
  /** The entry of an amount in what it is keyed in: sats, or an asset. */
  fieldIn: (asset: AssetUnit | null): string =>
    asset ? `Amount in ${unitName(asset)}` : amount.field,
  preset: (value: number) => number(value),
  any: 'Any amount',
  required: 'Amount required',
  fixed: 'Set by the payment request.',
  /** The keypad's point, which only an asset with decimals has. */
  point: 'Decimal point',
  overSpendable: 'More than can be sent right now. The rest is still arriving.',
  overTotal: 'More than this wallet holds.',
  overOfflineCap: (cap: number) =>
    `Offline requests are limited to ${sats(cap)}.`,
};

/**
 * Words still shown on screen: a failed refresh, which Settings writes at
 * its head. Elsewhere the status row's mark carries it as its value.
 */
export const notice = {
  refreshFailed: (error: string) =>
    `Could not refresh. Showing the last known state. ${error}`,
};
