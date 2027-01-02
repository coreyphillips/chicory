import React from 'react';
import { TextInput } from 'react-native';
import { act } from 'react-test-renderer';
import type { AssetBalances, PairedAssets } from '@beignet/wallet-core';
import { AssetSheet } from '../src/scenes/settings/AssetSheet';
import {
  amountForSwap,
  swapRate,
  progressOf,
} from '../src/scenes/settings/assetModel';
import { mount } from '../test-support/guard';
import { press, allText } from '../test-support/query';
import { assetUnitOf } from '../test-support/fixtures';

const unit = assetUnitOf({ name: 'Test Dollar', ticker: 'USD', decimals: 2 });
const { assetId } = unit;
const id = 'c'.repeat(64);
const quote = {
  quoteId: id,
  now: 100,
  expiresAt: 60100,
  from: 'bitcoin',
  to: assetId,
  gives: 5000,
  gets: '200',
  feeSats: 8,
};
const row = {
  assetId,
  unit,
  stage: 'ready',
  offered: true,
  progress: null,
  balance: { units: '4625' },
};
const progress = {
  step: 'opening' as const,
  needed: 3,
  confirmations: 2,
  reason: null,
};
async function view(over = {}, spend = true, hidden = false, change = {}) {
  const state = {
    selected: 'bitcoin',
    available: true,
    upgraded: true,
    assets: [{ ...row, ...over }],
    ...change,
  } as AssetBalances;
  const api = {
    select: jest.fn(async ({ unit: choice }) => ({ selected: choice })),
    swapQuote: jest.fn(async () => quote),
    swap: jest.fn(async () => ({ ...quote, id, status: 'done' })),
    history: jest.fn(async () => ({
      rows: [{ kind: 'hold', assetId, id, phase: 'opening' }],
      next: null,
    })),
    holdQuote: jest.fn(async () => ({
      ...quote,
      assetId,
      blocks: 6,
      movesSats: 11065,
      buysSats: 13,
      keepsSats: 6550,
      feeSats: 4502,
    })),
    hold: jest.fn(async () => ({ id, phase: 'opening' })),
    holdCancel: jest.fn(async () => ({ id, phase: 'cancelled' })),
  };
  const close = jest.fn();
  const page = await mount(
    <AssetSheet
      scope="paired-test"
      api={api as unknown as PairedAssets}
      data={state}
      sats={412300}
      canSpend={spend}
      hidden={hidden}
      refresh={jest.fn()}
      close={close}
    />,
  );
  return { page, api, close };
}
test('selecting a ready balance uses its full identity', async () => {
  const { page, api, close } = await view();
  expect(allText(page)).toContain('46.25');
  await press(page, 'Test Dollar');
  expect(api.select).toHaveBeenCalledWith({ unit: assetId });
  expect(close).toHaveBeenCalled();
});
test('privacy and read-only mode mask both amounts and remove spending', async () => {
  const { page } = await view({}, false, true);
  expect(allText(page)).not.toMatch(/46\.25|412,300|Swap/);
});
test('setup discloses movement, retained bitcoin, purchase, fees before one approval', async () => {
  const { page, api } = await view({ stage: 'none', balance: { units: '0' } });
  await press(page, 'Test Dollar');
  for (const figure of ['11,065', '6,550', '13 sats', '4,502'])
    expect(allText(page)).toContain(figure);
  expect(api.hold).not.toHaveBeenCalled();
  await press(page, 'Set up Test Dollar');
  expect(api.hold).toHaveBeenCalledWith({ quoteId: id });
});
test('recovery changes stay with the owner on Umbrel', async () => {
  const { page, api } = await view(
    { stage: 'none', balance: { units: '0' } },
    true,
    false,
    {
      upgraded: false,
      recoveryChange: 'peer-storage',
    },
  );
  await press(page, 'Test Dollar');
  expect(allText(page)).toContain('Umbrel');
  expect(api.holdQuote).not.toHaveBeenCalled();
});
test('resume and cancel the original setup only before conversion', async () => {
  const { page, api } = await view({ stage: 'setting-up', progress });
  await press(page, 'Test Dollar');
  expect(allText(page)).toContain('2 of 6 blocks');
  await press(page, 'Test Dollar');
  await press(page, 'Cancel setup');
  expect(api.holdCancel).toHaveBeenCalledWith({ id });
  expect(progressOf({ ...progress, step: 'switching' }, 6)).toMatchObject({
    done: 5,
    cancel: false,
  });
});
test('changing an amount clears the quote and a fresh review requires a separate tap', async () => {
  const { page, api } = await view();
  await press(page, 'Swap');
  const enter = (s: string) =>
    act(async () => {
      page.root.findByType(TextInput).props.onChangeText(s);
    });
  await enter('5000');
  await press(page, 'Review swap');
  expect(api.swapQuote).toHaveBeenCalledWith({
    from: 'bitcoin',
    to: assetId,
    gives: 5000,
  });
  expect(allText(page)).toContain('2,500 sats');
  await enter('6000');
  expect(allText(page)).not.toContain('You get');
  await enter('5000');
  await press(page, 'Review swap');
  expect(api.swap).not.toHaveBeenCalled();
  await press(page, 'Swap');
  expect(api.swap).toHaveBeenCalledWith({ quoteId: id });
});
test('precision for both sides, no unsafe sats or rounding', () => {
  expect(amountForSwap('1.001', unit)).toBeUndefined();
  expect(amountForSwap('0', unit)).toBeUndefined();
  expect(amountForSwap('1.05', unit)).toBe('105');
  expect(amountForSwap('5000')).toBe(5000);
  expect(amountForSwap('9007199254740992')).toBeUndefined();
  expect(amountForSwap('184467440737095516.15', unit)).toBe(
    '18446744073709551615',
  );
  expect(swapRate(quote, undefined, unit)).toBe('1 USD = 2,500 sats');
  expect(
    swapRate(
      { ...quote, from: assetId, to: 'bitcoin', gives: '200', gets: 5000 },
      unit,
      undefined,
    ),
  ).toBe('1 USD = 2,500 sats');
});

test('closing balances remain readable when they still hold units', async () => {
  const { page, api } = await view({ stage: 'closing' });
  await press(page, 'Test Dollar');
  await press(page, 'Use balance');
  expect(api.select).toHaveBeenCalledWith({ unit: assetId });
});
test('a failed setup has an explicit outcome', async () => {
  const { page } = await view({ stage: 'wrong', balance: { units: '0' } });
  await press(page, 'Test Dollar');
  expect(allText(page)).toContain('Setup failed');
});
