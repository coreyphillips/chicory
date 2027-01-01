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
it('takes a code for a phone that knows units, and no version after it', () => {
  const later = qr.replace('v=1', 'v=2');
  expect(parseControllerInvitation(later, 1000)).toEqual(
    parseControllerInvitation(qr, 1000),
  );
  expect(() => parseControllerInvitation(later, 2000)).toThrow('expired');
  for (const version of ['', 'v=&', 'v=0&', 'v=02&', 'v=3&', 'v=1&v=2&']) {
    expect(() =>
      parseControllerInvitation(qr.replace('v=1&', version), 1000),
    ).toThrow('Scan the pairing QR');
  }
});
it('says in every request that it knows units', async () => {
  const asked = [
    { op: 'claim', invite: 'x', label: 'Phone' },
    { op: 'status', walletId: 'pocket', network: 'regtest' },
    { op: 'wallet', walletId: 'pocket', action: 'snapshot', args: [] },
    { op: 'wallet', walletId: 'pocket', action: 'send', args: [{ id: 'r' }] },
    { op: 'notifications', subscription: null },
    { op: 'forget' },
    // Not for a caller to say otherwise.
    { op: 'status', units: 0 },
  ];
  for (const payload of asked) {
    const native = peer({ ok: true, result: {} });
    const session = createControllerTransport(target, native);
    await session.request(payload);
    const raw = Buffer.from(native.write.mock.calls[0][1], 'base64');
    expect(JSON.parse(raw.slice(4).toString())).toEqual({
      ...payload,
      units: 1,
    });
    await session.close();
  }
});
it('handles fragmented native reads and sends a single framed wallet command', async () => {
  const native = peer({ ok: true, result: { name: 'Wallet' } });
  const session = createControllerTransport(target, native);
  const req = { op: 'wallet', action: 'snapshot' };
  await expect(session.request(req)).resolves.toEqual({ name: 'Wallet' });
  const raw = Buffer.from(native.write.mock.calls[0][1], 'base64');
  expect(raw.readUInt32BE(0)).toBe(raw.length - 4);
  expect(JSON.parse(raw.slice(4).toString())).toEqual({ ...req, units: 1 });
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
it('hands on the fee a switch was refused for with its rate, both or neither', async () => {
  const code = 'SWITCH_FEE_HIGH';
  /** What is known of a refusal beside its words. */
  const refused = async (figures: object) => {
    const error = { code, message: 'The fee is high.', ...figures };
    const session = createControllerTransport(
      target,
      peer({ ok: false, error }),
    );
    const reason = await session
      .request<Error>({ op: 'wallet', action: 'quoteConversion' })
      .catch((thrown: Error) => thrown);
    await session.close();
    expect(reason.message).toBe('The fee is high.');
    return { ...reason };
  };
  const plain = { code, fromController: true };
  const high = { feeSats: 22_500, satPerVbyte: 20.5 };
  expect(await refused({ ...high, more: 1 })).toEqual({ ...plain, ...high });
  for (const figures of [
    {},
    { feeSats: 22_500 },
    { satPerVbyte: 20.5 },
    { ...high, feeSats: '22500' },
    { ...high, feeSats: 22_500.5 },
    { ...high, feeSats: -1 },
    { ...high, satPerVbyte: null },
    { ...high, satPerVbyte: 0 },
  ]) {
    expect(await refused(figures)).toEqual(plain);
  }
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
