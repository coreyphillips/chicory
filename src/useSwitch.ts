import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assetMessage } from '@beignet/wallet-core';
import type {
  Activity,
  AssetUnit,
  Conversion,
  ConversionReview,
  ConversionSide,
  WalletSnapshot,
} from '@beignet/wallet-core';
import { copy } from './design/copy';
import { haptics } from './design/haptics';
import { errorCode } from './scenes/send/model';
import { MAY_BEGIN_MS, neverBegan } from './services/controllerWallet';
import { recordDiagnostic } from './services/diagnosticLog';
import { errorMessage } from './services/useWalletSession';
import type { WalletAdapter } from './services/wallet';

const words = copy.settings.switching;

/**
 * A switch as it was last heard of. `until` stands beside one that nobody but
 * this phone has spoken of: it may still begin until then.
 */
type Followed = Conversion & { until?: number };

/**
 * The network fee that there was no price for, since it is a lot for what the
 * switch moves, and the rate that asks for the price all the same.
 */
export interface HighFee {
  feeSats: number;
  satPerVbyte: number;
}

/** The switch of a paired wallet, for the row of Settings that makes it. */
export interface Switching {
  /** Why no price can be asked for or agreed to now, or null when one can. */
  blocked: string | null;
  /** The price that was asked for last, until it is agreed to or refused. */
  price: ConversionReview | null;
  /** The unit whose price is being asked for, null for bitcoin. */
  asking: string | null | undefined;
  /** Whether a hold was made that neither its answer nor the wallet tells of. */
  starting: boolean;
  /**
   * Why there was no price, or no switch, and to which unit. `high` is there
   * for a price that can still be asked for, with that fee.
   */
  refused: { to: string | null; message: string; high?: HighFee } | null;
  /** How the switch ended that was under way while the app was open. */
  ended: Conversion | null;
  offers: () => Promise<AssetUnit[]>;
  /**
   * Asks for a price, unless the last one is of the same unit and still good.
   * With `satPerVbyte` it is asked for at that fee rate, which is the one it was
   * refused for (`refused.high`). Answers whether there is one to look at.
   */
  ask: (to: string | null, satPerVbyte?: number) => Promise<boolean>;
  /** Agrees to the price, once. Answers whether a switch may have begun. */
  start: () => Promise<boolean>;
  /** Reads the wallet again. */
  check: () => Promise<void>;
  /** Says no more why there was no switch, nor how one ended. */
  seen: () => void;
}

const isOver = ({ phase }: Conversion) =>
  phase === 'done' || phase === 'returned' || phase === 'closed';

/** The fee that a price was refused for, where the wallet names it. */
function highFee(reason: unknown): HighFee | undefined {
  if (errorCode(reason) !== 'SWITCH_FEE_HIGH') return undefined;
  const { feeSats, satPerVbyte } = reason as Partial<HighFee>;
  return feeSats === undefined || satPerVbyte === undefined
    ? undefined
    : { feeSats, satPerVbyte };
}

/** What the wallet itself says: that a switch runs, or what became of `id`. */
const wordOn = (snapshot: WalletSnapshot, id: string | undefined) =>
  snapshot.conversion ??
  snapshot.activity.find(row => row.id === `switch:${id}`)?.conversion;

const satsOf = (side: ConversionSide | null) =>
  side?.unit === null ? side.sats : null;

/** The row of Activity that wallet-core gives a switch, for one it lacks. */
const rowFor = (conversion: Conversion): Activity => ({
  id: `switch:${conversion.id}`,
  kind: 'transfer',
  title:
    conversion.phase === 'uncertain'
      ? 'Switch result unknown'
      : `Switching to ${conversion.gets?.unit ? 'an asset' : 'Bitcoin'}`,
  description: '',
  amountSats: satsOf(conversion.gives) ?? satsOf(conversion.gets) ?? 0,
  feeSats: conversion.feeSats ?? 0,
  feeKnown: true,
  feeEstimated: true,
  status: conversion.phase === 'uncertain' ? 'uncertain' : 'pending',
  timestamp: conversion.at ?? Date.now(),
  reference: `switch:${conversion.id}`,
  conversion,
});

/**
 * The wallet with the switch `told` over it, for as long as that is under way
 * and the wallet does not name it: in its row of Activity too, which is where
 * the words send whoever wants to know.
 */
function laidOver(snapshot: WalletSnapshot, told: Followed | null) {
  if (!told) return snapshot;
  const word = wordOn(snapshot, told.id);
  const conversion = word ?? told;
  if (conversion === snapshot.conversion || isOver(conversion)) return snapshot;
  const activity =
    word || told.until === undefined
      ? snapshot.activity
      : [rowFor(told), ...snapshot.activity];
  return { ...snapshot, conversion, activity };
}

/**
 * Switches a paired wallet between bitcoin and an asset, and follows that to
 * its end. It lives as long as the wallet is open, so that a price and a switch
 * outlast the screen that asked for them.
 *
 * What the wallet says of a switch counts alone. The answer to the hold, and to
 * a question for the switch by its ID, are laid over the wallet only while it
 * does not name the switch, so that Home, Activity and Settings all read the
 * same. A wallet that stopped right after it had answered may have traded
 * nothing, so the switch is asked for with each read that does not name it.
 *
 * A start is written into the kept view before it is sent, as one whose result
 * nobody knows. An app that is closed before the answer comes opens on that.
 *
 * A wallet that cannot hold an asset is given back as it is.
 */
export function useSwitch({
  client,
  snapshot,
  live,
  maySpend,
  refresh,
  save,
}: {
  client: Pick<
    WalletAdapter,
    'listAssets' | 'quoteConversion' | 'convert' | 'getConversion'
  >;
  /** The wallet as it was read last, or as it was kept. */
  snapshot: WalletSnapshot | undefined;
  /** Whether the wallet answers, so that what it was read as is so now. */
  live: boolean;
  maySpend: boolean;
  /** Reads the wallet again, quietly. */
  refresh: () => Promise<void>;
  /** Writes the view that the app opens on. */
  save: (wallet: WalletSnapshot) => Promise<void>;
}) {
  const [told, setTold] = useState<Followed | null>(null);
  const [price, setPrice] = useState<ConversionReview | null>(null);
  const [asking, setAsking] = useState<string | null>();
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<Switching['refused']>(null);
  const followed = useRef(told);
  /** One without an ID is followed no further than the wallet names it. */
  const follow = useCallback((next: Followed | null) => {
    followed.current = next?.id ? next : null;
    setTold(followed.current);
  }, []);
  /** Takes in what was said of a switch, which may be that nobody knows. */
  const hear = useCallback(
    (said: Conversion) => {
      const at = followed.current;
      follow(
        said.phase === 'uncertain' && at && at.id === said.id
          ? { ...said, at: at.at, until: at.until }
          : said,
      );
    },
    [follow],
  );
  // One thing at a time: a price, a start, or a question after the switch.
  const busy = useRef(false);
  const checking = useRef(false);

  useEffect(() => {
    if (!live || !snapshot) return;
    if (snapshot.conversion) {
      hear(snapshot.conversion);
      setRefused(null);
      if (!busy.current) setPrice(null);
      return;
    }
    const at = followed.current;
    if (!at?.id || isOver(at) || wordOn(snapshot, at.id)) return;
    if (busy.current || checking.current) return;
    checking.current = true;
    client
      .getConversion(at.id)
      .then(
        said => () => hear(said),
        reason => () => {
          if (errorCode(reason) !== 'NOT_FOUND') return;
          // The wallet had named it and knows it no more, so nothing is claimed.
          if (at.until === undefined) follow(null);
          else if (Date.now() >= at.until)
            follow({ ...neverBegan(at), until: undefined });
        },
      )
      .then(take => {
        checking.current = false;
        if (followed.current === at) take();
      });
  }, [client, follow, hear, live, snapshot]);

  const wallet = useMemo(
    () => snapshot && laidOver(snapshot, told),
    [snapshot, told],
  );
  const word = told && snapshot ? wordOn(snapshot, told.id) ?? told : null;
  const ended = word && isOver(word) ? word : null;
  const now = useRef({ snapshot, wallet, price, ended });
  now.current = { snapshot, wallet, price, ended };

  const refuse = useCallback(
    (refusal: Switching['refused'], reason: unknown) => {
      const message = errorMessage(reason);
      const code = errorCode(reason) || undefined;
      recordDiagnostic({ phase: 'ui', code, message });
      haptics.error();
      setRefused(refusal);
    },
    [],
  );

  const ask = useCallback(
    async (to: string | null, satPerVbyte?: number) => {
      const last = now.current.price;
      if (busy.current || now.current.wallet?.conversion) return false;
      // Asked for again with its fee, the price stays refused for it until
      // there is an answer, under the control that was tapped.
      const again = satPerVbyte !== undefined;
      if (!again) setRefused(null);
      follow(null);
      if (last?.to === to && Date.now() < last.expiresAt) return true;
      busy.current = true;
      setPrice(null);
      setAsking(to);
      try {
        const asked = client.quoteConversion(
          again ? { to, satPerVbyte } : { to },
        );
        const review = await asked.catch(reason => {
          // Fees are past that rate by now, which is said without a figure.
          // What the fee is, only a question without a rate brings up.
          if (!again || errorCode(reason) !== 'SWITCH_FEERATE') throw reason;
          return client.quoteConversion({ to });
        });
        setPrice(review);
        setRefused(null);
        return true;
      } catch (reason) {
        const message = errorMessage(reason);
        refuse({ to, message, high: highFee(reason) }, reason);
        return false;
      } finally {
        busy.current = false;
        setAsking(undefined);
      }
    },
    [client, follow, refuse],
  );

  /** The wallet as the app is to open on it. */
  const toKeep = useCallback((read: WalletSnapshot) => {
    const at = followed.current;
    if (at?.until === undefined) return laidOver(read, at);
    const message = assetMessage('uncertain');
    return laidOver(read, { ...at, phase: 'uncertain', message });
  }, []);
  const keep = useCallback(async () => {
    const read = now.current.snapshot;
    if (read) await save(toKeep(read)).catch(() => {});
  }, [save, toKeep]);
  /** Goes on with a switch that the kept view tells of. */
  const resume = useCallback(
    (kept: WalletSnapshot) => {
      if (kept.conversion && !followed.current) follow(kept.conversion);
    },
    [follow],
  );

  const start = useCallback(async () => {
    const review = now.current.price;
    if (!review || busy.current || Date.now() >= review.expiresAt) return false;
    busy.current = true;
    setStarting(true);
    follow({
      id: review.id,
      phase: 'starting',
      message: assetMessage('starting'),
      gives: review.gives,
      gets: review.getsAbout,
      feeSats: review.feeSats,
      feeFromBalanceSats: review.feeFromBalanceSats,
      at: Date.now(),
      until: review.expiresAt + MAY_BEGIN_MS,
    });
    try {
      await keep();
      hear(await client.convert(review));
      return true;
    } catch (reason) {
      // An error says that nothing began.
      follow(null);
      keep();
      const message = words.nothing(errorMessage(reason));
      refuse({ to: review.to, message }, reason);
      return false;
    } finally {
      busy.current = false;
      setPrice(null);
      setStarting(false);
      refresh();
    }
  }, [client, follow, hear, keep, refresh, refuse]);

  const seen = useCallback(() => {
    setRefused(null);
    if (now.current.ended) follow(null);
  }, [follow]);
  const offers = useCallback(() => client.listAssets(), [client]);
  const blocked = !live ? words.waiting : maySpend ? null : words.viewOnly;
  const unheard = starting && told?.until !== undefined;
  const switching = useMemo<Switching>(
    () => ({
      blocked,
      price,
      asking,
      starting: unheard,
      refused,
      ended,
      offers,
      ask,
      start,
      check: refresh,
      seen,
    }),
    [
      blocked,
      price,
      asking,
      unheard,
      refused,
      ended,
      offers,
      ask,
      start,
      refresh,
      seen,
    ],
  );
  return {
    wallet,
    switching: snapshot?.wallet.assets ? switching : undefined,
    toKeep,
    resume,
  };
}
