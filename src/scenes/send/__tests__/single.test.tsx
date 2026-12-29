import React, { createRef } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { SendReview, WalletSnapshot } from '@beignet/wallet-core';
import { copy } from '../../../design/copy';
import { SendScreen } from '../../../screens/Send';
import type { SendHandle } from '../../../screens/Send';
import type { WalletAdapter } from '../../../services/wallet';
import { clearHeldRequests, holdRequest } from '../../../stage/heldRequests';
import { find, holds, meaning } from '../../../../test-support/query';

/**
 * Send for one request alone, as the payment sheet over another app opens it
 * (docs/PAYMENT-SHEET.md): straight to the review when there is no amount to
 * enter, never past it, and no way to swap the request for another.
 */

/** 24,425 sats. */
const INVOICE =
  'lnbc244250n1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqw53adf';
const ADDRESS = 'bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const HOLD = copy.send.sendSats(24_425);

const quote: SendReview = {
  id: 'review-single',
  destination: 'recipient',
  description: '',
  amountSats: 24_425,
  feeSats: 35,
  feeLabel: 'Maximum fee',
  totalSats: 24_460,
  route: 'lightning',
  expiresAt: Date.now() + 600_000,
  warnings: [],
};
const balance = {
  totalSats: 100_000,
  availableSats: 100_000,
  pendingSats: 0,
  receivableSats: 0,
} as WalletSnapshot['balance'];

const client = () => ({
  prepareSend: jest.fn().mockResolvedValue(quote),
  send: jest.fn(),
  quoteMax: jest.fn().mockRejectedValue(new Error('No max here.')),
});

type Props = Partial<React.ComponentProps<typeof SendScreen>>;
const screen = (wallet: object, props: Props) => (
  <GestureHandlerRootView>
    <SendScreen
      single
      client={wallet as WalletAdapter}
      onActivity={jest.fn()}
      onRefresh={jest.fn()}
      onBusy={jest.fn()}
      balance={balance}
      initialRequest={INVOICE}
      {...props}
    />
  </GestureHandlerRootView>
);

let tree: ReactTestRenderer;
async function draw(wallet: object, props: Props = {}) {
  await act(async () => {
    tree = create(screen(wallet, props));
  });
  return tree;
}

beforeEach(clearHeldRequests);
afterEach(() => act(async () => tree.unmount()));

test('a request that names its amount is reviewed at once, and only reviewed', async () => {
  const wallet = client();
  await draw(wallet);
  expect(wallet.prepareSend).toHaveBeenCalledTimes(1);
  expect(holds(tree, HOLD)).toHaveLength(1);
  expect(wallet.send).not.toHaveBeenCalled();
});

test('Send in the app still waits to be asked', async () => {
  const wallet = client();
  await draw(wallet, { single: false });
  expect(wallet.prepareSend).not.toHaveBeenCalled();
});

test('one that names none waits for the amount', async () => {
  const wallet = client();
  await draw(wallet, { initialRequest: ADDRESS });
  expect(wallet.prepareSend).not.toHaveBeenCalled();
  expect(meaning(tree)).toContain(copy.send.review);
});

test('a balance too old to spend is waited out first', async () => {
  const wallet = client();
  await draw(wallet, { disabled: true });
  expect(wallet.prepareSend).not.toHaveBeenCalled();
  await act(async () => {
    tree.update(screen(wallet, { disabled: false }));
  });
  expect(wallet.prepareSend).toHaveBeenCalledTimes(1);
});

test('a request already paid lands on its mark', async () => {
  holdRequest(INVOICE, { status: 'completed' });
  const wallet = client();
  await draw(wallet);
  expect(wallet.prepareSend).not.toHaveBeenCalled();
  expect(holds(tree, HOLD)).toHaveLength(0);
});

test('a refusal is asked about once, not again and again', async () => {
  const wallet = client();
  wallet.prepareSend.mockRejectedValue(new Error('No route.'));
  await draw(wallet);
  await act(async () => {
    tree.update(screen(wallet, { quoteRevision: 2 }));
  });
  expect(wallet.prepareSend).toHaveBeenCalledTimes(1);
});

test('the request cannot be changed for another', async () => {
  await draw(client(), { initialRequest: ADDRESS });
  for (const label of [copy.send.paste, copy.send.scan])
    expect(find(tree, label)).toBeUndefined();
  const chip = tree.root.findAll(
    node =>
      node.props.accessibilityLabel === copy.send.request &&
      typeof node.props.onPress === 'function',
  );
  expect(chip).toHaveLength(0);
});

test('with nothing to edit there is no pencil, and Back is the sheet’s', async () => {
  const ref = createRef<SendHandle>();
  await draw(client(), { ref });
  expect(find(tree, copy.send.edit)).toBeUndefined();
  let taken = true;
  await act(async () => {
    taken = ref.current!.back();
  });
  expect(taken).toBe(false);
  expect(holds(tree, HOLD)).toHaveLength(1);
});
