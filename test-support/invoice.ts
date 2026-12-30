/* eslint-disable no-bitwise -- a bech32 checksum is bit arithmetic */
/**
 * Invoices for the suites to pay: laid out as BOLT 11 lays one out, with a
 * checksum that is right, so the parser reads them, and a signature that is
 * not, so nobody else would.
 */
import { hex } from './fixtures';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const PREFIX = { mainnet: 'lnbc', testnet: 'lntb', regtest: 'lnbcrt' };
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

/** Hex as five-bit words, zero padded, as an invoice writes a field. */
function words(bytes: string): number[] {
  const bits = [...bytes.match(/../g)!]
    .map(byte => parseInt(byte, 16).toString(2).padStart(8, '0'))
    .join('');
  const padded = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0');
  return padded.match(/.{5}/g)!.map(group => parseInt(group, 2));
}

/** A tagged field: its type, its length in two words, then its data. */
const field = (tag: number, data: number[]) => [
  tag,
  data.length >> 5,
  data.length & 31,
  ...data,
];

/** The six words that bech32 closes `data` with, behind `prefix`. */
function checksum(prefix: string, data: number[]): number[] {
  const letters = [...prefix].map(letter => letter.charCodeAt(0));
  let sum = 1;
  for (const word of [
    ...letters.map(code => code >> 5),
    0,
    ...letters.map(code => code & 31),
    ...data,
    ...Array(6).fill(0),
  ]) {
    const top = sum >> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ word;
    GENERATORS.forEach((generator, at) => {
      if ((top >> at) & 1) sum ^= generator;
    });
  }
  sum ^= 1;
  return [25, 20, 15, 10, 5, 0].map(at => (sum >> at) & 31);
}

/**
 * An invoice of its own for each `seed`, for `sats`, or for as much as the
 * payer likes. Its payment hash is `hashOf(seed)`.
 */
export function invoiceOf({
  sats,
  seed = 0,
  network = 'regtest',
}: {
  sats?: number;
  seed?: number;
  network?: keyof typeof PREFIX;
} = {}): string {
  const prefix = `${PREFIX[network]}${sats ? `${sats * 10}n` : ''}`;
  const data = [
    ...Array(7).fill(0),
    ...field(16, words(hex(seed + 900))),
    ...field(1, words(hashOf(seed))),
    ...Array(104).fill(0),
  ];
  return `${prefix}1${[...data, ...checksum(prefix, data)]
    .map(word => CHARSET[word])
    .join('')}`;
}

/** The payment hash of `invoiceOf({ seed })`. */
export const hashOf = (seed: number) => hex(seed + 600);
