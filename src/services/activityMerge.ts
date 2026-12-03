import type { Activity, WalletSnapshot } from '@beignet/wallet-core';

/**
 * A wallet never shows less than it already knew. A read that answers with
 * fewer rows than the app has, or that shows a settled payment as something
 * less, has lost a record, not learned something: completed payments do not
 * disappear and a settled Lightning payment does not reverse. So each read
 * is merged into what the app knew for that wallet instead of replacing it.
 *
 * Only what a read lost is put back. Every real change a read brings is
 * taken as it is: a new row, a pending payment that completes or fails, a
 * request that gets paid or expires. A row the read includes again gives way
 * to the read's version, so the merge holds nothing back once the engine's
 * own ledger answers in full.
 */

/**
 * A Lightning payment that settled: a payment hash and no transaction. The
 * engine builds a saved request's row under the same id whether it is paid,
 * still open or expired, so a read that lost the payment shows this id as a
 * request, expired, pending, or a partial on-chain receive.
 */
export const settledLightning = (row: Activity): boolean =>
  row.status === 'completed' && !!row.paymentHash && !row.txid;

/**
 * A settled payment out of several channels at once. Its transaction also
 * funds those channels, so once the engine forgets the send, which it does
 * after seven days, it reads that transaction under the transaction's own id
 * as a transfer between the wallet's channels.
 */
const settledChannelSend = (row: Activity): boolean =>
  row.status === 'completed' &&
  !!row.txid &&
  row.id.startsWith('channel-send:');

/**
 * `read`, plus every completed row of `known` that `read` leaves out, with a
 * settled Lightning payment kept over a read that shows its id as anything
 * less than completed. A kept row that another row carries the transaction
 * of is dropped, so an on-chain receive the engine moved onto its request
 * shows once. A settled channel send keeps its transaction's own row and
 * this app's submission of it out, so the payment, and the note saved under
 * its id, outlive the engine's record of it. Newest first, as the engine
 * orders its own rows.
 */
export function mergeActivity(
  known: readonly Activity[],
  read: readonly Activity[],
): Activity[] {
  const byId = new Map(read.map(row => [row.id, row]));
  const before = new Map(known.map(row => [row.id, row]));
  const out: Activity[] = read.map(row => {
    const was = before.get(row.id);
    if (was?.drain && row.drain)
      return was.drain.revision > row.drain.revision ? was : row;
    return was && settledLightning(was) && row.status !== 'completed'
      ? was
      : row;
  });
  // A send whose transaction the engine reports dropped, or no longer
  // confirmed, has not settled as far as the chain knows. It neither claims
  // that transaction nor is put back over it.
  const dropped = new Set(
    read.flatMap(row =>
      row.txid &&
      (row.dropped ||
        (row.id === `transaction:${row.txid}` && row.status !== 'completed'))
        ? [row.txid]
        : [],
    ),
  );
  const kept = known.filter(
    row =>
      (row.status === 'completed' || row.drain) &&
      !byId.has(row.id) &&
      !(settledChannelSend(row) && dropped.has(row.txid!)),
  );
  const both = [...out, ...kept];
  const settled = both.filter(
    row => settledChannelSend(row) && !dropped.has(row.txid!),
  );
  const claimed = new Set(settled.map(row => `transaction:${row.txid}`));
  // The client that sent it shows its submission again once the engine's
  // record is gone, as it was when submitted, often still pending.
  const sends = new Set(settled.map(row => row.channelSend?.id));
  const merged = settled.length
    ? both.filter(
        row =>
          // A credit on it, as when the send paid the wallet's own
          // address, is the other side of the payment and stays.
          !(claimed.has(row.id) && row.kind !== 'received') &&
          !(
            row.id.startsWith('submission:') &&
            row.channelSend &&
            sends.has(row.channelSend.id)
          ),
      )
    : both;
  const drainTxids = new Set(merged.flatMap(row => row.drain?.txids ?? []));
  // Which rows were put back rather than read, and which rows carry each
  // transaction, both by the row itself, so the same row listed twice is
  // still one row. Looked up rather than searched for: this runs on every
  // read, over a history that only grows.
  const putBack = new Set(kept);
  const carriers = carriersOf(kept.length ? merged : []);
  const shown = merged.filter(
    row =>
      (row.drain || !row.txid || !drainTxids.has(row.txid)) &&
      (row.drain ||
        !putBack.has(row) ||
        !row.txid ||
        !carriedElsewhere(carriers, row)),
  );
  return kept.length ? shown.sort((a, b) => b.timestamp - a.timestamp) : shown;
}

/**
 * What `row` carries its transaction as. A settled channel send is the
 * paying side of a transaction the wallet can also receive, as when it pays
 * its own saved address, so only another channel send repeats it.
 */
const carriedAs = (row: Activity): string =>
  settledChannelSend(row) ? `channel-send:${row.txid}` : row.txid!;

/** Each transaction among `rows`, as carried, with the rows that carry it. */
function carriersOf(rows: readonly Activity[]): Map<string, Set<Activity>> {
  const carriers = new Map<string, Set<Activity>>();
  for (const row of rows) {
    if (!row.txid) continue;
    const holding = carriers.get(carriedAs(row));
    if (holding) holding.add(row);
    else carriers.set(carriedAs(row), new Set([row]));
  }
  return carriers;
}

/** Whether a row other than `row` carries `row`'s transaction. */
function carriedElsewhere(
  carriers: Map<string, Set<Activity>>,
  row: Activity,
): boolean {
  const holding = row.txid ? carriers.get(carriedAs(row)) : undefined;
  return !!holding && (holding.size > 1 || !holding.has(row));
}

/**
 * `read` with its history merged into what the app knew. The balance, the
 * primary's state, the notes and the read's time are the read's own: the
 * page keeps following the engine while its history is kept whole.
 */
export function mergeSnapshot(
  known: WalletSnapshot | null,
  read: WalletSnapshot,
): WalletSnapshot {
  if (!known) return read;
  return { ...read, activity: mergeActivity(known.activity, read.activity) };
}
