import { NativeModules } from 'react-native';
import { Buffer } from 'buffer';
import type { Network } from '@beignet/wallet-core';
import { secureRandomBytes } from '../embedded/random';

const MAX_REQUEST = 64 * 1024;
const MAX_RESPONSE = 8 * 1024 * 1024;
const controllerError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });
/**
 * The network fee that a switch was refused for and its rate, as the Umbrel
 * names them beside its words. Each is of use only with the other.
 */
const highFee = ({ feeSats, satPerVbyte }: Record<string, unknown>) =>
  Number.isSafeInteger(feeSats) &&
  Number(feeSats) >= 0 &&
  Number.isFinite(satPerVbyte) &&
  Number(satPerVbyte) > 0
    ? { feeSats, satPerVbyte }
    : {};
const invalidInvitation = () =>
  controllerError(
    'INVALID_INVITATION',
    'Scan the pairing QR shown in Chicory on Umbrel.',
  );

export interface ControllerTarget {
  host: string;
  relay: string;
  addresses?: string[];
}
export interface ControllerInvitation extends ControllerTarget {
  walletId: string;
  network: Network;
  invite: string;
  expires: number;
  addresses: string[];
}

function validateAddress(value: string) {
  const match = /^(\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/i.exec(
    value,
  );
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  try {
    return !!new URL('http://' + value).hostname;
  } catch {
    return false;
  }
}

/**
 * Payment and Lightning peer QRs never enter this enrollment path. A code of
 * version 2 is the same, for a phone that knows of units: the wallet it pairs
 * can hold an asset, which an older app would show and pay as sats.
 */
export function parseControllerInvitation(
  raw: string,
  now = Date.now(),
): ControllerInvitation {
  // Control bytes can be silently stripped during URL normalization.
  // eslint-disable-next-line no-control-regex
  if (typeof raw !== 'string' || raw.length > 4096 || /[\s\x00-\x1f]/.test(raw))
    throw invalidInvitation();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidInvitation();
  }
  if (
    url.protocol !== 'chicory:' ||
    url.hostname !== 'pair' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (url.pathname && url.pathname !== '/')
  )
    throw invalidInvitation();
  const params = url.searchParams;
  const fields = new Set([
    'v',
    'host',
    'relay',
    'addr',
    'wallet',
    'network',
    'invite',
    'expires',
  ]);
  const seen = new Set<string>();
  params.forEach((_, key) => {
    if (!fields.has(key) || (key !== 'addr' && seen.has(key)))
      throw invalidInvitation();
    seen.add(key);
  });
  const host = params.get('host') ?? '';
  const walletId = params.get('wallet') ?? '';
  const invite = params.get('invite') ?? '';
  const network = params.get('network');
  const expires = Number(params.get('expires'));
  const addresses = params.getAll('addr');
  const relay = params.get('relay') ?? '';
  if (
    !['1', '2'].includes(params.get('v') ?? '') ||
    !/^[a-f0-9]{64}$/.test(host) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(walletId) ||
    !/^[a-zA-Z0-9_-]{43}$/.test(invite) ||
    !Number.isSafeInteger(expires) ||
    !expires ||
    (network !== 'mainnet' && network !== 'testnet' && network !== 'regtest') ||
    (!relay && !addresses.length) ||
    addresses.length > 8 ||
    !addresses.every(validateAddress)
  )
    throw invalidInvitation();
  if (relay) {
    let r: URL;
    try {
      r = new URL(relay);
    } catch {
      throw invalidInvitation();
    }
    if (
      r.protocol !== 'https:' ||
      !r.hostname ||
      r.username ||
      r.password ||
      r.hash ||
      r.search
    )
      throw invalidInvitation();
  }
  if (expires <= now)
    throw controllerError(
      'INVITATION_EXPIRED',
      'This pairing code expired. Create a new one on Umbrel.',
    );
  return { host, relay, addresses, walletId, network, invite, expires };
}

export function generateControllerKey() {
  return Buffer.from(secureRandomBytes(32)).toString('base64');
}

interface NativeController {
  bind(
    owner: string,
    key: string,
    relays: string,
    discovery: boolean,
  ): Promise<string>;
  connectController(
    owner: string,
    id: string,
    host: string,
    relay: string,
    addresses: string,
  ): Promise<void>;
  write(id: string, data: string): Promise<void>;
  read(id: string, limit: number): Promise<string>;
  closeConnection(id: string): Promise<void>;
  closeEndpoint(owner: string): Promise<void>;
}
let serial = 0;
const handle = () => 'controller-' + Date.now() + '-' + ++serial;

export function createControllerTransport(
  target: ControllerTarget & { deviceSecret: string },
  native: NativeController = NativeModules.ChicoryIroh,
) {
  let binding: { owner: string; ready: Promise<string> } | undefined;
  let closed = false;
  let failedDial: string | undefined;
  const inFlight = new Set<() => void>();
  const offline = () =>
    controllerError(
      'CONTROLLER_OFFLINE',
      'Cannot reach this Umbrel wallet. Check its connection and try again.',
    );
  const bind = () => {
    if (!native?.connectController || closed) throw offline();
    if (binding) return binding;
    const owner = handle();
    let timer: ReturnType<typeof setTimeout>;
    const ready = Promise.race([
      native
        .bind(
          owner,
          target.deviceSecret,
          JSON.stringify(target.relay ? [target.relay] : []),
          false,
        )
        .then(async identity => {
          if (closed || binding?.owner !== owner) {
            await native.closeEndpoint(owner).catch(() => {});
            throw offline();
          }
          return identity;
        }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(offline()), 15000);
      }),
    ])
      .catch(error => {
        if (binding?.owner === owner) binding = undefined;
        native.closeEndpoint(owner).catch(() => {});
        throw error;
      })
      .finally(() => clearTimeout(timer));
    return (binding = { owner, ready });
  };
  return {
    async request<T>(payload: object, signal?: AbortSignal): Promise<T> {
      if (closed || signal?.aborted) throw offline();
      // Each says that this app knows of units, for a wallet that answers
      // nothing else while it holds an asset.
      const body = Buffer.from(
        JSON.stringify({ ...payload, units: 1 }),
        'utf8',
      );
      if (body.length > MAX_REQUEST)
        throw controllerError(
          'REQUEST_TOO_LARGE',
          'This wallet request is too large.',
        );
      const frame = Buffer.alloc(4 + body.length);
      frame.writeUInt32BE(body.length, 0);
      body.copy(frame, 4);
      const id = handle();
      let interrupted = false;
      let sent = false;
      let dialing: string | undefined;
      let rejectCancel!: (err: Error) => void;
      const message = payload as { op?: string; action?: string };
      // Once written, a lost reply cannot prove a payment or change failed.
      const money =
        message.op === 'wallet' &&
        [
          'send',
          'convert',
          'assetSelect',
          'assetHold',
          'assetHoldCancel',
          'assetSwap',
          'assetReceive',
          'assetSend',
          'assetChainSend',
        ].includes(message.action ?? '');
      const failure = () =>
        sent && money
          ? controllerError(
              'RESULT_UNCERTAIN',
              message.action?.startsWith('asset')
                ? 'Check balances and Activity before trying again.'
                : 'Umbrel may have sent this payment. Check Activity before trying again.',
            )
          : offline();
      const cancelled = new Promise<never>((_, reject) => {
        rejectCancel = reject;
      });
      const cancel = () => {
        interrupted = true;
        rejectCancel(failure());
      };
      const timeout = setTimeout(cancel, money ? 95000 : 45000);
      inFlight.add(cancel);
      signal?.addEventListener('abort', cancel);
      const read = async (size: number) => {
        const buf = Buffer.alloc(size);
        let offset = 0;
        while (offset < size) {
          if (interrupted) throw failure();
          const bytes = Buffer.from(
            await native.read(id, Math.min(size - offset, 65536)),
            'base64',
          );
          if (!bytes.length || bytes.length > size - offset) throw failure();
          buf.set(bytes, offset);
          offset += bytes.length;
        }
        return buf;
      };
      const exchange = async () => {
        const endpoint = bind();
        await endpoint.ready;
        if (interrupted || closed) throw failure();
        dialing = endpoint.owner;
        await native.connectController(
          endpoint.owner,
          id,
          target.host,
          target.relay,
          JSON.stringify(target.addresses ?? []),
        );
        if (interrupted || closed) throw failure();
        dialing = undefined;
        sent = true;
        await native.write(id, frame.toString('base64'));
        const length = (await read(4)).readUInt32BE(0);
        if (!length || length > MAX_RESPONSE) throw failure();
        const packet = JSON.parse((await read(length)).toString('utf8'));
        if (
          packet?.ok === true &&
          Object.prototype.hasOwnProperty.call(packet, 'result')
        )
          return packet.result as T;
        if (
          packet?.ok === false &&
          typeof packet.error?.code === 'string' &&
          typeof packet.error.message === 'string'
        ) {
          throw Object.assign(
            controllerError(packet.error.code, packet.error.message),
            { fromController: true, ...highFee(packet.error) },
          );
        }
        throw failure();
      };
      try {
        return await Promise.race([exchange(), cancelled]);
      } catch (error) {
        if ((error as { fromController?: boolean })?.fromController)
          throw error;
        throw failure();
      } finally {
        interrupted = true;
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
        if (dialing) failedDial = dialing;
        inFlight.delete(cancel);
        // A suspended network interface can leave the endpoint unusable. Rebind
        // on the next request once concurrent wallet calls have finished.
        if (!inFlight.size && binding && binding.owner === failedDial) {
          const stale = binding.owner;
          binding = undefined;
          failedDial = undefined;
          native.closeEndpoint(stale).catch(() => {});
        }
        // Closing a suspended native stream must not hold onto a reply or defeat
        // its timeout. Every request owns a separate connection handle.
        if (native) native.closeConnection(id).catch(() => {});
      }
    },
    async close() {
      closed = true;
      for (const cancel of inFlight) cancel();
      if (binding) await native.closeEndpoint(binding.owner).catch(() => {});
      binding = undefined;
    },
  };
}
