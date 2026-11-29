import { createWorkletRuntime, runOnRuntimeAsync } from 'react-native-worklets';
import { calculateSpliceOutQuote } from '@beignet/portable-engine/splice-out-quote';

// Worklets belongs to the foreground host. The calculator uses its own thread
// and receives only the public snapshot captured by the wallet.
let runtime: ReturnType<typeof createWorkletRuntime> | undefined;
export function priceSpliceQuote(snapshot: string) {
  runtime ??= createWorkletRuntime({
    name: 'Splice quotes',
    enableEventLoop: false,
    enableNetworking: false,
  });
  return runOnRuntimeAsync(runtime, calculateSpliceOutQuote, snapshot);
}
