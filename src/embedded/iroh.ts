import { AppState, NativeModules, Platform } from 'react-native';
import { Buffer } from 'buffer';
import { IrohTransport } from '@beignet/portable-engine';
import { fromBase64 } from './base64';
import type {
  IrohEndpointFactory,
  IrohDiagnostics,
} from '@beignet/portable-engine';

interface NativeIroh {
  bind(
    id: string,
    key: string,
    relays: string,
    discovery: boolean,
  ): Promise<string>;
  connect(
    owner: string,
    id: string,
    peer: string,
    relay: string,
    addresses: string,
  ): Promise<void>;
  read(id: string, limit: number): Promise<string>;
  write(id: string, data: string): Promise<void>;
  closed(id: string): Promise<void>;
  diagnostics(id: string): Promise<string>;
  closeConnection(id: string): Promise<void>;
  closeEndpoint(id: string): Promise<void>;
}
// PeerManager reuses its secretKey object when it retries a discarded factory.
// A weak key keeps cleanup local to that identity without retaining key bytes.
const retiringBindings = new WeakMap<Uint8Array, Promise<void>>();
/**
 * How long behind another app, or with the screen off, before Android may
 * have cut the app's network: it does so five seconds after the app leaves
 * the screen. The endpoint is not told. Iroh watches for network changes by
 * itself on an iPhone, but on Android it only looks once an hour, so after a
 * cut it holds a relay connection that is gone, finds that out from a ping up
 * to 15 seconds later, and waits up to 16 more between tries.
 */
const CUT_AFTER_MS = 5000;
/** An endpoint this old is replaced when a dial over it fails. */
const RETRY_FRESH_MS = 30000;
let serial = 0;
const handle = () => `iroh-${Date.now()}-${++serial}`;

async function deadline<T>(
  operation: Promise<T>,
  ms: number,
  cancel: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          cancel();
          reject(new Error('Iroh connection timed out'));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** BOLT 8 and wallet identity derivation stay in the portable engine. */
export const createNativeIrohEndpoint: IrohEndpointFactory = async options => {
  const native: NativeIroh | undefined = NativeModules.ChicoryIroh;
  if (!native)
    throw new Error('This build does not include the Iroh phone link.');
  let owner = handle();
  const sockets = new Set<IrohTransport>();
  let closed = false;
  let binding: Promise<string> | null = null;
  let boundAt = 0;
  /** Dials under way on the endpoint. */
  let dialing = 0;
  /** The network may have been cut under the endpoint since it was bound. */
  let suspect = false;
  let cleanup = retiringBindings.get(options.secretKey) ?? Promise.resolve();
  const bind = () => {
    if (!binding) {
      const current = owner;
      boundAt = Date.now();
      let cancelled = false;
      const attempt = deadline(
        cleanup.then(() => {
          if (cancelled || closed || current !== owner)
            throw new Error('Iroh endpoint is closed');
          return native.bind(
            current,
            Buffer.from(options.secretKey).toString('base64'),
            options.relays === undefined ? '' : JSON.stringify(options.relays),
            options.discovery !== false,
          );
        }),
        15000,
        () => {
          cancelled = true;
          // A retry reuses this owner and secret. Wait until native releases
          // even an endpoint whose bind completes after the deadline.
          cleanup = cleanup.then(() => native.closeEndpoint(current));
          retiringBindings.set(options.secretKey, cleanup);
          cleanup.catch(() => {});
        },
      );
      binding = attempt;
      attempt.catch(() => {
        if (binding === attempt) binding = null;
      });
    }
    return binding;
  };
  const endpointId = await bind();
  let backgroundSince =
    AppState.currentState === 'background' ? Date.now() : null;
  /** Bind the same identity again, once the endpoint it replaces has closed. */
  const rebind = () => {
    const previous = owner;
    owner = handle();
    binding = null;
    suspect = false;
    cleanup = cleanup
      .then(() => native.closeEndpoint(previous))
      .catch(() => {});
    return bind();
  };
  const cutSince = () =>
    Platform.OS === 'android' &&
    backgroundSince !== null &&
    Date.now() - backgroundSince >= CUT_AFTER_MS;
  const lifecycle = AppState.addEventListener('change', state => {
    if (state === 'background' && backgroundSince === null)
      backgroundSince = Date.now();
    if (state !== 'active' || backgroundSince === null || closed) return;
    const elapsed = Date.now() - backgroundSince;
    if (cutSince()) suspect = true;
    backgroundSince = null;
    if (Platform.OS !== 'ios' || elapsed < 30000) return;
    // iOS can suspend sockets without a close event. Rebind the same identity
    // after a prolonged background stay and let the engine reconnect durable peers.
    const next = rebind();
    for (const socket of sockets) socket.destroy();
    next.catch(() => {});
  });
  /**
   * Replace an endpoint the network was cut under before anything is dialed
   * over it. A dial over the old one spends its whole ten seconds waiting for
   * a relay connection that is gone, which is what held a phone whose screen
   * had been off at yellow for longer than closing the app and opening it.
   * One that still carries a peer is plainly working and is left alone, so no
   * live connection is ever closed here.
   *
   * It is asked as a dial starts, not as the app returns: the engine's timers
   * can fire before the app hears that it is back in front.
   */
  const refresh = () => {
    if (closed || sockets.size > 0) return;
    if (cutSince()) {
      suspect = true;
      backgroundSince = Date.now();
    }
    if (suspect) rebind().catch(() => {});
  };
  return {
    address: () => ({ endpointId }),
    // Chicory is an outbound client. The native endpoint advertises no inbound ALPNs.
    listen() {},
    stopListening() {},
    async connect(address, timeoutMs) {
      if (closed) throw new Error('Iroh endpoint is closed');
      refresh();
      let current: string;
      do {
        current = owner;
        await bind();
      } while (!closed && current !== owner);
      if (closed) throw new Error('Iroh endpoint is closed');
      const id = handle();
      const close = () => {
        native.closeConnection(id).catch(() => {});
      };
      dialing += 1;
      try {
        await deadline(
          native.connect(
            current,
            id,
            address.endpointId,
            address.relayUrl || '',
            JSON.stringify(address.directAddresses || []),
          ),
          timeoutMs,
          close,
        );
        if (closed || current !== owner)
          throw new Error('Iroh endpoint is closed');
        // It answered, so whatever the network did, the endpoint is sound.
        suspect = false;
        let diagnostics: IrohDiagnostics = {
          endpointId: address.endpointId,
          path: 'unknown',
        };
        let stopped = false;
        let updating = false;
        const update = async () => {
          if (stopped || updating) return;
          updating = true;
          try {
            diagnostics = JSON.parse(await native.diagnostics(id));
          } catch {
          } finally {
            updating = false;
          }
        };
        await update();
        const timer = setInterval(() => {
          update();
        }, 5000);
        const socket = new IrohTransport({
          read: async limit => fromBase64(await native.read(id, limit)),
          writeAll: async data => {
            for (let offset = 0; offset < data.length; offset += 65536) {
              await native.write(
                id,
                Buffer.from(data.subarray(offset, offset + 65536)).toString(
                  'base64',
                ),
              );
            }
          },
          close,
          closed: () => native.closed(id),
          diagnostics: () => diagnostics,
        });
        sockets.add(socket);
        socket.on('close', () => {
          stopped = true;
          clearInterval(timer);
          sockets.delete(socket);
          close();
        });
        return socket;
      } catch (error) {
        close();
        // The network can also go while the app is in front. When nothing else
        // is using the endpoint, the next dial starts on a fresh one.
        if (
          Platform.OS === 'android' &&
          current === owner &&
          dialing === 1 &&
          sockets.size === 0 &&
          Date.now() - boundAt >= RETRY_FRESH_MS
        )
          suspect = true;
        throw error;
      } finally {
        dialing -= 1;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      lifecycle.remove();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await Promise.all([cleanup, native.closeEndpoint(owner)]);
    },
  };
};
