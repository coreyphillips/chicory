import { Buffer } from 'buffer';
import { Socks5Client, Socks5Error } from '../src/embedded/socks';

type TorService = typeof import('../src/services/tor');
type DeviceClient = typeof import('../src/embedded/client');

// Loaded afresh for every test. Tor runs at most once per process, and the
// service remembers a start for the life of the module, so a start, failure
// or stop in one test would otherwise decide the next.
let TcpSocket: typeof import('react-native-tcp-socket').default;
let RnTor: typeof import('react-native-nitro-tor').RnTor;
let ensureTorReady: TorService['ensureTorReady'];
let isOnionHost: TorService['isOnionHost'];
let stopTor: TorService['stopTor'];
let torPhase: TorService['torPhase'];
let TOR_SOCKS_PORT: TorService['TOR_SOCKS_PORT'];
let NativeWalletSocket: typeof import('../src/embedded/network').NativeWalletSocket;
let openDeviceWallet: DeviceClient['openDeviceWallet'];
let validateDeviceSettings: DeviceClient['validateDeviceSettings'];
let recentDiagnostics: typeof import('../src/services/diagnosticLog').recentDiagnostics;

jest.mock('@op-engineering/op-sqlite', () => ({
  IOS_LIBRARY_PATH: '/device/Library',
  ANDROID_FILES_PATH: '/device/files',
}));
jest.mock('react-native-tcp-socket', () => {
  class FakeSocket {
    static instances: FakeSocket[] = [];
    listeners = new Map<string, ((...values: any[]) => void)[]>();
    written: any[] = [];
    connectOptions: any = null;
    destroyed = false;
    ended = false;
    encoding: string | null = null;
    constructor() {
      FakeSocket.instances.push(this);
    }
    on(event: string, listener: (...values: any[]) => void) {
      this.listeners.set(event, [
        ...(this.listeners.get(event) ?? []),
        listener,
      ]);
      return this;
    }
    emit(event: string, ...values: any[]) {
      for (const listener of this.listeners.get(event) ?? [])
        listener(...values);
    }
    connect(options: any, callback?: () => void) {
      this.connectOptions = options;
      if (callback) this.on('connect', callback);
      return this;
    }
    write(bytes: any, _encoding?: any, callback?: (error?: Error) => void) {
      this.written.push(require('buffer').Buffer.from(bytes));
      callback?.();
      return true;
    }
    setEncoding(value: string) {
      this.encoding = value;
      return this;
    }
    destroy() {
      this.destroyed = true;
      return this;
    }
    end() {
      this.ended = true;
      return this;
    }
    setTimeout() {
      return this;
    }
    setKeepAlive() {
      return this;
    }
    setNoDelay() {
      return this;
    }
    pause() {
      return this;
    }
    resume() {
      return this;
    }
  }
  return {
    Socket: FakeSocket,
    createConnection: jest.fn((options: any, callback?: () => void) => {
      const socket = new FakeSocket();
      socket.connect(options, callback);
      return socket;
    }),
    connectTLS: jest.fn((options: any) => {
      const socket = new FakeSocket();
      socket.connect(options);
      return socket;
    }),
  };
});

const sockets = () => (TcpSocket.Socket as any).instances as any[];
const settle = () =>
  new Promise<void>(resolve => setImmediate(() => resolve()));
const ONION = 'ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ln2ad.onion';

/** A successful SOCKS5 reply for an IPv4-shaped bind address. */
const grantReply = Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);

/** Closed after each test: an open wallet keeps dialing on a timer. */
const opened: Awaited<ReturnType<DeviceClient['openDeviceWallet']>>[] = [];
afterEach(async () => {
  await Promise.allSettled(opened.splice(0).map(client => client.close()));
});

beforeEach(() => {
  jest.resetModules();
  TcpSocket = require('react-native-tcp-socket');
  ({ RnTor } = require('react-native-nitro-tor'));
  ({ ensureTorReady, isOnionHost, stopTor, torPhase, TOR_SOCKS_PORT } =
    require('../src/services/tor') as TorService);
  ({ NativeWalletSocket } = require('../src/embedded/network'));
  const device = require('../src/embedded/client') as DeviceClient;
  ({ validateDeviceSettings } = device);
  openDeviceWallet = async (...input) => {
    const client = await device.openDeviceWallet(...input);
    opened.push(client);
    return client;
  };
  ({ recentDiagnostics } = require('../src/services/diagnosticLog'));
  jest.clearAllMocks();
  jest.mocked(RnTor.startTorIfNotRunning).mockResolvedValue({
    is_success: true,
    onion_address: 'testonionaddress.onion:9050',
    control: '127.0.0.1:9051',
    error_message: '',
  });
  jest.mocked(RnTor.getServiceStatus).mockResolvedValue(1);
  jest.mocked(RnTor.deleteHiddenService).mockResolvedValue(true);
  sockets().length = 0;
});

test('onion hosts are recognised regardless of case or padding, and clearnet hosts are not', () => {
  expect(isOnionHost(ONION)).toBe(true);
  expect(isOnionHost(` ${ONION.toUpperCase()} `)).toBe(true);
  expect(isOnionHost('bitkit.to')).toBe(false);
  expect(isOnionHost('onion.example.com')).toBe(false);
  expect(isOnionHost('')).toBe(false);
});

test('the SOCKS request names the destination host so Tor resolves it, never this device', () => {
  const client = new Socks5Client(ONION, 9735);
  expect(Array.from(client.greeting())).toEqual([0x05, 0x01, 0x00]);
  const progress = client.push(Buffer.from([0x05, 0x00]));
  const request = progress.send as Buffer;
  expect(Array.from(request.subarray(0, 4))).toEqual([0x05, 0x01, 0x00, 0x03]);
  expect(request[4]).toBe(ONION.length);
  expect(
    Buffer.from(request.subarray(5, 5 + ONION.length)).toString('ascii'),
  ).toBe(ONION);
  expect(request.readUInt16BE(5 + ONION.length)).toBe(9735);
  expect(progress.ready).toBeUndefined();
});

test('destination bytes arriving with the final reply are kept and delivered in order', () => {
  const client = new Socks5Client(ONION, 9735);
  client.push(Buffer.from([0x05, 0x00]));
  const progress = client.push(
    Buffer.concat([grantReply, Buffer.from('init', 'ascii')]),
  );
  expect(progress.ready).toBe(true);
  expect(progress.leftover?.toString('ascii')).toBe('init');
});

test('a reply split across chunks completes without consuming destination bytes early', () => {
  const client = new Socks5Client(ONION, 9735);
  expect(client.push(Buffer.from([0x05])).send).toBeUndefined();
  expect(client.push(Buffer.from([0x00])).send).toBeDefined();
  expect(client.push(grantReply.subarray(0, 3)).ready).toBeUndefined();
  expect(client.push(grantReply.subarray(3)).ready).toBe(true);
});

test('a refused connection reports the Tor failure and its destination', () => {
  const client = new Socks5Client(ONION, 9735);
  client.push(Buffer.from([0x05, 0x00]));
  const reply = Buffer.from(grantReply);
  reply[1] = 0x04;
  expect(() => client.push(reply)).toThrow(Socks5Error);
  expect(() =>
    new Socks5Client(ONION, 9735).push(Buffer.from([0x04, 0x00])),
  ).toThrow('did not answer with SOCKS5');
});

test('a proxy demanding authentication is refused rather than answered', () => {
  expect(() =>
    new Socks5Client(ONION, 9735).push(Buffer.from([0x05, 0x02])),
  ).toThrow('unsupported login');
});

test('Tor starts once for concurrent callers and drops the onion service it publishes', async () => {
  await Promise.all([ensureTorReady(), ensureTorReady()]);
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledWith(
    expect.objectContaining({ socks_port: TOR_SOCKS_PORT }),
  );
  expect(RnTor.deleteHiddenService).toHaveBeenCalledWith('testonionaddress');
  expect(torPhase()).toBe('ready');
  await ensureTorReady();
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
});

/** What the library reports once its start gave up: there is no daemon. */
const STATUS_GONE = 2;
const failedStart = {
  is_success: false,
  onion_address: '',
  control: '',
  error_message: 'Failed to initialize Tor service',
};
// Names Tor, so the wallet reports it as the private network being unavailable.
const TOR_GONE =
  'Tor is not running and cannot start again until the app is reopened.';

test('after a failed bootstrap the next onion dials report a stable error instead of starting Tor again', async () => {
  // A second start in the same process aborts the app from native code
  // (tor_run_main -> pubsub_install -> tor_abort_).
  jest.mocked(RnTor.getServiceStatus).mockResolvedValue(STATUS_GONE);
  jest.mocked(RnTor.startTorIfNotRunning).mockResolvedValue(failedStart);
  await expect(ensureTorReady()).rejects.toThrow(
    'Failed to initialize Tor service',
  );
  expect(torPhase()).toBe('failed');
  expect(RnTor.deleteHiddenService).not.toHaveBeenCalled();

  const errors: string[] = [];
  for (let dial = 0; dial < 2; dial++) {
    const socket = new NativeWalletSocket({
      host: ONION,
      port: 9735,
      tls: false,
    });
    socket.on('error', (error: Error) => errors.push(error.message));
    await settle();
  }
  expect(errors).toEqual([TOR_GONE, TOR_GONE]);
  expect(torPhase()).toBe('failed');
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  expect(sockets().map(socket => socket.connectOptions)).toEqual([null, null]);
});

test('a daemon that turns out to be running after a failed start is used, not started again', async () => {
  jest.mocked(RnTor.getServiceStatus).mockResolvedValue(STATUS_GONE);
  jest.mocked(RnTor.startTorIfNotRunning).mockResolvedValue(failedStart);
  await expect(ensureTorReady()).rejects.toThrow(
    'Failed to initialize Tor service',
  );
  jest.mocked(RnTor.getServiceStatus).mockResolvedValue(1);
  await ensureTorReady();
  expect(torPhase()).toBe('ready');
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
});

test('a daemon still bootstrapping when the start gives up is waited on, not started again', async () => {
  jest.useFakeTimers();
  try {
    jest
      .mocked(RnTor.getServiceStatus)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValue(1);
    jest.mocked(RnTor.startTorIfNotRunning).mockResolvedValue(failedStart);
    let ready = false;
    const pending = ensureTorReady().then(() => {
      ready = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(ready).toBe(false);
    expect(torPhase()).toBe('starting');
    await jest.advanceTimersByTimeAsync(5000);
    await pending;
    expect(torPhase()).toBe('ready');
    expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('Tor start, ready and failure reach Diagnostics with how long each took', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(RnTor.startTorIfNotRunning).mockImplementationOnce(
      () =>
        new Promise(resolve =>
          setTimeout(() => resolve(failedStart), 30000),
        ) as ReturnType<typeof RnTor.startTorIfNotRunning>,
    );
    jest.mocked(RnTor.getServiceStatus).mockResolvedValue(STATUS_GONE);
    const failed = ensureTorReady().catch(() => {});
    await jest.advanceTimersByTimeAsync(30000);
    await failed;
    jest.mocked(RnTor.getServiceStatus).mockResolvedValue(1);
    await ensureTorReady();
    expect(
      recentDiagnostics().map(({ phase, message }) => ({ phase, message })),
    ).toEqual([
      { phase: 'tor', message: 'starting' },
      {
        phase: 'tor',
        message: 'failed after 30000ms: Failed to initialize Tor service',
      },
      { phase: 'tor', message: 'waiting on the running daemon' },
      { phase: 'tor', message: 'ready after 0ms' },
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test('stopping the daemon is final for the process: the next onion connection does not start it again', async () => {
  await ensureTorReady();
  await stopTor();
  expect(RnTor.shutdownService).toHaveBeenCalledTimes(1);
  expect(torPhase()).toBe('stopped');
  jest.mocked(RnTor.getServiceStatus).mockResolvedValue(STATUS_GONE);
  await expect(ensureTorReady()).rejects.toThrow(TOR_GONE);
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
});

test('a native socket error that arrives as a string reaches the engine as an Error', async () => {
  const socket = new NativeWalletSocket({
    host: '127.0.0.1',
    port: 9735,
    tls: false,
  });
  const seen: unknown[] = [];
  socket.on('error', error => seen.push(error));
  await settle();
  const native = sockets().at(-1)!;
  native.emit('error', 'connection reset');
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBeInstanceOf(Error);
  expect((seen[0] as Error).message).toBe('connection reset');
});

test('a clearnet endpoint dials directly and never starts Tor', async () => {
  const socket = new NativeWalletSocket({
    host: 'bitkit.to',
    port: 9999,
    tls: true,
  });
  await settle();
  expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
  expect(TcpSocket.connectTLS).toHaveBeenCalledWith(
    expect.objectContaining({ host: 'bitkit.to', port: 9999 }),
  );
  expect(socket.remoteAddress).toBe('bitkit.to');
});

test('an onion peer starts Tor, tunnels through the local proxy and connects only once the destination answers', async () => {
  const socket = new NativeWalletSocket({
    host: ONION,
    port: 9735,
    tls: false,
  });
  const events: string[] = [];
  socket.on('connect', () => events.push('connect'));
  socket.on('data', (chunk: Buffer) =>
    events.push(`data:${chunk.toString('ascii')}`),
  );
  await settle();
  expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  const native = sockets()[0];
  expect(native.connectOptions).toEqual(
    expect.objectContaining({ host: '127.0.0.1', port: TOR_SOCKS_PORT }),
  );

  // Bytes written before the tunnel opens must not join the SOCKS conversation.
  socket.write(Buffer.from('act1', 'ascii'));
  native.emit('connect');
  expect(events).toEqual([]);
  expect(native.written).toHaveLength(1);
  expect(Array.from(native.written[0])).toEqual([0x05, 0x01, 0x00]);

  native.emit('data', Buffer.from([0x05, 0x00]));
  expect(native.written[1][3]).toBe(0x03);
  expect(events).toEqual([]);

  native.emit('data', Buffer.concat([grantReply, Buffer.from('hi', 'ascii')]));
  expect(native.written[2].toString('ascii')).toBe('act1');
  expect(events).toEqual(['connect', 'data:hi']);
  expect(socket.readyState).toBe('open');
});

test('an onion endpoint asking for TLS is refused instead of dialling', () => {
  expect(
    () => new NativeWalletSocket({ host: ONION, port: 50002, tls: true }),
  ).toThrow('without TLS');
  expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
});

test('a Tor failure closes the pending connection without touching the native socket', async () => {
  jest
    .mocked(RnTor.startTorIfNotRunning)
    .mockRejectedValue(new Error('Tor is unavailable'));
  const socket = new NativeWalletSocket({
    host: ONION,
    port: 9735,
    tls: false,
  });
  const errors: string[] = [];
  let closed = false;
  socket.on('error', (error: Error) => errors.push(error.message));
  socket.on('close', () => {
    closed = true;
  });
  await settle();
  expect(errors).toEqual(['Tor is unavailable']);
  expect(closed).toBe(true);
  expect(sockets()[0].connectOptions).toBeNull();
  expect(sockets()[0].destroyed).toBe(false);
});

test('closing an onion connection before Tor is ready never dials the proxy', async () => {
  const socket = new NativeWalletSocket({
    host: ONION,
    port: 9735,
    tls: false,
  });
  socket.destroy();
  await settle();
  expect(sockets()[0].connectOptions).toBeNull();
  expect(sockets()[0].destroyed).toBe(false);
  expect(socket.destroyed).toBe(true);
});

test('a proxy that accepts the connection but never answers gives up instead of hanging', async () => {
  jest.useFakeTimers();
  try {
    const socket = new NativeWalletSocket({
      host: ONION,
      port: 9735,
      tls: false,
    });
    const errors: string[] = [];
    socket.on('error', (error: Error) => errors.push(error.message));
    await jest.advanceTimersByTimeAsync(0);
    const native = sockets()[0];
    expect(native.connectOptions).not.toBeNull();
    native.emit('connect');
    await jest.advanceTimersByTimeAsync(180000);
    expect(errors).toEqual([`Tor did not open a connection to ${ONION}:9735.`]);
    expect(socket.destroyed).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

const mockRuntime = {
  request: jest.fn(),
  close: jest.fn(),
  setAppBackgrounded: jest.fn(),
  redialPrimaries: jest.fn(),
};
const mockStorage = {
  openPaymentNotes: jest.fn(),
  volume: { read: (): Buffer | null => null },
  databaseFactory: jest.fn(),
  close: jest.fn(),
};
jest.mock('@beignet/portable-engine', () => ({
  createPortableRuntime: jest.fn(async () => mockRuntime),
  createRelaySocketFactory: jest.fn(),
}));
jest.mock('../src/embedded/storage', () => ({
  hasLegacyDeviceKey: jest.fn().mockResolvedValue(false),
  openEncryptedDeviceStorage: jest.fn(async () => mockStorage),
}));
jest.mock('../src/embedded/seed', () => ({
  withDeviceSeedSource: (value: unknown) => value,
}));

describe('opening a device wallet', () => {
  const profile = (
    electrum: { host: string; port: number; tls: boolean },
    transport: 'native' | 'relay' = 'native',
  ) => ({
    network: 'regtest' as const,
    electrum,
    primaryUri: '',
    transport,
    relayUrl: '',
    relayToken: '',
  });

  test('private notes stay on the device client side of the payment runtime', async () => {
    const client = await openDeviceWallet(
      profile({ host: '127.0.0.1', port: 60001, tls: false }),
    );
    try {
      expect(client.openPaymentNotes).toBe(mockStorage.openPaymentNotes);
      const { createPortableRuntime } = require('@beignet/portable-engine');
      expect(createPortableRuntime.mock.calls.at(-1)[0]).not.toHaveProperty(
        'openPaymentNotes',
      );
    } finally {
      await client.close();
    }
  });

  test('the open Android wallet receives background and foreground state until it closes', async () => {
    const { AppState, Platform } = require('react-native');
    const originalOs = Platform.OS;
    const originalState = AppState.currentState;
    Platform.OS = 'android';
    AppState.currentState = 'background';
    const remove = jest.fn();
    const subscribe = jest
      .spyOn(AppState, 'addEventListener')
      .mockReturnValue({ remove });
    try {
      const client = await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
      );
      const change = subscribe.mock.calls.at(-1)![1] as (state: string) => void;
      change('inactive');
      change('active');
      change('background');
      expect(mockRuntime.setAppBackgrounded.mock.calls).toEqual([
        [true],
        [false],
        [true],
      ]);
      await client.close();
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      subscribe.mockRestore();
      Platform.OS = originalOs;
      AppState.currentState = originalState;
    }
  });

  test.each(['android', 'ios'])(
    'a primary that dropped is dialed on return, and often while in front (%s)',
    async os => {
      const { AppState, Platform } = require('react-native');
      const originalOs = Platform.OS;
      const originalState = AppState.currentState;
      Platform.OS = os;
      AppState.currentState = 'active';
      mockRuntime.redialPrimaries.mockClear();
      const subscribe = jest
        .spyOn(AppState, 'addEventListener')
        .mockReturnValue({ remove: jest.fn() });
      const every = jest.spyOn(globalThis, 'setInterval');
      try {
        const client = await openDeviceWallet(
          profile({ host: '127.0.0.1', port: 60001, tls: false }),
        );
        const change = subscribe.mock.calls.at(-1)![1] as (s: string) => void;
        const [again] = every.mock.calls.at(-1)!;
        const calls = () => mockRuntime.redialPrimaries.mock.calls.length;
        expect(calls()).toBe(0);
        AppState.currentState = 'background';
        change('background');
        again();
        expect(calls()).toBe(0);
        AppState.currentState = 'active';
        change('active');
        expect(calls()).toBe(1);
        again();
        expect(calls()).toBe(2);
        const cleared = jest.spyOn(globalThis, 'clearInterval');
        await client.close();
        expect(cleared).toHaveBeenCalledWith(every.mock.results.at(-1)!.value);
        cleared.mockRestore();
      } finally {
        every.mockRestore();
        subscribe.mockRestore();
        Platform.OS = originalOs;
        AppState.currentState = originalState;
      }
    },
  );

  test('a peer disconnect while in front redials promptly instead of waiting for the interval', async () => {
    jest.useFakeTimers();
    const { AppState } = require('react-native');
    const originalState = AppState.currentState;
    AppState.currentState = 'active';
    mockRuntime.redialPrimaries.mockClear();
    const { createPortableRuntime } = require('@beignet/portable-engine');
    const seen = jest.fn();
    let engineDiagnostic:
      | ((event: { phase: string; message: string }) => void)
      | undefined;
    jest
      .mocked(createPortableRuntime)
      .mockImplementationOnce(async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
        engineDiagnostic = opts.onDiagnostic;
        return mockRuntime;
      });
    try {
      const client = await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
        seen,
      );
      engineDiagnostic?.({
        phase: 'peer:disconnect',
        message: '02'.repeat(33) + ' closed by us: Pong timeout',
      });
      expect(seen).toHaveBeenCalledTimes(1);
      expect(mockRuntime.redialPrimaries).not.toHaveBeenCalled();
      jest.advanceTimersByTime(500);
      expect(mockRuntime.redialPrimaries).toHaveBeenCalledTimes(1);
      await client.close();
    } finally {
      AppState.currentState = originalState;
      jest.useRealTimers();
    }
  });

  describe('waiting for boot rapid gossip sync on mainnet', () => {
    const mainnetProfile = () => ({
      ...profile({ host: '127.0.0.1', port: 50002, tls: true }),
      network: 'mainnet' as const,
    });
    const ESTIMATE = '/wallets/w1/api/payment/estimate';
    const GRAPH_INFO = '/wallets/w1/api/graph/info';

    test('mainnet route-finding waits for gossip-synced before pricing', async () => {
      jest.useFakeTimers();
      const { createPortableRuntime } = require('@beignet/portable-engine');
      let engineDiagnostic:
        | ((event: { phase: string; message: string }) => void)
        | undefined;
      jest
        .mocked(createPortableRuntime)
        .mockImplementationOnce(
          async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
            engineDiagnostic = opts.onDiagnostic;
            return mockRuntime;
          },
        );
      mockRuntime.request.mockImplementation(async (req: { path: string }) => {
        if (req.path === GRAPH_INFO) return { nodeCount: 100, channelCount: 200 };
        if (req.path === ESTIMATE) return { estimatedFeeSats: 5 };
        return {};
      });
      try {
        const client = await openDeviceWallet(mainnetProfile());
        opened.push(client);
        engineDiagnostic?.({ phase: 'engine-perf', message: 'create 900ms' });
        engineDiagnostic?.({
          phase: 'engine-perf',
          message: 'restore-graph 5000ms channels 7838 nodes 4814',
        });

        let resolved = false;
        const estimate = (client as any)._runtime
          .request({
            method: 'POST',
            path: ESTIMATE,
            body: { bolt11: 'lnbc100n1test' },
          })
          .then((value: unknown) => {
            resolved = true;
            return value;
          });

        await jest.advanceTimersByTimeAsync(1000);
        expect(resolved).toBe(false);
        expect(
          mockRuntime.request.mock.calls.map(([req]) => req.path),
        ).not.toContain(ESTIMATE);

        engineDiagnostic?.({
          phase: 'engine-perf',
          message:
            'gossip-synced download 500ms apply 3200ms busy 650ms slices 78 channels 21151',
        });
        expect(await estimate).toEqual({ estimatedFeeSats: 5 });
        expect(resolved).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    test('mainnet route-finding does not wait when graph info already has lastSyncAt', async () => {
      jest.useFakeTimers();
      const { createPortableRuntime } = require('@beignet/portable-engine');
      let engineDiagnostic:
        | ((event: { phase: string; message: string }) => void)
        | undefined;
      jest
        .mocked(createPortableRuntime)
        .mockImplementationOnce(
          async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
            engineDiagnostic = opts.onDiagnostic;
            return mockRuntime;
          },
        );
      mockRuntime.request.mockImplementation(async (req: { path: string }) => {
        if (req.path === GRAPH_INFO)
          return { nodeCount: 9000, channelCount: 21151, lastSyncAt: Date.now() };
        if (req.path === ESTIMATE) return { estimatedFeeSats: 3 };
        return {};
      });
      try {
        const client = await openDeviceWallet(mainnetProfile());
        opened.push(client);
        engineDiagnostic?.({ phase: 'engine-perf', message: 'create 900ms' });

        const result = await (client as any)._runtime.request({
          method: 'POST',
          path: ESTIMATE,
          body: { bolt11: 'lnbc100n1test' },
        });
        expect(result).toEqual({ estimatedFeeSats: 3 });
      } finally {
        jest.useRealTimers();
      }
    });

    test('mainnet route-finding falls back after the post-restore deadline if RGS never finishes', async () => {
      jest.useFakeTimers();
      const { createPortableRuntime } = require('@beignet/portable-engine');
      const seen = jest.fn();
      let engineDiagnostic:
        | ((event: { phase: string; message: string }) => void)
        | undefined;
      jest
        .mocked(createPortableRuntime)
        .mockImplementationOnce(
          async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
            engineDiagnostic = opts.onDiagnostic;
            return mockRuntime;
          },
        );
      mockRuntime.request.mockImplementation(async (req: { path: string }) => {
        if (req.path === GRAPH_INFO) return { nodeCount: 100, channelCount: 200 };
        if (req.path === ESTIMATE) return { estimatedFeeSats: 9 };
        return {};
      });
      try {
        const client = await openDeviceWallet(mainnetProfile(), seen);
        opened.push(client);
        engineDiagnostic?.({ phase: 'engine-perf', message: 'create 900ms' });
        engineDiagnostic?.({
          phase: 'engine-perf',
          message: 'restore-graph 5000ms channels 7838 nodes 4814',
        });

        const estimate = (client as any)._runtime.request({
          method: 'POST',
          path: ESTIMATE,
          body: { bolt11: 'lnbc100n1test' },
        });
        await jest.advanceTimersByTimeAsync(11999);
        expect(
          mockRuntime.request.mock.calls.map(([req]) => req.path),
        ).not.toContain(ESTIMATE);

        await jest.advanceTimersByTimeAsync(1);
        expect(await estimate).toEqual({ estimatedFeeSats: 9 });
        expect(seen).toHaveBeenCalledWith(
          expect.objectContaining({ phase: 'gossip' }),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    test('closing while waiting for boot RGS rejects without sending to the engine', async () => {
      jest.useFakeTimers();
      const { createPortableRuntime } = require('@beignet/portable-engine');
      let engineDiagnostic:
        | ((event: { phase: string; message: string }) => void)
        | undefined;
      jest
        .mocked(createPortableRuntime)
        .mockImplementationOnce(
          async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
            engineDiagnostic = opts.onDiagnostic;
            return mockRuntime;
          },
        );
      mockRuntime.request.mockImplementation(async (req: { path: string }) => {
        if (req.path === GRAPH_INFO) return { nodeCount: 100, channelCount: 200 };
        return {};
      });
      try {
        const client = await openDeviceWallet(mainnetProfile());
        engineDiagnostic?.({ phase: 'engine-perf', message: 'create 900ms' });
        const pending = (client as any)._runtime
          .request({
            method: 'POST',
            path: ESTIMATE,
            body: { bolt11: 'lnbc100n1test' },
          })
          .then(
            () => 'ok',
            (error: Error) => error.message,
          );
        await jest.advanceTimersByTimeAsync(10);
        await client.close();
        expect(await pending).toBe(
          'The wallet closed before the payment could be prepared.',
        );
        expect(
          mockRuntime.request.mock.calls.map(([req]) => req.path),
        ).not.toContain(ESTIMATE);
      } finally {
        jest.useRealTimers();
      }
    });

    test('non-mainnet networks do not wait for boot RGS', async () => {
      const { createPortableRuntime } = require('@beignet/portable-engine');
      let engineDiagnostic:
        | ((event: { phase: string; message: string }) => void)
        | undefined;
      jest
        .mocked(createPortableRuntime)
        .mockImplementationOnce(
          async (opts: { onDiagnostic?: typeof engineDiagnostic }) => {
            engineDiagnostic = opts.onDiagnostic;
            return mockRuntime;
          },
        );
      mockRuntime.request.mockResolvedValue({ estimatedFeeSats: 2 });
      const client = await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
      );
      opened.push(client);
      engineDiagnostic?.({ phase: 'engine-perf', message: 'create 900ms' });
      const result = await (client as any)._runtime.request({
        method: 'POST',
        path: ESTIMATE,
        body: { bolt11: 'lnbcrt100n1test' },
      });
      expect(result).toEqual({ estimatedFeeSats: 2 });
      expect(
        mockRuntime.request.mock.calls.map(([req]) => req.path),
      ).toEqual([ESTIMATE]);
    });
  });

  test('an onion Electrum server waits for Tor before the chain check runs', async () => {
    await openDeviceWallet(profile({ host: ONION, port: 50001, tls: false }));
    expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  });

  // The engine's chain check gives Electrum 5 seconds, less than Tor takes to
  // build its first circuit to an onion service (#179).
  describe('a start with an onion Electrum server', () => {
    const onionElectrum = () =>
      profile({ host: ONION, port: 50001, tls: false });
    const engineRequests = () =>
      mockRuntime.request.mock.calls.map(([request]) => request.path);
    const settleAll = async () => {
      for (let i = 0; i < 10; i++) await settle();
    };
    /** Play Tor's side of one SOCKS exchange, ending with this reply. */
    const answer = (native: any, reply: Buffer) => {
      native.emit('connect');
      native.emit('data', Buffer.from([0x05, 0x00]));
      native.emit('data', reply);
    };
    const unreachable = Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);

    test('waits until Tor has opened a connection to the server, then closes it unused', async () => {
      const client = await openDeviceWallet(onionElectrum());
      client.selectWallet('w1');
      const started = client.startWallet();
      await settleAll();
      expect(sockets()).toHaveLength(1);
      const native = sockets()[0];
      expect(native.connectOptions).toEqual(
        expect.objectContaining({ host: '127.0.0.1', port: TOR_SOCKS_PORT }),
      );
      expect(engineRequests()).toEqual([]);
      answer(native, grantReply);
      await started;
      expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
      // The SOCKS request named the server; nothing was sent to the server.
      expect(native.written).toHaveLength(2);
      expect(native.written[1].includes(Buffer.from(ONION, 'ascii'))).toBe(
        true,
      );
      expect(native.destroyed).toBe(true);
    });

    test("fails with Tor's reason when Tor cannot reach the server, and never asks the engine", async () => {
      const client = await openDeviceWallet(onionElectrum());
      client.selectWallet('w1');
      const started = client.startWallet().then(
        () => 'started',
        (error: Error) => error.message,
      );
      await settleAll();
      answer(sockets()[0], unreachable);
      expect(await started).toContain('Tor could not reach this address.');
      expect(engineRequests()).toEqual([]);
    });

    test('a start and a setup retry at once share one connection', async () => {
      const client = await openDeviceWallet(onionElectrum());
      client.selectWallet('w1');
      const started = client.startWallet();
      const retried = client.retrySetup();
      await settleAll();
      expect(sockets()).toHaveLength(1);
      answer(sockets()[0], grantReply);
      await Promise.all([started, retried]);
      expect(engineRequests()).toEqual([
        '/api/wallets/w1/start',
        '/api/wallets/w1/lfbw/setup',
      ]);
    });

    test('a later start opens a fresh connection, after a failure too', async () => {
      const client = await openDeviceWallet(onionElectrum());
      client.selectWallet('w1');
      const failed = client.startWallet().catch(() => {});
      await settleAll();
      answer(sockets()[0], unreachable);
      await failed;
      const started = client.startWallet();
      await settleAll();
      expect(sockets()).toHaveLength(2);
      answer(sockets()[1], grantReply);
      await started;
      expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
    });

    test('closing while the connection opens never starts the engine', async () => {
      const client = await openDeviceWallet(onionElectrum());
      client.selectWallet('w1');
      const started = client.startWallet().then(
        () => 'started',
        (error: Error) => error.message,
      );
      await settleAll();
      await client.close();
      answer(sockets()[0], grantReply);
      expect(await started).toBe('The wallet closed before it started.');
      expect(engineRequests()).toEqual([]);
    });

    test('a clearnet Electrum server starts at once, with no extra connection', async () => {
      const client = await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
      );
      client.selectWallet('w1');
      await client.startWallet();
      expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
      expect(sockets()).toHaveLength(0);
    });
  });

  const onionPrimary = `${'ab'.repeat(33)}@${ONION}:9735`;
  const registry = (primaryUri: string, fallbackUri?: string) =>
    Buffer.from(
      JSON.stringify({
        record: {
          network: 'regtest',
          lfbw: { enabled: true, primaryUri, primaryFallbackUri: fallbackUri },
        },
      }),
    );

  test('an onion primary in the stored wallet warms Tor at open, without waiting for the dial', async () => {
    const read = mockStorage.volume.read;
    mockStorage.volume.read = (() =>
      registry(onionPrimary)) as unknown as typeof read;
    try {
      await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
      );
    } finally {
      mockStorage.volume.read = read;
    }
    // Started once here; the engine's own dial later joins the same start.
    expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, onionPrimary])(
    'Iroh warms Tor only with an onion fallback: %s',
    async fallback => {
      const read = mockStorage.volume.read;
      mockStorage.volume.read = (() =>
        registry(
          `${'ab'.repeat(33)}@iroh:${'cd'.repeat(32)}`,
          fallback,
        )) as unknown as typeof read;
      try {
        await openDeviceWallet(
          profile({ host: '127.0.0.1', port: 60001, tls: false }),
        );
        expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(
          fallback ? 1 : 0,
        );
        expect(
          require('@beignet/portable-engine').createPortableRuntime,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            iroh: { factory: expect.any(Function), discovery: false },
          }),
        );
      } finally {
        mockStorage.volume.read = read;
      }
    },
  );

  const rankedRegistry = (
    entries: Array<{ uri: string; fallbackUri?: string }>,
  ) =>
    Buffer.from(
      JSON.stringify({
        record: {
          network: 'regtest',
          lfbw: {
            enabled: true,
            primaryUri: entries[0]?.uri,
            primaryFallbackUri: entries[0]?.fallbackUri,
            primaries: entries.map((entry, index) => ({
              pubkey: entry.uri.split('@')[0],
              uri: entry.uri,
              fallbackUri: entry.fallbackUri,
              trusted: true,
              setup: 'ready',
              rank: index + 1,
            })),
          },
        },
      }),
    );
  const tcpPrimary = `${'ab'.repeat(33)}@127.0.0.1:9735`;
  const irohPrimary = `${'cd'.repeat(33)}@iroh:${'ef'.repeat(32)}`;
  // A Porch link (coreyphillips/beignet#1980): the node waits at a relay.
  const porchPrimary = `${'cd'.repeat(33)}@wss://porch.example/v1/p/${'a'.repeat(32)}`;

  // Tor starts at most once per module, and the module is loaded afresh per
  // test, so each shape of list is its own test.
  test.each([
    ['a TCP primary ranked above an onion one', [{ uri: tcpPrimary }, { uri: onionPrimary }], 1, false],
    ['an Iroh primary with an onion fallback ranked second', [{ uri: tcpPrimary }, { uri: irohPrimary, fallbackUri: `${'cd'.repeat(33)}@${ONION}:9735` }], 1, true],
    ['two clearnet primaries', [{ uri: tcpPrimary }, { uri: `${'cd'.repeat(33)}@10.0.0.2:9735` }], 0, false],
    // The relay is a clearnet host, with or without a port in its URL.
    ['a Porch primary', [{ uri: porchPrimary }], 0, false],
    ['a Porch primary whose relay names a port', [{ uri: porchPrimary.replace('porch.example', 'porch.example:8443') }, { uri: tcpPrimary }], 0, false],
  ] as const)(
    'with several primaries Tor warms when any of them, or any fallback, is an onion: %s (coreyphillips/beignet#1924)',
    async (_name, entries, starts, iroh) => {
      const read = mockStorage.volume.read;
      mockStorage.volume.read = (() =>
        rankedRegistry([...entries])) as unknown as typeof read;
      try {
        await openDeviceWallet(
          profile({ host: '127.0.0.1', port: 60001, tls: false }),
        );
        expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(starts);
        if (iroh)
          expect(
            require('@beignet/portable-engine').createPortableRuntime,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              iroh: { factory: expect.any(Function), discovery: false },
            }),
          );
      } finally {
        mockStorage.volume.read = read;
      }
    },
  );

  test('an Iroh primary at any rank refuses Relay networking', async () => {
    const read = mockStorage.volume.read;
    mockStorage.volume.read = (() =>
      rankedRegistry([{ uri: tcpPrimary }, { uri: irohPrimary }])) as unknown as typeof read;
    try {
      await expect(
        openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }, 'relay'),
          relayUrl: 'wss://relay.example',
          relayToken: 'x'.repeat(32),
        }),
      ).rejects.toThrow('Select Native in Network settings');
      expect(mockStorage.close).toHaveBeenCalled();
    } finally {
      mockStorage.volume.read = read;
    }
  });

  test.each([
    ['ranked below another node', () => rankedRegistry([{ uri: tcpPrimary }, { uri: porchPrimary }])],
    ['as a wallet\'s only primary', () => registry(porchPrimary)],
    ['through a local relay', () => registry(`${'cd'.repeat(33)}@ws://127.0.0.1:2114/v1/p/${'a'.repeat(32)}`)],
  ])(
    'a Porch primary refuses Relay networking and releases storage: %s (coreyphillips/beignet#1980)',
    async (_name, stored) => {
      const read = mockStorage.volume.read;
      mockStorage.volume.read = (() => stored()) as unknown as typeof read;
      try {
        await expect(
          openDeviceWallet({
            ...profile({ host: '127.0.0.1', port: 60001, tls: false }, 'relay'),
            relayUrl: 'wss://relay.example',
            relayToken: 'x'.repeat(32),
          }),
        ).rejects.toThrow(
          'A Porch link requires Native networking. Select Native in Network settings before opening this wallet.',
        );
        expect(
          require('@beignet/portable-engine').createPortableRuntime,
        ).not.toHaveBeenCalled();
        expect(mockStorage.close).toHaveBeenCalled();
      } finally {
        mockStorage.volume.read = read;
      }
    },
  );

  test('a Porch link as the profile\'s primary refuses Relay networking too', async () => {
    await expect(
      openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }, 'relay'),
        primaryUri: porchPrimary,
        relayUrl: 'wss://relay.example',
        relayToken: 'x'.repeat(32),
      }),
    ).rejects.toThrow('A Porch link requires Native networking');
    expect(mockStorage.close).toHaveBeenCalled();
  });

  test('a clearnet primary on Relay networking is not mistaken for a Porch link', async () => {
    const read = mockStorage.volume.read;
    mockStorage.volume.read = (() =>
      registry(tcpPrimary)) as unknown as typeof read;
    try {
      await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }, 'relay'),
        primaryUri: tcpPrimary,
        relayUrl: 'wss://relay.example',
        relayToken: 'x'.repeat(32),
      });
      expect(
        require('@beignet/portable-engine').createPortableRuntime,
      ).toHaveBeenCalledTimes(1);
    } finally {
      mockStorage.volume.read = read;
    }
  });

  test('a stored Iroh primary explains how to recover from Relay networking and releases storage', async () => {
    const read = mockStorage.volume.read;
    mockStorage.volume.read = (() =>
      registry(
        `${'ab'.repeat(33)}@iroh:${'cd'.repeat(32)}`,
      )) as unknown as typeof read;
    try {
      await expect(
        openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }, 'relay'),
          relayUrl: 'wss://relay.example',
          relayToken: 'x'.repeat(32),
        }),
      ).rejects.toThrow('Select Native in Network settings');
      expect(
        require('@beignet/portable-engine').createPortableRuntime,
      ).not.toHaveBeenCalled();
      expect(mockStorage.close).toHaveBeenCalled();
    } finally {
      mockStorage.volume.read = read;
    }
  });

  test('an onion primary in the profile warms Tor at open too', async () => {
    await openDeviceWallet({
      ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
      primaryUri: onionPrimary,
    });
    expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
  });

  test('a clearnet primary does not start Tor at open', async () => {
    const read = mockStorage.volume.read;
    mockStorage.volume.read = (() =>
      registry(`${'ab'.repeat(33)}@127.0.0.1:9735`)) as unknown as typeof read;
    try {
      await openDeviceWallet(
        profile({ host: '127.0.0.1', port: 60001, tls: false }),
      );
    } finally {
      mockStorage.volume.read = read;
    }
    expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
  });

  test('a clearnet Electrum server opens the wallet without starting Tor', async () => {
    await openDeviceWallet(
      profile({ host: '127.0.0.1', port: 60001, tls: false }),
    );
    expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
  });

  describe('the engine start and the primary dial', () => {
    /** Longer than the engine's 15 second budget for the whole dial. */
    const BOOTSTRAP_MS = 40000;
    const engineRequests = () =>
      mockRuntime.request.mock.calls.map(([request]) => request.path);

    beforeEach(() => {
      jest.useFakeTimers();
      jest.mocked(RnTor.startTorIfNotRunning).mockImplementation(
        () =>
          new Promise(resolve =>
            setTimeout(
              () =>
                resolve({
                  is_success: true,
                  onion_address: 'testonionaddress.onion:9050',
                  control: '127.0.0.1:9051',
                  error_message: '',
                }),
              BOOTSTRAP_MS,
            ),
          ) as ReturnType<typeof RnTor.startTorIfNotRunning>,
      );
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    test('a new wallet with an onion primary is created only once a slow Tor bootstrap is done', async () => {
      // The engine starts inside the create request and dials the primary.
      const onionNode = `02${'ab'.repeat(32)}@${ONION}:9735`;
      const client = await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
        primaryUri: onionNode,
      });
      const created = client
        .createWallet({
          name: 'My wallet',
          network: 'regtest',
          primaryUri: onionNode,
        })
        .catch(() => {});
      await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS - 1);
      expect(engineRequests()).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      await created;
      expect(engineRequests()).toEqual(['/api/wallets']);
      expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
    });

    test('a new wallet with the default Iroh primary is created at once and never starts Tor', async () => {
      const {
        DEFAULT_MAINNET_PRIMARY_URI,
      } = require('../src/services/networks');
      const client = await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
        primaryUri: DEFAULT_MAINNET_PRIMARY_URI,
      });
      const created = client
        .createWallet({
          name: 'My wallet',
          network: 'regtest',
          primaryUri: DEFAULT_MAINNET_PRIMARY_URI,
        })
        .catch(() => {});
      await jest.advanceTimersByTimeAsync(0);
      await created;
      expect(engineRequests()).toEqual(['/api/wallets']);
      expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
    });

    test.each([
      [
        'legacy Iroh with onion fallback',
        () => registry(irohPrimary, onionPrimary),
      ],
      [
        'ranked Iroh with onion fallback',
        () => rankedRegistry([{ uri: irohPrimary, fallbackUri: onionPrimary }]),
      ],
      [
        'direct peer first',
        () => rankedRegistry([{ uri: tcpPrimary }, { uri: onionPrimary }]),
      ],
      [
        'onion peer first',
        () => rankedRegistry([{ uri: onionPrimary }, { uri: tcpPrimary }]),
      ],
    ] as const)(
      '%s starts while Tor warms and gates only the onion dial',
      async (_, saved) => {
        const read = jest
          .spyOn(mockStorage.volume, 'read')
          .mockImplementation(saved);
        try {
          const client = await openDeviceWallet(
            profile({ host: '127.0.0.1', port: 60001, tls: false }),
          );
          client.selectWallet('w1');
          const started = client.startWallet();
          const [{ preparePrimaryDial }] = require('@beignet/portable-engine')
            .createPortableRuntime.mock.calls[0];
          await preparePrimaryDial('127.0.0.1');
          let onionReady = false;
          const onion = preparePrimaryDial(ONION).then(() => {
            onionReady = true;
          });
          await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS - 1);
          expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
          expect(onionReady).toBe(false);
          await jest.advanceTimersByTimeAsync(1);
          await Promise.all([started, onion]);
          expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
          await client.close();
        } finally {
          read.mockRestore();
        }
      },
    );

    test('a stored onion primary holds the start and the setup retry until Tor is ready', async () => {
      const read = mockStorage.volume.read;
      mockStorage.volume.read = (() =>
        registry(onionPrimary)) as unknown as typeof read;
      try {
        const client = await openDeviceWallet(
          profile({ host: '127.0.0.1', port: 60001, tls: false }),
        );
        client.selectWallet('w1');
        const started = client.startWallet();
        const retried = client.retrySetup();
        await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS - 1);
        expect(engineRequests()).toEqual([]);
        await jest.advanceTimersByTimeAsync(1);
        await Promise.all([started, retried]);
        expect(engineRequests()).toEqual([
          '/api/wallets/w1/start',
          '/api/wallets/w1/lfbw/setup',
        ]);
      } finally {
        mockStorage.volume.read = read;
      }
    });

    test('a start goes ahead when Tor fails, so the dial reports why', async () => {
      jest.mocked(RnTor.startTorIfNotRunning).mockResolvedValue(failedStart);
      jest.mocked(RnTor.getServiceStatus).mockResolvedValue(STATUS_GONE);
      const client = await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
        primaryUri: onionPrimary,
      });
      client.selectWallet('w1');
      await client.startWallet();
      expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
      expect(torPhase()).toBe('failed');
    });

    test('closing while the start waits for Tor never starts the engine', async () => {
      const client = await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
        primaryUri: onionPrimary,
      });
      client.selectWallet('w1');
      const started = client.startWallet().then(
        () => 'started',
        (error: Error) => error.message,
      );
      await client.close();
      await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS);
      expect(await started).toBe('The wallet closed before it started.');
      expect(engineRequests()).toEqual([]);
    });

    // Ranking another node (coreyphillips/beignet#1924) dials it at once
    // under the same budget, so an onion node waits for Tor as a start does.
    describe('adding a primary node', () => {
      const ADD = '/wallets/w1/api/primaries/add';
      // Node keys the client validates: compressed, so 02 or 03 first.
      const onionNode = `02${'ab'.repeat(32)}@${ONION}:9735`;
      const clearnetNode = `03${'cd'.repeat(32)}@127.0.0.1:9736`;
      const irohNode = `03${'cd'.repeat(32)}@iroh:${'ef'.repeat(32)}`;
      const irohFallback = `03${'cd'.repeat(32)}@${ONION}:9735`;
      const answering = () =>
        mockRuntime.request.mockImplementation(
          async ({ path }: { path: string }) =>
            path === '/api/config'
              ? { engineVersion: '0.38.0-portable', primariesAvailable: true }
              : path === '/api/wallets/w1'
              ? { id: 'w1', lfbw: { enabled: true, primaries: [] } }
              : {},
        );
      afterEach(() => {
        mockRuntime.request.mockReset();
      });

      test('an onion node is added only once Tor is ready', async () => {
        answering();
        const client = await openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
          primaryUri: `${'ab'.repeat(33)}@127.0.0.1:9735`,
        });
        client.selectWallet('w1');
        const added = client.addPrimary({ uri: onionNode }).catch(() => {});
        await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS - 1);
        expect(engineRequests()).not.toContain(ADD);
        await jest.advanceTimersByTimeAsync(1);
        await added;
        expect(engineRequests()).toContain(ADD);
        expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
      });

      test('a clearnet node is added at once, without starting Tor', async () => {
        answering();
        const client = await openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
          primaryUri: `${'ab'.repeat(33)}@127.0.0.1:9735`,
        });
        client.selectWallet('w1');
        await client
          .addPrimary({ uri: clearnetNode })
          .catch(() => {});
        expect(engineRequests()).toContain(ADD);
        expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
      });

      test('a Porch node is added at once, without starting Tor', async () => {
        answering();
        const client = await openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
          primaryUri: `${'ab'.repeat(33)}@127.0.0.1:9735`,
        });
        client.selectWallet('w1');
        await client
          .addPrimary({
            uri: `03${'cd'.repeat(32)}@wss://porch.example/v1/p/${'a'.repeat(32)}`,
          })
          .catch(() => {});
        expect(engineRequests()).toContain(ADD);
        expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
      });

      test('an Iroh node with an onion fallback is added at once and warms Tor', async () => {
        answering();
        const client = await openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
          primaryUri: `${'ab'.repeat(33)}@127.0.0.1:9735`,
        });
        client.selectWallet('w1');
        await client
          .addPrimary({ uri: irohNode, fallbackUri: irohFallback })
          .catch(() => {});
        expect(engineRequests()).toContain(ADD);
        expect(RnTor.startTorIfNotRunning).toHaveBeenCalledTimes(1);
      });

      test('closing while the add waits for Tor never reaches the engine', async () => {
        answering();
        const client = await openDeviceWallet({
          ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
          primaryUri: `${'ab'.repeat(33)}@127.0.0.1:9735`,
        });
        client.selectWallet('w1');
        const added = client.addPrimary({ uri: onionNode }).then(
          () => 'added',
          (error: Error) => error.message,
        );
        // The config and the record are read, and the add is waiting on Tor.
        await jest.advanceTimersByTimeAsync(1);
        expect(engineRequests()).not.toContain(ADD);
        await client.close();
        await jest.advanceTimersByTimeAsync(BOOTSTRAP_MS);
        expect(await added).toBe('The wallet closed before the node was added.');
        expect(engineRequests()).not.toContain(ADD);
      });
    });

    test.each([
      ['a clearnet primary', `${'ab'.repeat(33)}@127.0.0.1:9735`],
      ['an Iroh primary', `${'ab'.repeat(33)}@iroh:${'cd'.repeat(32)}`],
      [
        'a Porch primary',
        `${'ab'.repeat(33)}@wss://porch.example/v1/p/${'a'.repeat(32)}`,
      ],
    ])('%s starts the engine at once', async (_, primaryUri) => {
      const client = await openDeviceWallet({
        ...profile({ host: '127.0.0.1', port: 60001, tls: false }),
        primaryUri,
      });
      client.selectWallet('w1');
      await client.startWallet();
      expect(engineRequests()).toEqual(['/api/wallets/w1/start']);
      expect(RnTor.startTorIfNotRunning).not.toHaveBeenCalled();
    });
  });

  test('an onion Electrum server with TLS is rejected before anything opens', () => {
    expect(() =>
      validateDeviceSettings(profile({ host: ONION, port: 50002, tls: true })),
    ).toThrow('without TLS');
  });
});
