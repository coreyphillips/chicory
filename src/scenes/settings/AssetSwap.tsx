import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import {
  beginSwap,
  clearSwap,
  readSwap,
  locateSwap,
} from '../../services/pendingSwap';
import type { PendingSwap } from '../../services/pendingSwap';
import type {
  AssetRow,
  AssetSwapQuote,
  PairedAssets,
} from '@beignet/wallet-core';
import { validUntil } from '../../services/pairedBalances';
import { colors } from '../../theme';
import { Action, Link, Note } from './ui';
import {
  amountForSwap,
  bitcoin,
  label,
  sats,
  shortId,
  swapRate,
  value,
} from './assetModel';
import { AssetButton, Details, styles, useExpired } from './assetControls';

export function SwapForm({
  api,
  ready,
  selected,
  back,
  scope,
  pending,
  resume,
  refresh,
}: {
  api: PairedAssets;
  ready: AssetRow[];
  selected: string;
  back: () => void;
  scope: string;
  pending?: PendingSwap;
  resume: (id?: PendingSwap) => void;
  refresh: () => void;
}) {
  const choices = [bitcoin, ...ready.map(r => r.assetId)];
  const first = choices.includes(selected) ? selected : bitcoin;
  const [from, give] = useState(first);
  const [to, get] = useState(choices.find(id => id !== first)!);
  const [picker, pick] = useState<'from' | 'to'>();
  const [amount, enter] = useState('');
  const [review, setReview] = useState<{ q: AssetSwapQuote; until: number }>();
  const [busy, working] = useState(false);
  const [message, tell] = useState('');
  const [result, finish] = useState('');
  const [unknown, mark] = useState(false);
  const lock = useRef(false);
  const expired = useExpired(review?.until);
  const q = review?.q;
  const unit = (id: string) => ready.find(row => row.assetId === id)?.unit;
  const input = amountForSwap(amount, unit(from));
  const rate = q && swapRate(q, unit(from), unit(to));
  const current = choices.includes(from) && choices.includes(to) && from !== to;

  useEffect(() => {
    if (!pending || busy) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;

    const abort = new AbortController();
    async function poll(item: PendingSwap) {
      try {
        const state = await locateSwap(api, item, abort.signal);
        if (!live) return;
        if (state === 'done' || state === 'failed') {
          await clearSwap(scope, item.quoteId);
          if (!live) return;
          finish(state === 'done' ? 'Swapped' : 'Swap failed.');
          resume();
          refresh();
          return;
        }
        tell('');
        mark(state === 'missing');
        if (state === 'missing') return;
      } catch {
        if (!live) return;
        tell('Waiting for the wallet…');
      }
      if (live) timer = setTimeout(() => poll(item), 3500);
    }
    poll(pending);
    return () => {
      live = false;
      abort.abort();
      clearTimeout(timer);
    };
  }, [api, pending, busy, scope, resume, refresh]);

  function reset() {
    setReview(undefined);
    pick(undefined);
    tell('');
    enter('');
  }
  async function submit() {
    if (lock.current || !input || !current || pending) return;
    lock.current = true;
    working(true);
    tell('');
    try {
      const started = Date.now();
      if (!review || started >= review.until) {
        const next = await api.swapQuote({ from, to, gives: input });
        setReview({ q: next, until: validUntil(started, next) });
        return;
      }
      const { quoteId } = review.q;
      setReview(undefined);

      if (!(await beginSwap(scope, review.q))) {
        resume(await readSwap(scope));
        return;
      }
      resume(review.q);
      const state = await api.swap({ quoteId });
      if (state.status !== 'pending') {
        await clearSwap(scope, quoteId);
        finish(state.status === 'done' ? 'Swapped' : 'Swap failed.');
        resume();
      }
      refresh();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (review && !expired) {
        if (
          code &&
          [
            'QUOTE_EXPIRED',
            'QUOTE_CHANGED',
            'SPEND_DISABLED',
            'INVALID_PARAMS',
          ].includes(code)
        ) {
          await clearSwap(scope, review.q.quoteId).catch(() => {});
          resume();
        }
        tell('Check Activity before trying again.');
      } else tell('Could not get a price. Check the amount and try again.');
    } finally {
      lock.current = false;
      working(false);
    }
  }
  if (result)
    return (
      <>
        <Note>{result}</Note>
        <Action label="Done" onPress={back} />
      </>
    );
  if (pending)
    return (
      <>
        <Note>
          {unknown
            ? 'The wallet has no record of this swap. Check Activity before trying again.'
            : message || 'Checking swap…'}
        </Note>
        {unknown && (
          <Action
            label="I checked Activity"
            onPress={async () => {
              await clearSwap(scope, pending.quoteId);
              resume();
              back();
            }}
          />
        )}
        <Link label="Balances" onPress={back} disabled={busy} />
      </>
    );
  const side = (id: string, which?: 'from' | 'to') => {
    const u = unit(id);
    const text = id === bitcoin ? 'Bitcoin' : u ? label(u) : 'Unavailable';
    return (
      <AssetButton
        key={which ?? id}
        label={which ? (which === 'from' ? 'Give ' : 'Get ') + text : text}
        detail={u ? shortId(id) : 'sats'}
        style={styles.box}
        disabled={busy}
        onPress={() => {
          if (which) {
            pick(which);
            return;
          }
          if (picker === 'from') give(id);
          else get(id);
          reset();
        }}
      >
        <Text style={styles.bold}>{text}</Text>
        <Text style={styles.small}>
          {id === bitcoin ? 'sats' : shortId(id)}
        </Text>
      </AssetButton>
    );
  };
  if (picker)
    return (
      <>
        {choices
          .filter(id => id !== (picker === 'from' ? to : from))
          .map(id => side(id))}
        <Link label="Back" onPress={() => pick(undefined)} />
      </>
    );
  return (
    <>
      <View style={styles.line}>
        {side(from, 'from')}
        <AssetButton
          label="Reverse balances"
          disabled={busy}
          onPress={() => {
            give(to);
            get(from);
            reset();
          }}
        >
          <Text style={styles.reverse}>⇄</Text>
        </AssetButton>
        {side(to, 'to')}
      </View>
      <View style={[styles.line, styles.input]}>
        <TextInput
          value={amount}
          editable={!busy}
          maxLength={40}
          accessibilityLabel="You give"
          keyboardType={from === bitcoin ? 'number-pad' : 'decimal-pad'}
          placeholder="0"
          placeholderTextColor={colors.muted}
          style={styles.amount}
          onChangeText={s => {
            tell('');
            setReview(undefined);
            enter(s.replace(',', '.'));
          }}
        />
        <Text style={styles.small}>{label(unit(from))}</Text>
      </View>
      {q && current && !expired && (
        <Details
          rows={[
            ['You give', value(q.gives, unit(from))],
            ['You get', value(q.gets, unit(to))],
            ['Rate', rate ?? 'Unavailable'],
            ['Fee', sats(q.feeSats)],
          ]}
        />
      )}
      {message ? <Note tone="error">{message}</Note> : null}
      <Action
        label={expired ? 'Refresh price' : q ? 'Swap' : 'Review swap'}
        disabled={!input || !current}
        onPress={submit}
        busy={busy}
      />
      <Link label="Balances" onPress={back} disabled={busy} tone="steam" />
    </>
  );
}
