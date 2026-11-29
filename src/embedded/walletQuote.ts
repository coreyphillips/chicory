import type { SpliceOutQuoteResult } from '@beignet/portable-engine/splice-out-quote';
import { walletHost } from './walletHostNative';
import type { HostEvent } from './walletHostProtocol';

// Only the wallet runtime owns these waits. The session and sequence prevent
// a late reply from settling a quote after lock, restart or retry.
let sequence = 0;
const pending = new Map<string, (reply: string) => void>();

export function finishWalletQuote(id: string, reply: string) {
  pending.get(id)?.(reply);
}

export function requestWalletQuote(
  session: string,
  snapshot: string,
  signal: AbortSignal,
): Promise<SpliceOutQuoteResult> {
  return new Promise((resolve, reject) => {
    const id = `${session}:${++sequence}`;
    const release = () => {
      pending.delete(id);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      release();
      reject(new Error('Wallet quote cancelled.'));
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort);
    pending.set(id, reply => {
      release();
      try {
        const result: SpliceOutQuoteResult | null = JSON.parse(reply);
        if (
          result?.direction !== 'out' ||
          ![
            result.feeSats,
            result.spendableSats,
            result.maxAmountSats,
            result.reserveSats,
            result.commitmentCostSats,
          ].every(value => Number.isSafeInteger(value) && value >= 0)
        )
          throw new Error('Could not price this payment. Review it again.');
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });
    try {
      const event: HostEvent = { type: 'quote', id, snapshot };
      walletHost.notify(session, JSON.stringify(event));
    } catch (error) {
      release();
      reject(error);
    }
  });
}
