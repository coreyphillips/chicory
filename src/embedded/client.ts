import { AppState, Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { EmbeddedWalletClient, WalletError } from '@beignet/wallet-core';
import { installNativeCrypto } from './random';
import type { Network } from '@beignet/wallet-core';
import {
  loadNetworkPreferences,
  saveNetworkPreferences,
  isNetwork,
  storageNamespace,
  assertWalletNetwork,
  validateProfile,
} from '../services/networks';
import type { NetworkProfile, NetworkPreferences } from '../services/networks';
import { withDeviceSeedSource } from './seed';
import { ensureTorReady, isOnionHost } from '../services/tor';
import { markBoot } from '../services/perf';
import {
  paymentWindowOpen,
  subscribePaymentWindow,
} from '../services/paymentWindow';
import type { WalletAdapter } from '../services/wallet';
import type {
  ChannelRecoveryAdapter,
  DetailedRecoveryStatus,
  ForceCloseQuote,
  RecoveryChannelDetail,
  RecoveryMode,
  RecoveryRestoreResult,
  ResolvedGuardian,
  SelfCloseQuote,
} from '../services/recovery';
import { exportSeedBackupFile } from '../services/fullBackup';
import type { SeedBackupPayload } from './fullBackup';
import type { SeedBackupBundle } from '../services/wallet';

export type DeviceSettings = NetworkProfile;
const LEGACY_SERVICE = 'com.beignet.wallet.embedded.settings';

/**
 * A hung engine must not keep the vault. This clears the engine's own stop
 * deadline and its in-flight drain with room to spare; past it the storage
 * lease is released regardless, because holding it strands every later open.
 */
const CLOSE_DEADLINE_MS = 20000;

/**
 * How often a primary that is not connected is dialed while the app is in
 * front. Left alone, the engine looks once a minute, and its own retries wait
 * twice as long after each failure, up to five minutes, which is a long time
 * to look at a wallet that cannot be used. It asks nothing of one that is
 * connected or already being dialed.
 */
const REDIAL_MS = 12000;

function withDeadline<T>(
  work: Promise<T>,
  milliseconds: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/**
 * `text-encoding` carries half a megabyte of literal index tables. Reading the
 * decoder through the global keeps that off the cold start path: this module is
 * imported before the first render, and `installNativeCrypto` installs the
 * polyfill on `globalThis` before either call site below runs.
 */
function decoder(): { decode(input: Uint8Array): string } {
  return new (
    globalThis as unknown as {
      TextDecoder: new () => { decode(input: Uint8Array): string };
    }
  ).TextDecoder();
}

/** Map the original unnamespaced vault to its actual chain once, without copying state. */
export async function loadDevicePreferences(): Promise<NetworkPreferences> {
  const preferences = await loadNetworkPreferences();
  if (preferences.legacyNetwork !== undefined) return preferences;
  installNativeCrypto();
  const { hasLegacyDeviceKey, openEncryptedDeviceStorage } = await import(
    './storage'
  );
  let legacyNetwork: Network | null = null;
  if (await hasLegacyDeviceKey()) {
    const storage = await openEncryptedDeviceStorage('legacy', true, true);
    try {
      const bytes = storage.volume.read('/wallet/registry.json');
      if (bytes) {
        try {
          const registry = JSON.parse(decoder().decode(bytes));
          if (!isNetwork(registry?.record?.network))
            throw new Error(
              'The existing device wallet has an unsupported network.',
            );
          legacyNetwork = registry.record.network;
          preferences.profiles[legacyNetwork!].primaryUri =
            registry.record.lfbw?.primaryUri ||
            preferences.profiles[legacyNetwork!].primaryUri;
        } finally {
          bytes.fill(0);
        }
      }
    } finally {
      storage.close();
    }
  }
  preferences.legacyNetwork = legacyNetwork;
  if (legacyNetwork) {
    const old = await Keychain.getGenericPassword({ service: LEGACY_SERVICE });
    if (old) {
      const settings = JSON.parse(old.password);
      preferences.profiles[legacyNetwork] = {
        ...preferences.profiles[legacyNetwork],
        ...settings,
        network: legacyNetwork,
      };
    }
    preferences.selectedNetwork = legacyNetwork;
  }
  await saveNetworkPreferences(preferences);
  return preferences;
}
export async function loadDeviceSettings(): Promise<DeviceSettings> {
  const preferences = await loadDevicePreferences();
  return preferences.profiles[preferences.selectedNetwork];
}
export function validateDeviceSettings(value: DeviceSettings) {
  validateProfile(value, true);
  if (
    !value.electrum?.host?.trim() ||
    !Number.isInteger(value.electrum.port) ||
    value.electrum.port < 1 ||
    value.electrum.port > 65535
  ) {
    throw new Error('Enter an Electrum server and a valid port.');
  }
  if (value.transport !== 'native' && value.transport !== 'relay')
    throw new Error('Choose a connection method.');
  if (isOnionHost(value.electrum.host) && value.electrum.tls)
    throw new Error(
      'An onion Electrum server connects through Tor without TLS. Turn off TLS for this server.',
    );
  if (value.transport === 'relay') {
    const url = new URL(value.relayUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]', '10.0.2.2'].includes(
      url.hostname,
    );
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'wss:' &&
        !(url.protocol === 'ws:' && loopback && __DEV__))
    ) {
      throw new Error(
        'Use a WSS relay address without credentials or query parameters.',
      );
    }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(value.relayToken))
      throw new Error('Enter the relay’s private connection token.');
  }
}

/** A pre-ranking wallet stores its single primary and fallback directly. */
function primaryHosts(lfbw: unknown) {
  const block = lfbw as
    | {
        primaries?: Array<{ uri?: unknown; fallbackUri?: unknown }>;
        primaryUri?: unknown;
        primaryFallbackUri?: unknown;
      }
    | undefined;
  const entries =
    Array.isArray(block?.primaries) && block.primaries.length
      ? block.primaries
      : [{ uri: block?.primaryUri, fallbackUri: block?.primaryFallbackUri }];
  return entries
    .map(entry => ({
      host: uriHost(entry.uri),
      fallback: uriHost(entry.fallbackUri),
      porch: isPorchUri(entry.uri),
    }))
    .filter(entry => entry.host || entry.fallback);
}

/**
 * What the address of a Porch link starts with (coreyphillips/beignet#1980):
 * the WebSocket URL of the relay the node waits at. The relay's host is the
 * one the phone dials.
 */
const PORCH_ADDRESS = /^wss?:\/\/(\[[^\]]*\]|[^/:?#]*)/i;

/** The address of a `pubkey@address` node URI, or an empty string. */
function uriAddress(uri: unknown): string {
  if (typeof uri !== 'string') return '';
  const at = uri.indexOf('@');
  return at < 0 ? '' : uri.slice(at + 1).trim();
}

/** Whether a node URI is a Porch link. */
function isPorchUri(uri: unknown): boolean {
  return PORCH_ADDRESS.test(uriAddress(uri));
}

/**
 * The host of a `pubkey@host:port` node URI, or an empty string. An Iroh
 * node has no host (`iroh`), and a Porch link's is its relay's.
 */
function uriHost(uri: unknown): string {
  const hostPort = uriAddress(uri);
  if (!hostPort) return '';
  if (/^iroh:/i.test(hostPort)) return 'iroh';
  const porch = PORCH_ADDRESS.exec(hostPort);
  if (porch) return porch[1].toLowerCase();
  const colon = hostPort.lastIndexOf(':');
  return (colon > 0 ? hostPort.slice(0, colon) : hostPort).trim();
}

/**
 * Requests that start the engine, which dials the primary once it has synced:
 * create, import, start and the setup retry.
 */
const STARTS_ENGINE =
  /^\/api\/wallets(?:\/import|\/[^/]+\/(?:start|lfbw\/retry|lfbw\/setup))?$/;

/**
 * The request that ranks another primary node (coreyphillips/beignet#1924).
 * The engine dials the new node at once, under the same fixed budget as a
 * start's dial.
 */
const ADDS_PRIMARY = /^\/wallets\/[^/]+\/api\/primaries\/add$/;

/**
 * Lightning route-finding requests. On mainnet cold start, the engine restores
 * its cached SQLite graph first and then applies a fresh Rapid Gossip Sync
 * snapshot in memory. Waiting for that boot sync avoids pricing and sending on
 * a stale or half-applied graph.
 */
const ROUTE_FINDING =
  /^\/wallets\/([^/]+)\/api\/(?:payment\/estimate|invoice\/pay-(?:safe|all(?:\/quote)?))$/;

/** How long route-finding waits for boot RGS after graph restore finishes. */
const BOOT_RGS_AFTER_RESTORE_MS = 12000;

/** Upper bound on waiting for boot RGS from engine creation. */
const BOOT_RGS_MAX_WAIT_MS = 25000;

/** The host an add names: a clearnet or onion `host`, else the host of its `uri`. */
function addedHost(body: unknown): string {
  const named = body as { host?: unknown; uri?: unknown } | undefined;
  if (typeof named?.host === 'string') return named.host.trim();
  return uriHost(named?.uri);
}

function sameProfile(a: NetworkProfile | undefined, b: NetworkProfile) {
  return (
    !!a &&
    a.network === b.network &&
    a.primaryUri === b.primaryUri &&
    a.transport === b.transport &&
    a.relayUrl === b.relayUrl &&
    a.relayToken === b.relayToken &&
    a.electrum.host === b.electrum.host &&
    a.electrum.port === b.electrum.port &&
    a.electrum.tls === b.electrum.tls
  );
}

/** Open a real in-process Beignet node. No host API or wallet secrets cross the transport. */
export async function openDeviceWallet(
  settings: DeviceSettings,
  onDiagnostic?: (event: {
    phase: string;
    message: string;
    stack?: string;
  }) => void,
  options?: { existingOnly?: boolean; allowEmpty?: boolean },
): Promise<EmbeddedWalletClient & Pick<WalletAdapter, 'openPaymentNotes'>> {
  validateDeviceSettings(settings);
  installNativeCrypto();
  // Asked for before the engine: evaluating it holds this thread, and an
  // answer asked for after it could only start on its way once it was done.
  const preferencesRead = loadDevicePreferences();
  // Keep engine evaluation after the native CSPRNG is installed. Loading native
  // storage here also lets host-only users open the app without touching a vault.
  const [
    { createPortableRuntime, createRelaySocketFactory },
    { openEncryptedDeviceStorage },
    { nativeSocketFactory, openOnionCircuit },
    { createNativeIrohEndpoint },
    preferences,
  ] = await Promise.all([
    import('@beignet/portable-engine'),
    import('./storage'),
    import('./network'),
    import('./iroh'),
    preferencesRead,
  ]);
  // Steps of the boot report (services/perf): the engine's code evaluated,
  // which on Hermes is a cost of its own, then the vault open, then the
  // runtime made.
  markBoot('engine-loaded');
  const storage = await openEncryptedDeviceStorage(
    storageNamespace(settings.network, preferences.legacyNetwork),
    options?.existingOnly ?? false,
    options?.allowEmpty ?? false,
  );
  markBoot('vault-opened');
  let engine:
    | Awaited<
        ReturnType<
          typeof import('@beignet/portable-engine').createPortableRuntime
        >
      >
    | undefined;
  let lifecycle: { remove: () => void } | undefined;
  let finishBootRgs = () => {};
  let committed = false;
  try {
    const registryBytes = storage.volume.read('/wallet/registry.json');
    let primaries: ReturnType<typeof primaryHosts> = [];
    if (registryBytes) {
      try {
        const record = JSON.parse(decoder().decode(registryBytes)).record;
        assertWalletNetwork([record], settings.network);
        primaries = primaryHosts(record?.lfbw);
      } finally {
        registryBytes.fill(0);
      }
    }
    const profileHost = uriHost(settings.primaryUri);
    const profilePorch = isPorchUri(settings.primaryUri);
    if (!primaries.length)
      primaries = [{ host: profileHost, fallback: '', porch: profilePorch }];
    if (
      settings.transport === 'relay' &&
      (primaries.some(p => p.host === 'iroh' || p.fallback === 'iroh') ||
        profileHost === 'iroh')
    ) {
      throw new Error(
        'Iroh requires Native networking. Select Native in Network settings before opening this wallet.',
      );
    }
    // Relay networking carries the engine's sockets to one fixed upstream, so
    // it cannot reach the relay a Porch link names.
    if (
      settings.transport === 'relay' &&
      (primaries.some(p => p.porch) || profilePorch)
    ) {
      throw new Error(
        'A Porch link requires Native networking. Select Native in Network settings before opening this wallet.',
      );
    }
    if (
      preferences.selectedNetwork !== settings.network ||
      !sameProfile(preferences.profiles[settings.network], settings)
    ) {
      preferences.profiles[settings.network] = settings;
      preferences.selectedNetwork = settings.network;
      await saveNetworkPreferences(preferences);
    }

    const socketFactory =
      settings.transport === 'relay'
        ? createRelaySocketFactory({
            electrumUrl: `${settings.relayUrl.replace(/\/$/, '')}/electrum`,
            peerUrl: `${settings.relayUrl.replace(/\/$/, '')}/peer`,
            token: settings.relayToken,
            electrum: settings.electrum,
            WebSocket,
          })
        : nativeSocketFactory;
    // Opening the wallet verifies the chain against Electrum under a short
    // fixed deadline. A cold Tor start does not fit inside it, so an onion
    // Electrum server waits for Tor here and fails with a Tor error rather
    // than an unexplained unverified network.
    const onionElectrum =
      settings.transport === 'native' && isOnionHost(settings.electrum.host);
    if (onionElectrum) {
      await ensureTorReady();
    }
    // That deadline is 5 seconds, and once Tor is up its first circuit to an
    // onion service still takes longer, 4 to 9 seconds on the emulator (#179).
    // A start therefore opens one connection to the server first: the check
    // then runs on the circuit Tor keeps, in about a second. Concurrent
    // starts share that connection.
    let electrumCircuit: Promise<void> | null = null;
    const openElectrumCircuit = () => {
      if (!electrumCircuit) {
        electrumCircuit = openOnionCircuit(settings.electrum).finally(() => {
          electrumCircuit = null;
        });
      }
      return electrumCircuit;
    };
    // The primary is usually an onion service. Start Tor as early as the
    // vault says it is needed, so the bootstrap overlaps the engine's load
    // and whatever else the app does before the start. An Iroh primary with
    // an onion fallback warms it too, but its start does not wait.
    if (
      settings.transport === 'native' &&
      primaries.some(p => isOnionHost(p.host) || isOnionHost(p.fallback))
    ) {
      ensureTorReady().catch(() => {});
    }
    // A wallet with only onion primaries waits for Tor before start, including
    // its restored-channel dials. A mixed list can start over its direct peers.
    const needsTorBeforeStart = (requested: unknown) => {
      const host = uriHost(requested);
      return (
        settings.transport === 'native' &&
        (host
          ? isOnionHost(host)
          : primaries.every(primary => isOnionHost(primary.host)))
      );
    };
    let closing = false;
    let activeRuntime:
      | { redialPrimaries: () => void }
      | undefined;
    let disconnectRedial: ReturnType<typeof setTimeout> | undefined;
    let bootRgs: {
      promise: Promise<void>;
      done: boolean;
      resolve: () => void;
      timer?: ReturnType<typeof setTimeout>;
      restored: boolean;
    } | null = null;
    finishBootRgs = () => {
      if (!bootRgs || bootRgs.done) return;
      bootRgs.done = true;
      if (bootRgs.timer) {
        clearTimeout(bootRgs.timer);
        bootRgs.timer = undefined;
      }
      bootRgs.resolve();
    };
    const armBootRgs = () => {
      if (settings.network !== 'mainnet') return;
      finishBootRgs();
      let resolve!: () => void;
      const promise = new Promise<void>(done => {
        resolve = done;
      });
      const current = {
        promise,
        done: false,
        resolve,
        timer: undefined as ReturnType<typeof setTimeout> | undefined,
        restored: false,
      };
      current.timer = setTimeout(() => {
        if (bootRgs === current && !current.done) {
          onDiagnostic?.({
            phase: 'gossip',
            message:
              'boot rapid gossip sync did not finish in time, routing on restored graph',
          });
          finishBootRgs();
        }
      }, BOOT_RGS_MAX_WAIT_MS);
      bootRgs = current;
    };
    const noteGraphRestored = () => {
      if (!bootRgs || bootRgs.done || bootRgs.restored) return;
      bootRgs.restored = true;
      if (bootRgs.timer) clearTimeout(bootRgs.timer);
      const current = bootRgs;
      current.timer = setTimeout(() => {
        if (bootRgs === current && !current.done) {
          onDiagnostic?.({
            phase: 'gossip',
            message:
              'boot rapid gossip sync did not finish after graph restore, routing on restored graph',
          });
          finishBootRgs();
        }
      }, BOOT_RGS_AFTER_RESTORE_MS);
    };
    const diagnostic = (event: {
      phase: string;
      message: string;
      stack?: string;
    }) => {
      onDiagnostic?.(event);
      if (event.phase === 'engine-perf') {
        if (event.message.startsWith('create ')) {
          armBootRgs();
        } else if (event.message.startsWith('restore-graph')) {
          noteGraphRestored();
        } else if (event.message.startsWith('gossip-synced')) {
          finishBootRgs();
        }
      }
      // A peer that drops while the app is in front (including right after a
      // resume reveals a dead socket) should redial promptly instead of
      // waiting up to REDIAL_MS for the next interval.
      if (
        event.phase === 'peer:disconnect' &&
        !closing &&
        AppState.currentState === 'active'
      ) {
        clearTimeout(disconnectRedial);
        disconnectRedial = setTimeout(() => {
          disconnectRedial = undefined;
          if (!closing && AppState.currentState === 'active') {
            activeRuntime?.redialPrimaries();
          }
        }, 500);
      }
    };
    const { openPaymentNotes, ...runtimeStorage } = storage;
    engine = await createPortableRuntime({
      ...runtimeStorage,
      socketFactory,
      ...(settings.transport === 'native'
        ? {
            iroh: { factory: createNativeIrohEndpoint, discovery: false },
            // Give each onion primary its full dial budget after bootstrap.
            // The dial reports a Tor failure through the native socket.
            preparePrimaryDial: async (host: string) => {
              if (isOnionHost(host)) await ensureTorReady().catch(() => {});
            },
          }
        : {}),
      electrum: settings.electrum,
      onDiagnostic: diagnostic,
    });
    markBoot('runtime-created');
    const runtime = withDeviceSeedSource(
      engine,
      storage,
      storageNamespace(settings.network, preferences.legacyNetwork),
    );
    activeRuntime = runtime;
    const pendingCreateRecovery: {
      recoveryMode?: RecoveryMode;
      recoveryGuardians?: Array<
        string | { guardianId: string; url: string; auth?: Record<string, unknown> }
      >;
      primaries?: Array<{ uri: string; fallbackUri?: string; trusted?: boolean }>;
    } = {};
    const client = new EmbeddedWalletClient({
      runtime: {
        request: async request => {
          if (
            (request.path === '/api/wallets' ||
              request.path === '/api/wallets/import') &&
            request.method === 'POST'
          ) {
            const body = request.body as Record<string, unknown> | undefined;
            if (body?.network !== settings.network)
              throw new Error(
                'Create this wallet on the selected network. Switch networks in Settings first.',
              );
            if (
              pendingCreateRecovery.recoveryMode !== undefined ||
              pendingCreateRecovery.recoveryGuardians !== undefined ||
              pendingCreateRecovery.primaries !== undefined
            ) {
              const existingLfbw =
                body?.lfbw && typeof body.lfbw === 'object'
                  ? (body.lfbw as Record<string, unknown>)
                  : {};
              request = {
                ...request,
                body: {
                  ...body,
                  ...(pendingCreateRecovery.recoveryMode !== undefined
                    ? { recoveryMode: pendingCreateRecovery.recoveryMode }
                    : {}),
                  ...(pendingCreateRecovery.recoveryGuardians !== undefined
                    ? {
                        recoveryGuardians:
                          pendingCreateRecovery.recoveryGuardians,
                      }
                    : {}),
                  ...(pendingCreateRecovery.primaries &&
                  pendingCreateRecovery.primaries.length > 0
                    ? {
                        lfbw: {
                          ...existingLfbw,
                          primaries: pendingCreateRecovery.primaries,
                        },
                      }
                    : {}),
                },
              };
            }
          }
          if (request.method === 'POST' && STARTS_ENGINE.test(request.path)) {
            const body = request.body as
              | {
                  lfbw?: { primaryUri?: unknown };
                  primaryNodeUri?: unknown;
                  lfbwPrimaryNode?: unknown;
                }
              | undefined;
            const requested =
              body?.lfbw?.primaryUri ??
              body?.primaryNodeUri ??
              body?.lfbwPrimaryNode;
            if (needsTorBeforeStart(requested)) {
              await ensureTorReady().catch(() => {});
              // A close during the wait has already stopped the engine.
              if (closing)
                throw new Error('The wallet closed before it started.');
            }
            // A server Tor cannot reach fails here with Tor's reason, which
            // says more than the chain check's "could not verify".
            if (onionElectrum) {
              await openElectrumCircuit();
              if (closing)
                throw new Error('The wallet closed before it started.');
            }
          }
          // Adding a primary dials it at once, inside the engine's 15 second
          // budget. An onion node waits for Tor first, as a start does, so a
          // cold bootstrap does not fail the dial and leave the node marked
          // failed until a redial; an Iroh node's onion fallback warms Tor
          // without waiting, as it does at open.
          if (
            request.method === 'POST' &&
            settings.transport === 'native' &&
            ADDS_PRIMARY.test(request.path)
          ) {
            const body = request.body as { fallbackUri?: unknown } | undefined;
            if (isOnionHost(addedHost(body))) {
              await ensureTorReady().catch(() => {});
              if (closing)
                throw new Error('The wallet closed before the node was added.');
            } else if (isOnionHost(uriHost(body?.fallbackUri))) {
              ensureTorReady().catch(() => {});
            }
          }
          const routeMatch =
            request.method === 'POST' ? ROUTE_FINDING.exec(request.path) : null;
          if (routeMatch && bootRgs && !bootRgs.done) {
            const pending = bootRgs;
            const graph = (await runtime
              .request({
                method: 'GET',
                path: `/wallets/${routeMatch[1]}/api/graph/info`,
              })
              .catch(() => null)) as { lastSyncAt?: number | null } | null;
            if (graph?.lastSyncAt != null) {
              if (bootRgs === pending) finishBootRgs();
            } else {
              await pending.promise;
            }
            if (closing)
              throw new Error(
                'The wallet closed before the payment could be prepared.',
              );
          }
          return runtime.request(request);
        },
        // Every stage runs, whatever the one before it did. Releasing the
        // storage lease is not optional: an engine that fails to stop used to
        // take the vault with it, and every later open, every network switch
        // included, then answered "The device wallet is already open" until
        // the app was killed. The first failure is still reported.
        close: async () => {
          closing = true;
          finishBootRgs();
          const failures: unknown[] = [];
          try {
            lifecycle?.remove();
          } catch (error) {
            failures.push(error);
          }
          try {
            await withDeadline(
              runtime.close(),
              CLOSE_DEADLINE_MS,
              'The wallet engine did not finish closing. Its storage was released.',
            );
          } catch (error) {
            failures.push(error);
          }
          try {
            storage.close();
          } catch (error) {
            failures.push(error);
          }
          if (failures.length) throw failures[0];
        },
      },
    });
    const tellEngine = (state: typeof AppState.currentState) => {
      if (Platform.OS !== 'android') return;
      if (state === 'active' || state === 'background') {
        // A payment window keeps the network and the timers, so the engine
        // goes on minding its peers through it as if it were in front.
        runtime.setAppBackgrounded(
          state === 'background' && !paymentWindowOpen(),
        );
      }
    };
    const subscription = AppState.addEventListener('change', state => {
      tellEngine(state);
      // The engine is told first, so it also checks the primaries it still
      // believes are connected; the ones it knows are gone are dialed now.
      if (state === 'active') runtime.redialPrimaries();
    });
    const unsubscribe = subscribePaymentWindow(() =>
      tellEngine(AppState.currentState),
    );
    const redial = setInterval(() => {
      if (AppState.currentState === 'active') runtime.redialPrimaries();
    }, REDIAL_MS);
    lifecycle = {
      remove: () => {
        finishBootRgs();
        clearTimeout(disconnectRedial);
        disconnectRedial = undefined;
        clearInterval(redial);
        unsubscribe();
        subscription.remove();
      },
    };
    tellEngine(AppState.currentState);
    const origCreateWallet = client.createWallet.bind(client);
    const createWalletWithRecovery = async (
      input?: Parameters<typeof client.createWallet>[0] & {
        recoveryMode?: RecoveryMode;
        recoveryGuardians?: Array<
          string | { guardianId: string; url: string; auth?: Record<string, unknown> }
        >;
        primaries?: Array<{ uri: string; fallbackUri?: string; trusted?: boolean }>;
      },
    ) => {
      const {
        recoveryMode,
        recoveryGuardians,
        primaries: createPrimaries,
        ...rest
      } = input ?? {};
      if (
        recoveryMode === undefined &&
        recoveryGuardians === undefined &&
        createPrimaries === undefined
      ) {
        return origCreateWallet(rest);
      }
      pendingCreateRecovery.recoveryMode = recoveryMode;
      pendingCreateRecovery.recoveryGuardians = recoveryGuardians;
      pendingCreateRecovery.primaries = createPrimaries;
      try {
        return await origCreateWallet(rest);
      } finally {
        pendingCreateRecovery.recoveryMode = undefined;
        pendingCreateRecovery.recoveryGuardians = undefined;
        pendingCreateRecovery.primaries = undefined;
      }
    };

    const requireWalletId = async (): Promise<string> => {
      const wallets = (await runtime.request({
        method: 'GET',
        path: '/api/wallets',
      })) as Array<{ id?: string }>;
      const id = wallets?.[0]?.id;
      if (!id) throw new Error('Create or restore a wallet first.');
      return id;
    };

    const recoveryMethods: ChannelRecoveryAdapter = {
      async getDetailedRecoveryStatus(): Promise<DetailedRecoveryStatus> {
        const id = await requireWalletId();
        const [raw, record, liveChannels] = await Promise.all([
          runtime.request({
            method: 'GET',
            path: `/wallets/${encodeURIComponent(id)}/api/recovery/status`,
          }) as Promise<Record<string, any>>,
          runtime
            .request({
              method: 'GET',
              path: `/api/wallets/${encodeURIComponent(id)}`,
            })
            .catch(() => null) as Promise<Record<string, any> | null>,
          runtime
            .request({
              method: 'GET',
              path: `/wallets/${encodeURIComponent(id)}/api/channels`,
            })
            .catch(() => []) as Promise<Array<Record<string, any>>>,
        ]);
        const liveById = new Map<string, Record<string, any>>();
        if (Array.isArray(liveChannels)) {
          for (const ch of liveChannels) {
            if (typeof ch?.channelId === 'string') {
              liveById.set(ch.channelId, ch);
            }
          }
        }
        const rawChannels = Array.isArray(raw?.node?.channels)
          ? raw.node.channels
          : [];
        const seen = new Set<string>();
        const channels: RecoveryChannelDetail[] = [];
        for (const ch of rawChannels) {
          if (typeof ch?.channelId !== 'string') continue;
          seen.add(ch.channelId);
          const extra = liveById.get(ch.channelId);
          channels.push({
            channelId: ch.channelId,
            status: String(ch.status || extra?.state || 'unknown'),
            localBalanceSats:
              typeof extra?.localBalanceSats === 'number'
                ? extra.localBalanceSats
                : undefined,
            capacitySats:
              typeof extra?.capacitySats === 'number'
                ? extra.capacitySats
                : undefined,
            restoreRecencyUnproven:
              ch.restoreRecencyUnproven === true ||
              extra?.restoreRecencyUnproven === true,
            reestablishRecencyUnproven:
              ch.reestablishRecencyUnproven === true ||
              extra?.reestablishRecencyUnproven === true,
            reestablishSecretMissing:
              ch.reestablishSecretMissing === true ||
              extra?.reestablishSecretMissing === true,
            restoreRevokedRisk:
              ch.restoreRevokedRisk === true ||
              extra?.restoreRevokedRisk === true,
            fundingUnidentified:
              ch.fundingUnidentified === true ||
              extra?.fundingUnidentified === true,
          });
        }
        for (const [channelId, extra] of liveById.entries()) {
          if (seen.has(channelId)) continue;
          channels.push({
            channelId,
            status: String(extra?.state || extra?.status || 'unknown'),
            localBalanceSats:
              typeof extra?.localBalanceSats === 'number'
                ? extra.localBalanceSats
                : undefined,
            capacitySats:
              typeof extra?.capacitySats === 'number'
                ? extra.capacitySats
                : undefined,
            restoreRecencyUnproven: extra?.restoreRecencyUnproven === true,
            reestablishRecencyUnproven:
              extra?.reestablishRecencyUnproven === true,
            reestablishSecretMissing: extra?.reestablishSecretMissing === true,
            restoreRevokedRisk: extra?.restoreRevokedRisk === true,
            fundingUnidentified: extra?.fundingUnidentified === true,
          });
        }
        const best = raw?.capsules?.best ?? null;
        const guardians = Array.isArray(record?.recovery?.guardians)
          ? record.recovery.guardians.filter(
              (g: unknown): g is string => typeof g === 'string',
            )
          : [];
        const autoApplyPhase = (raw?.autoApply?.phase ||
          'idle') as DetailedRecoveryStatus['autoApply']['phase'];
        const autoApplyEnabled = raw?.autoApply?.enabled === true;
        return {
          walletId: id,
          mode: (raw?.mode ||
            record?.recovery?.mode ||
            'peer-storage') as RecoveryMode,
          state: (raw?.state || 'running') as DetailedRecoveryStatus['state'],
          importPending: raw?.importPending === true,
          importComplete:
            raw?.importComplete === true || autoApplyPhase === 'applied',
          autoApply: {
            enabled: autoApplyEnabled,
            phase: autoApplyPhase,
            lastReason:
              typeof raw?.autoApply?.lastReason === 'string'
                ? raw.autoApply.lastReason
                : null,
          },
          capsules: {
            candidates: Number(raw?.capsules?.candidates || 0),
            best: best
              ? {
                  fromPeer: String(best.fromPeer || ''),
                  channelCount: Number(best.channelCount || 0),
                  writerEpoch: String(best.writerEpoch || '0'),
                  latestSequence: String(best.latestSequence || '0'),
                  guardians: Array.isArray(best.guardians)
                    ? best.guardians
                    : [],
                }
              : null,
          },
          guardians,
          guardianHostingAvailable: false,
          guardianRotationAvailable: true,
          channels,
          heldChannels: channels.filter(
            ch =>
              (ch.restoreRecencyUnproven || ch.reestablishRecencyUnproven) &&
              !ch.restoreRevokedRisk,
          ),
          revokedChannels: channels.filter(ch => ch.restoreRevokedRisk),
        };
      },

      async adoptCapsuleGuardians(
        mode: 'quorum' | 'async-remote' = 'quorum',
      ): Promise<void> {
        const id = await requireWalletId();
        const revealed = (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/capsule-guardians`,
          body: { confirm: true },
        })) as { entries?: unknown[] };
        if (!Array.isArray(revealed?.entries) || revealed.entries.length !== 3) {
          throw new Error(
            'The primary node backup did not include three guardian locators.',
          );
        }
        await runtime.request({
          method: 'POST',
          path: `/api/wallets/${encodeURIComponent(id)}/recovery`,
          body: { recoveryMode: mode, recoveryGuardians: revealed.entries },
        });
      },

      async adoptAndRestoreCapsuleGuardians(
        mode: 'quorum' | 'async-remote' = 'quorum',
      ): Promise<RecoveryRestoreResult> {
        const id = await requireWalletId();
        const revealed = (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/capsule-guardians`,
          body: { confirm: true },
        })) as { entries?: unknown[] };
        if (!Array.isArray(revealed?.entries) || revealed.entries.length !== 3) {
          throw new Error(
            'The primary node backup did not include three guardian locators.',
          );
        }
        await runtime.request({
          method: 'POST',
          path: `/api/wallets/${encodeURIComponent(id)}/recovery`,
          body: { recoveryMode: mode, recoveryGuardians: revealed.entries },
        });
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/restore`,
          body: { confirm: true },
        })) as RecoveryRestoreResult;
      },

      async restoreFromGuardians(): Promise<RecoveryRestoreResult> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/restore`,
          body: { confirm: true },
        })) as RecoveryRestoreResult;
      },

      async restoreFromCapsule(unfenced = false): Promise<RecoveryRestoreResult> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/restore-capsule`,
          body: { confirm: true, ...(unfenced ? { unfenced: true } : {}) },
        })) as RecoveryRestoreResult;
      },

      async cancelPendingPeerRestore(): Promise<void> {
        const id = await requireWalletId();
        await runtime.request({
          method: 'POST',
          path: `/api/wallets/${encodeURIComponent(id)}/recovery`,
          body: { recoveryMode: 'peer-storage', recoveryAutoApply: false },
        });
      },

      async updateRecoverySettings(input: {
        recoveryMode?: RecoveryMode;
        recoveryGuardians?: string[];
        recoveryAutoApply?: boolean;
      }): Promise<void> {
        const id = await requireWalletId();
        await runtime.request({
          method: 'POST',
          path: `/api/wallets/${encodeURIComponent(id)}/recovery`,
          body: input,
        });
      },

      async rotateGuardians(
        guardians: string[],
      ): Promise<{ generation?: string; retired?: number }> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/rotate-guardians`,
          body: { confirm: true, guardians },
        })) as { generation?: string; retired?: number };
      },

      async resolveGuardian(uri: string): Promise<ResolvedGuardian> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/recovery/resolve-guardian`,
          body: { uri },
        })) as ResolvedGuardian;
      },

      async quoteSelfClose(channelId: string): Promise<SelfCloseQuote> {
        const id = await requireWalletId();
        const quote = (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/channel/close-quote`,
          body: {
            channelId,
            acceptStaleStateRisk: true,
          },
        })) as Record<string, any>;
        const feeSats = Number(
          quote?.feeSats ?? quote?.networkFeeSats ?? quote?.estimatedFeeSats ?? 0,
        );
        const payoutSats = Number(
          quote?.amountSats ?? quote?.payoutSats ?? quote?.outputSats ?? 0,
        );
        const localSats = Number(
          quote?.localBalanceSats ?? quote?.localSats ?? payoutSats + feeSats,
        );
        return {
          channelId,
          localSats,
          feeSats,
          payoutSats,
        };
      },

      async executeSelfClose(
        channelId: string,
        address?: string,
      ): Promise<{ txid?: string }> {
        const id = await requireWalletId();
        const res = (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/channel/close`,
          body: {
            channelId,
            ...(address ? { address } : {}),
            acceptStaleStateRisk: true,
          },
        })) as Record<string, any>;
        if (res && res.ok === false) {
          throw new Error(
            res.error?.message || res.message || 'Could not close the held channel.',
          );
        }
        return { txid: typeof res?.txid === 'string' ? res.txid : undefined };
      },

      quoteForceClose(channelId: string): Promise<ForceCloseQuote> {
        return embeddedForceClose(runtime, requireWalletId).quoteForceClose(
          channelId,
        );
      },

      executeForceClose(channelId: string): Promise<{ txid?: string }> {
        return embeddedForceClose(runtime, requireWalletId).executeForceClose(
          channelId,
        );
      },

      async getStaticChannelBackup(): Promise<{ encoded: string }> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'GET',
          path: `/wallets/${encodeURIComponent(id)}/api/backup/scb`,
        })) as { encoded: string };
      },

      async restoreStaticChannelBackup(
        encoded: string,
      ): Promise<{ recovering?: string[] }> {
        const id = await requireWalletId();
        return (await runtime.request({
          method: 'POST',
          path: `/wallets/${encodeURIComponent(id)}/api/restore/scb`,
          body: { confirm: true, encoded },
        })) as { recovering?: string[] };
      },
    };

    const buildSeedBackupBundle = async (): Promise<SeedBackupBundle> => {
      const id = await requireWalletId();
      const [record, phraseResult, scbResult, fullRecovery] = await Promise.all([
        runtime.request({
          method: 'GET',
          path: `/api/wallets/${encodeURIComponent(id)}`,
        }) as Promise<Record<string, any>>,
        runtime.request({
          method: 'GET',
          path: `/wallets/${encodeURIComponent(id)}/api/mnemonic`,
        }) as Promise<{ mnemonic?: string }>,
        runtime
          .request({
            method: 'GET',
            path: `/wallets/${encodeURIComponent(id)}/api/backup/scb`,
          })
          .catch(() => null) as Promise<{ encoded?: string } | null>,
        runtime
          .request({
            method: 'GET',
            path: `/api/wallets/${encodeURIComponent(id)}/recovery/export`,
          })
          .catch(() => null) as Promise<{
          mode?: RecoveryMode;
          guardians?: Array<{
            guardianId: string;
            url: string;
            auth?: Record<string, unknown>;
          }>;
        } | null>,
      ]);
      if (!phraseResult?.mnemonic) {
        throw new Error('Could not read the recovery phrase for backup.');
      }
      const payload: SeedBackupPayload = {
        kind: 'chicory-seed-backup',
        format: 1,
        createdAt: new Date().toISOString(),
        wallet: {
          id,
          name: String(record?.name || 'My wallet'),
          network: record?.network || settings.network,
          lfbw: record?.lfbw
            ? {
                primaryUri: record.lfbw.primaryUri,
                primaries: Array.isArray(record.lfbw.primaries)
                  ? record.lfbw.primaries.map((p: Record<string, any>) => ({
                      uri: String(p.uri || ''),
                      ...(p.fallbackUri
                        ? { fallbackUri: String(p.fallbackUri) }
                        : {}),
                      ...(p.trusted !== undefined
                        ? { trusted: !!p.trusted }
                        : {}),
                    }))
                  : undefined,
              }
            : undefined,
          recovery: record?.recovery
            ? {
                mode: record.recovery.mode,
                guardians: Array.isArray(record.recovery.guardians)
                  ? record.recovery.guardians
                  : [],
              }
            : undefined,
          electrum: record?.electrum ?? settings.electrum,
          ...(scbResult?.encoded ? { scb: scbResult.encoded } : {}),
          ...(Array.isArray(fullRecovery?.guardians) &&
          fullRecovery.guardians.length > 0
            ? { recoveryGuardianEntries: fullRecovery.guardians }
            : {}),
        },
      };
      return { payload, mnemonic: phraseResult.mnemonic };
    };

    const exportMobileBackup = async (): Promise<boolean> => {
      const { payload, mnemonic } = await buildSeedBackupBundle();
      return exportSeedBackupFile(payload, mnemonic);
    };

    committed = true;
    return Object.assign(client, {
      openPaymentNotes,
      createWallet: createWalletWithRecovery,
      buildSeedBackupBundle,
      exportMobileBackup,
      ...recoveryMethods,
    });
  } finally {
    // This call owns both the storage lease and the engine's one-per-realm
    // claim. Neither may outlive a failure: an orphaned realm makes every
    // later runtime throw, for the life of the process.
    if (!committed) {
      finishBootRgs();
      try {
        lifecycle?.remove();
      } catch {
        // The engine and its storage still need to close.
      }
      if (engine) await engine.close().catch(() => {});
      try {
        storage.close();
      } catch {
        // Already closed, or closing is what failed. The throw stands.
      }
    }
  }
}

export function embeddedForceClose(
  runtime: {
    request(req: {
      method?: string;
      path: string;
      body?: unknown;
    }): Promise<unknown>;
  },
  requireWalletId: () => Promise<string>,
): Pick<ChannelRecoveryAdapter, 'quoteForceClose' | 'executeForceClose'> {
  return {
    async quoteForceClose(channelId: string): Promise<ForceCloseQuote> {
      const id = await requireWalletId();
      const api = `/wallets/${encodeURIComponent(id)}/api`;
      const [rows, rates] = (await Promise.all([
        runtime.request({ method: 'GET', path: `${api}/channels` }),
        runtime.request({ method: 'GET', path: `${api}/fees/estimates` }),
      ])) as [Record<string, any>[], Record<string, any>];
      const row = Array.isArray(rows)
        ? rows.find(channel => channel?.channelId === channelId)
        : undefined;
      const claim = Math.ceil(Number(rates?.normal) * 121);
      const closeFee =
        row?.isOpener === false
          ? 0
          : row?.isOpener === true &&
              typeof row.feeratePerKw === 'number' &&
              row.feeratePerKw > 0
            ? Math.floor(
                (row.feeratePerKw * (row.isAnchor ? 1_124 : 724)) / 1_000,
              ) + (row.isAnchor ? 660 : 0)
            : NaN;
      const feeSats = claim + closeFee;
      const delay = row?.toSelfDelay;
      return {
        channelId,
        feeSats: claim > 0 && Number.isSafeInteger(feeSats) ? feeSats : null,
        delayBlocks: Number.isSafeInteger(delay) && delay > 0 ? delay : null,
      };
    },

    async executeForceClose(channelId: string): Promise<{ txid?: string }> {
      const id = await requireWalletId();
      const api = `/wallets/${encodeURIComponent(id)}/api`;
      const row = async () => {
        const rows = (await runtime.request({
          method: 'GET',
          path: `${api}/channels`,
        })) as Record<string, any>[];
        return Array.isArray(rows)
          ? rows.find(channel => channel?.channelId === channelId)
          : undefined;
      };
      const held = await row().catch((cause: unknown) => {
        throw new WalletError(
          cause instanceof Error ? cause.message : String(cause),
          'FORCE_CLOSE_FAILED',
        );
      });
      if (!held?.fundingConflict) {
        throw new WalletError(
          'This channel is not on hold any more.',
          'FORCE_CLOSE_FAILED',
        );
      }
      const res = (await runtime
        .request({
          method: 'POST',
          path: `${api}/channel/forceclose`,
          body: { channelId },
        })
        .catch(async cause => {
          if ((await row().catch(() => undefined))?.state === 'FORCE_CLOSED') {
            return { forceClosed: true };
          }
          throw cause;
        })) as Record<string, any>;
      if (res?.forceClosed !== true) {
        throw new WalletError(
          'The wallet did not close this channel.',
          'FORCE_CLOSE_FAILED',
        );
      }
      return {
        txid:
          typeof res.commitmentTxid === 'string'
            ? res.commitmentTxid
            : undefined,
      };
    },
  };
}
