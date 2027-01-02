import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type {
  AssetBalances,
  AssetRow,
  AssetSetupQuote,
  PairedAssets,
} from '@beignet/wallet-core';
import { useMotionPrefs } from '../../motion/useMotionPrefs';
import { validUntil } from '../../services/pairedBalances';
import { MASK, space } from '../../theme';
import { Action, Link, Note } from './ui';
import { AssetButton, Details, styles, useExpired } from './assetControls';
import {
  bitcoin,
  label,
  name,
  progressOf,
  sats,
  setupId,
  shortId,
  value,
} from './assetModel';
import { SwapForm } from './AssetSwap';
import { readSwap } from '../../services/pendingSwap';
import type { PendingSwap } from '../../services/pendingSwap';

export interface AssetOptions {
  api: PairedAssets;
  data: AssetBalances;
  sats: number;
  hidden: boolean;
  canSpend: boolean;
  scope: string;
  confirmSelection?: (unit: string) => Promise<void>;
  refresh: () => void;
}
export function Assets({ options }: { options: AssetOptions }) {
  const [open, show] = useState(false);
  return (
    <>
      <Link
        label="Assets"
        glyph="swap"
        onPress={() => {
          show(true);
          options.refresh();
        }}
      />
      {open && <AssetSheet {...options} close={() => show(false)} />}
    </>
  );
}
export function AssetSheet({
  api,
  data,
  sats: total,
  hidden,
  canSpend,
  scope,
  confirmSelection,
  refresh,
  close,
}: AssetOptions & { close: () => void }) {
  const { reduced } = useMotionPrefs();
  const insets = useContext(SafeAreaInsetsContext);
  const [swapping, swap] = useState(false);
  const [pending, resume] = useState<PendingSwap>();
  const [restoring, restore] = useState(!!scope);
  const [focus, choose] = useState('');
  const [busy, work] = useState(false);
  const [error, warn] = useState('');
  const [review, cost] = useState<{ q: AssetSetupQuote; until: number }>();
  const [opening, hold] = useState<{
    assetId: string;
    id: string;
    blocks: number;
    now: number;
  }>();
  const [activeId, track] = useState<string>();
  const lock = useRef(false);
  const expired = useExpired(review?.until);
  const rows = data.assets;
  const ready = rows.filter(row => row.stage === 'ready');
  const row = rows.find(r => r.assetId === focus);
  const q = review?.q;
  const progress = row?.progress;
  const own = opening?.assetId === focus ? opening : undefined;
  const blocks = own?.blocks || 6;
  useEffect(() => {
    if (!opening) return;
    const current = rows.find(item => item.assetId === opening.assetId);
    if (
      current &&
      (current.stage === 'ready' ||
        current.stage === 'wrong' ||
        (current.stage === 'none' && data.now > opening.now))
    )
      hold(undefined);
  }, [opening, rows, data.now]);
  const stage = progress && progressOf(progress, blocks);
  const swappingNow = canSpend && swapping;
  useEffect(() => {
    if (!scope) return;
    let live = true;
    readSwap(scope)
      .then(id => {
        if (!live) return;
        if (id) {
          resume(id);
          swap(true);
        }
        restore(false);
      })
      .catch(() => {
        if (live) warn('Unlock your phone to check for a pending swap.');
      });
    return () => {
      live = false;
    };
  }, [scope]);
  useEffect(() => {
    track(undefined);
    if (!stage?.cancel || !focus || !canSpend) return;
    const cancel = new AbortController();
    setupId(api, focus, cancel.signal)
      .then(id => {
        if (!cancel.signal.aborted) track(id);
      })
      .catch(() => {});
    return () => cancel.abort();
  }, [api, canSpend, focus, stage?.cancel, progress?.confirmations]);
  function select(id: string) {
    choose(id);
    warn('');
    cost(undefined);
    if (id !== focus) track(undefined);
  }
  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    work(true);
    warn('');
    try {
      await task();
    } catch (e) {
      const code = (e as { code?: string }).code;
      warn(
        code === 'RESULT_UNCERTAIN'
          ? 'Check balances and Activity before trying again.'
          : code === 'PRIMARY_SHORT'
          ? 'Your primary needs more of this asset.'
          : code === 'QUOTE_EXPIRED'
          ? 'The price expired. Check again.'
          : code === 'ASSET_UPGRADE_ON_UMBREL'
          ? 'Open Assets on Umbrel to review wallet recovery.'
          : 'Could not update this balance. Check your connection and try again.',
      );
      refresh();
    } finally {
      lock.current = false;
      work(false);
    }
  }
  function show(item?: AssetRow) {
    const id = item?.assetId ?? bitcoin;
    if (item && item.stage !== 'ready') {
      select(id);
      if (
        item.stage === 'none' &&
        item.offered &&
        canSpend &&
        !data.recoveryChange &&
        !openingFor(item)
      ) {
        return run(async () => {
          const at = Date.now();
          const quote = await api.holdQuote({ assetId: id });
          cost({ q: quote, until: validUntil(at, quote) });
        });
      }
      return;
    }
    return selectBalance(id);
  }
  function selectBalance(id: string) {
    if (id === data.selected) return close();
    return run(async () => {
      await api.select({ unit: id });
      if (confirmSelection) await confirmSelection(id);
      else refresh();
      close();
    });
  }
  function setup() {
    if (
      !review ||
      !canSpend ||
      review.q.assetId !== focus ||
      Date.now() >= review.until
    )
      return;
    const { quoteId, assetId, blocks: count } = review.q;
    return run(async () => {
      cost(undefined);
      const result = await api.hold({ quoteId });
      if (result.phase === 'failed' || result.phase === 'cancelled')
        warn('Setup stopped.');
      else hold({ id: result.id, assetId, blocks: count, now: result.now });
      refresh();
    });
  }
  const openingFor = (item: AssetRow) =>
    item.stage === 'setting-up' ||
    (item.stage === 'none' && opening?.assetId === item.assetId);
  function choice(item?: AssetRow) {
    const id = item?.assetId ?? bitcoin;
    const title = item ? name(item.unit) : 'Bitcoin';
    const selected = data.selected === id;
    const text = !item
      ? hidden
        ? MASK
        : sats(total)
      : item.stage === 'ready' ||
        (item.balance.units && item.balance.units !== '0' && !openingFor(item))
      ? hidden
        ? MASK
        : value(item.balance.units, item.unit)
      : openingFor(item)
      ? 'Setting up'
      : item.stage === 'closing'
      ? 'Closing'
      : item.stage === 'none' && item.offered
      ? 'Set up'
      : 'Unavailable';
    return (
      <AssetButton
        key={id}
        style={styles.item}
        selected={selected}
        label={title}
        detail={(item ? shortId(id) + ', ' : '') + text}
        disabled={busy}
        onPress={() => show(item)}
      >
        <View style={[styles.coin, !item && styles.gold]}>
          <Text style={[styles.initial, !item && styles.btc]}>
            {!item
              ? '₿'
              : label(item.unit) === 'USD'
              ? '$'
              : label(item.unit)[0]}
          </Text>
        </View>
        <View style={styles.identity}>
          <Text style={styles.bold}>{title}</Text>
          {!!item && <Text style={styles.small}>{shortId(id)}</Text>}
        </View>
        <Text style={styles.right}>{text}</Text>
        {selected && <Text style={styles.initial}>✓</Text>}
      </AssetButton>
    );
  }
  function detail(item: AssetRow) {
    if (
      item.stage === 'ready' ||
      (item.balance.units && item.balance.units !== '0' && !item.progress)
    )
      return (
        <Action
          label="Use balance"
          onPress={() => selectBalance(item.assetId)}
          disabled={busy}
        />
      );
    if (stage && progress) {
      const id = activeId;
      return (
        <>
          <View
            style={styles.line}
            accessibilityRole="progressbar"
            accessibilityLabel="Blocks confirmed"
            accessibilityValue={{ min: 0, max: blocks, now: stage.done }}
          >
            {Array.from({ length: Math.min(blocks, 24) }, (_, i) => (
              <View
                key={i}
                style={[styles.track, i < stage.done && styles.filled]}
              />
            ))}
          </View>
          <View style={styles.line} accessibilityLiveRegion="polite">
            <Text style={styles.small}>
              {stage.done === blocks
                ? 'Finishing…'
                : stage.cancel
                ? 'Opening'
                : 'Setting up'}
            </Text>
            <Text style={styles.bold}>
              {stage.done} of {blocks} blocks
            </Text>
          </View>
          <Action label="Done" onPress={close} />
          {canSpend && stage.cancel && id && (
            <Link
              label="Cancel setup"
              tone="steam"
              disabled={busy}
              onPress={() =>
                run(async () => {
                  await api.holdCancel({ id });
                  hold(undefined);
                  select('');
                  refresh();
                })
              }
            />
          )}
        </>
      );
    }
    if (item.stage === 'wrong')
      return <Note tone="error">Setup failed. Check Activity on Umbrel.</Note>;
    if (openingFor(item)) return <Note>Setting up…</Note>;
    if (!canSpend)
      return <Note>Spending permission is required for setup.</Note>;
    if (data.recoveryChange)
      return (
        <Note>
          {data.recoveryChange === 'peer-storage'
            ? 'Open Assets on Umbrel to review wallet recovery.'
            : 'This wallet uses quorum recovery. Setup is unavailable.'}
        </Note>
      );
    if (item.stage !== 'none' || !item.offered)
      return <Note>Waiting for your primary.</Note>;
    if (!q || q.assetId !== item.assetId || expired)
      return (
        <Action
          label={expired ? 'Refresh cost' : 'Check cost'}
          onPress={() => show(item)}
          busy={busy}
        />
      );
    return (
      <>
        <Details
          rows={[
            ['Moves from bitcoin', sats(q.movesSats)],
            ['Stays in bitcoin', sats(q.keepsSats)],
            ['Buys ' + name(item.unit), sats(q.buysSats)],
            ['Fees', sats(q.feeSats)],
          ]}
        />
        <Action
          label={'Set up ' + name(item.unit)}
          onPress={setup}
          busy={busy}
        />
      </>
    );
  }
  const dismiss = () => {
    if (!busy) close();
  };
  return (
    <Modal
      transparent
      visible
      onRequestClose={dismiss}
      animationType={reduced ? 'none' : 'slide'}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        style={styles.veil}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          accessible={false}
          onPress={dismiss}
          style={styles.backdrop}
        />
        <View style={styles.sheet} accessibilityViewIsModal>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.body,
              { paddingBottom: space.lg + (insets?.bottom ?? 0) },
            ]}
          >
            <View style={styles.handle} />
            <View style={styles.line}>
              <Text accessibilityRole="header" style={styles.title}>
                {swappingNow ? 'Swap' : 'Assets'}
              </Text>
              <AssetButton label="Close" onPress={dismiss}>
                <Text style={styles.title}>×</Text>
              </AssetButton>
            </View>
            {swappingNow ? (
              <SwapForm
                api={api}
                ready={ready}
                selected={data.selected}
                back={() => swap(false)}
                scope={scope}
                pending={pending}
                resume={resume}
                refresh={refresh}
              />
            ) : (
              <>
                <View>
                  {choice()}
                  {!hidden && !!data.keptForClaimsSats && (
                    <Text style={styles.small}>
                      {sats(data.keptForClaimsSats)} kept for asset claims
                    </Text>
                  )}
                  {rows.map(choice)}
                </View>
                {!!error && <Note tone="error">{error}</Note>}
                {!rows.length && (
                  <Note>Waiting for your primary to offer assets.</Note>
                )}
                {row ? (
                  <>
                    {detail(row)}
                    {!stage && (
                      <Link
                        label="Back"
                        tone="steam"
                        onPress={() => select('')}
                        disabled={busy}
                      />
                    )}
                  </>
                ) : canSpend && (ready.length > 0 || !!pending) ? (
                  <Action
                    label={pending ? 'Check swap' : 'Swap'}
                    disabled={restoring || busy}
                    onPress={() => swap(true)}
                  />
                ) : null}
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
