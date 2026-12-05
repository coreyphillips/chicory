import { Buffer } from 'buffer';
import 'react-native-url-polyfill/auto';
import {
  createControllerTransport,
  parseControllerInvitation,
} from '../src/services/controllerTransport';

const target = {
  host: 'a'.repeat(64),
  relay: 'https://relay.example.org/',
  deviceSecret: Buffer.alloc(32).toString('base64'),
};
const qr =
  'chicory://pair?v=1&host=' +
  target.host +
  '&relay=' +
  encodeURIComponent(target.relay) +
  '&wallet=pocket&network=regtest&invite=' +
  'x'.repeat(43) +
  '&expires=2000';

function peer(packet: object) {
  const body = Buffer.from(JSON.stringify(packet));
  const frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  let cursor = 0;
  return {
    bind: jest.fn(async () => target.host),
    connectController: jest.fn(async () => {}),
    write: jest.fn(async (_id: string, _data: string) => {}),
    closeConnection: jest.fn(async () => {}),
    closeEndpoint: jest.fn(async () => {}),
    read: jest.fn(async (_id: string, limit: number) => {
      const size = Math.min(3, limit);
      const chunk = frame.slice(cursor, cursor + size);
      cursor += chunk.length;
      return chunk.toString('base64');
    }),
  };
}
it('accepts a pinned invitation, rejects payments, ambiguous invitations and expired enrollment', () => {
  expect(
    parseControllerInvitation(qr + '&addr=127.0.0.1%3A1234', 1000),
  ).toMatchObject({
    host: target.host,
    walletId: 'pocket',
    network: 'regtest',
    addresses: ['127.0.0.1:1234'],
  });
  for (const invalid of [
    'bitcoin:bc1abc',
    'lnbc100...',
    qr + '&host=' + target.host,
    qr + '&addr=bad',
    qr.replace('https', 'http'),
  ]) {
    expect(() => parseControllerInvitation(invalid, 1000)).toThrow();
  }
  expect(() => parseControllerInvitation(qr, 2000)).toThrow('expired');
});
it('handles fragmented native reads and sends a single framed wallet command', async () => {
  const native = peer({ ok: true, result: { name: 'Wallet' } });
  const session = createControllerTransport(target, native);
  const req = { op: 'wallet', action: 'snapshot' };
  await expect(session.request(req)).resolves.toEqual({ name: 'Wallet' });
  const raw = Buffer.from(native.write.mock.calls[0][1], 'base64');
  expect(raw.readUInt32BE(0)).toBe(raw.length - 4);
  expect(JSON.parse(raw.slice(4).toString())).toEqual(req);
  expect(native.connectController).toHaveBeenCalledTimes(1);
  expect(native.closeConnection).toHaveBeenCalledTimes(1);
  await session.close();
  expect(native.closeEndpoint).toHaveBeenCalledTimes(1);
});
it('preserves grant rejection and treats a lost payment reply as uncertain without retry', async () => {
  const native = peer({
    ok: false,
    error: { code: 'DEVICE_NOT_PAIRED', message: 'Pair again.' },
  });
  const session = createControllerTransport(target, native);
  await expect(session.request({ op: 'status' })).rejects.toMatchObject({
    code: 'DEVICE_NOT_PAIRED',
  });
  native.read.mockRejectedValueOnce(new Error('connection lost'));
  await expect(
    session.request({ op: 'wallet', action: 'send' }),
  ).rejects.toMatchObject({ code: 'RESULT_UNCERTAIN' });
  expect(native.write).toHaveBeenCalledTimes(2);
  await session.close();
});
it('rejects oversized responses and cancels an outstanding native read', async () => {
  const native = peer({ ok: true, result: null });
  native.read.mockResolvedValueOnce('/////w==');
  const session = createControllerTransport(target, native);
  await expect(session.request({ op: 'status' })).rejects.toMatchObject({
    code: 'CONTROLLER_OFFLINE',
  });
  const ac = new AbortController();
  native.read.mockImplementationOnce(async () => {
    ac.abort();
    return new Promise<string>(() => {});
  });
  await expect(
    session.request({ op: 'status' }, ac.signal),
  ).rejects.toMatchObject({ code: 'CONTROLLER_OFFLINE' });
  expect(native.closeConnection).toHaveBeenCalledTimes(2);
  await session.close();
});
it('rebinds on the next connection after a native dial failure', async () => {
  const native = peer({ ok: true, result: 'connected' });
  native.connectController.mockRejectedValueOnce(new Error('stale endpoint'));
  const session = createControllerTransport(target, native);
  await expect(session.request({ op: 'status' })).rejects.toMatchObject({
    code: 'CONTROLLER_OFFLINE',
  });
  expect(native.write).not.toHaveBeenCalled();
  await expect(session.request({ op: 'status' })).resolves.toBe('connected');
  expect(native.bind).toHaveBeenCalledTimes(2);
  await session.close();
});

it('returns an interrupted read even if its native stream is still closing', async () => {
  const native = peer({ ok: true, result: {} });
  native.read.mockImplementation(() => new Promise(() => {}));
  native.closeConnection.mockImplementation(() => new Promise(() => {}));
  const session = createControllerTransport(target, native);
  const signal = new AbortController();
  const reading = session.request({ op: 'status' }, signal.signal);
  signal.abort();
  await expect(reading).rejects.toMatchObject({ code: 'CONTROLLER_OFFLINE' });
  expect(native.closeConnection).toHaveBeenCalledTimes(1);
  await session.close();
});
