import {
  DEFAULT_PRIMARY_URI,
  EmbeddedWalletClient,
} from '@beignet/wallet-core';

/**
 * The runtime saves the engine's answer to a direct funding once the engine
 * has signed it. A storage error from that save is thrown without a code,
 * like any other throw of the volume, so it must not read as a refusal from
 * before the witness left: the payer would be told to pay the address while
 * the funding can still settle.
 */
const PRIMARY = DEFAULT_PRIMARY_URI.split('@')[0];
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
// A direct-funding offer for 10,000 sats, valid until 2100.
const ENVELOPE =
  'AwswVXqfxOkOM1h9osfsETZv4owKtvGzcsGmokauY_dPkx6DZeFaCJxo1hkAAAAAAAJVAfVrcue5mUQ7g2rhv_TG__UUlD0_ZncwKpGJlJvZnAO7LMPYAAEAAAAAAAAnEAc8cabbEEV6r-QZToO47SJXjMH2K2CVyv80aZ7TCD1yAiA9WneUsc7rCCVCX3yZttPwDSpHZIGeu9j1Ei9MaYajAAESIzRFVmd4iZqrvM3e7wARIjNEVWZ3iJmqu8zd7v8QITJDVGV2h5ipusvc7f4PIDFCU2R1hpeoucrb7P0OHzBB';
const REQUEST = `bitcoin:${ADDRESS}?amount=0.0001&bgnq=${ENVELOPE}`;

/** An engine whose funding route throws `failure` each time it is asked. */
function engine(failure: Error) {
  let asked = 0;
  const client = new EmbeddedWalletClient({
    walletId: 'wallet',
    runtime: {
      request: async ({ method, path }) => {
        const route = path.replace('/wallets/wallet/api', '');
        if (path === '/api/wallets/wallet') {
          return {
            id: 'wallet',
            network: 'mainnet',
            lfbw: { enabled: true, primaryPubkey: PRIMARY, setup: 'ready' },
          };
        }
        if (route === '/utxos') return [{ height: 800000, valueSats: 30000 }];
        if (route === '/liquidity') return { sendableSats: 0 };
        if (route === '/peers')
          return [{ pubkey: PRIMARY, state: 'connected' }];
        if (route === '/channels') return [];
        if (route === '/fees/estimates') return { normal: 2 };
        if (route === '/direct-funding/send') {
          asked += 1;
          throw failure;
        }
        throw new Error(`Unexpected wallet request: ${method} ${path}`);
      },
    },
  });
  return { client, asked: () => asked };
}

test('a signed funding whose answer did not save is uncertain and keeps the request held', async () => {
  const { client, asked } = engine(
    new Error('[op-sqlite] statement execution error: disk I/O error'),
  );
  const review = await client.prepareSend({ request: REQUEST });
  expect(review.method).toBe('direct-funding');
  const sent = await client.send(review);
  expect(sent.status).toBe('uncertain');
  expect(sent.message).toMatch(/Check Activity/);
  expect(sent.message).not.toMatch(/Nothing was sent|pay the address/);
  // The next review is the funding again, not the address, and it is held.
  const again = await client.prepareSend({ request: REQUEST });
  expect(again.method).toBe('direct-funding');
  await expect(client.send(again)).rejects.toMatchObject({
    code: 'ALREADY_SUBMITTED',
  });
  expect(asked()).toBe(1);
});

test('a coded refusal from before the witness still offers the address', async () => {
  const { client } = engine(
    Object.assign(new Error('offer declined'), { code: 'OFFER_DECLINED' }),
  );
  const sent = await client.send(
    await client.prepareSend({ request: REQUEST }),
  );
  expect(sent.status).toBe('failed');
  expect(sent.message).toMatch(/Review again to pay the address/);
});
