import React from 'react';
import { StyleSheet, View } from 'react-native';
import { assetMessage } from '@beignet/wallet-core';
import type { AssetUnit, WalletSnapshot } from '@beignet/wallet-core';
import { isKnown } from '../../amount';
import type { Amount } from '../../amount';
import { copy } from '../../design/copy';
import { closedBy, holdingOf, isStopped } from '../../holding';
import { usePrimary } from '../../stage/panes/Primary';
import { MASK, amountText, space } from '../../theme';
import type { Unit } from '../../theme';
import { sideOf } from '../activity/visual';
import { CopyLine, Line, Note } from './ui';
import type { NoteTone } from './ui';

const words = copy.settings.holds;

/** A wallet, and how its balance is drawn: hidden, and in which face. */
export interface UnitPanelProps {
  snapshot: WalletSnapshot;
  hidden: boolean;
  unit: Unit;
  symbol: boolean;
}

/**
 * Why something cannot be sent or received now. Drawn as Settings arrives, for
 * whoever was led here by a payment that cannot be made, it is where a screen
 * reader lands, and also where it is what the person's own hold brought
 * (`landed`).
 */
function Reason({
  tone,
  landed,
  children,
}: {
  tone: NoteTone;
  landed: boolean;
  children: string;
}) {
  const line = usePrimary();
  return (
    <Note line={landed ? undefined : line} focus={landed} tone={tone}>
      {children}
    </Note>
  );
}

/** What an asset is called, and which one it is. Only its ID says that. */
function Asset({ unit }: { unit: AssetUnit }) {
  const { assetId, name, ticker } = unit;
  return (
    <>
      {name ? <Line label={words.name} value={name} /> : null}
      {ticker ? <Line label={words.ticker} value={ticker} /> : null}
      <CopyLine
        label={words.id}
        value={assetId}
        shown={assetId.match(/.{1,4}/g)?.join(' ')}
        copyLabel={words.copyId}
        copiedLabel={words.copied}
      />
      {name || ticker ? <Note>{words.nameProvesNothing}</Note> : null}
    </>
  );
}

/**
 * What "This wallet holds" opens in Settings: why nothing can be sent, or
 * received, while that is so, how a switch between units stands, which asset
 * the wallet holds, how many payments its bitcoin still carries, and the units
 * of any that lie on chain, outside the channel. Its amounts are hidden with
 * the balance; which asset it is stays, since that is what the row is there to
 * say.
 */
export function UnitPanel({
  snapshot,
  hidden,
  unit: face,
  symbol,
  landed = false,
}: UnitPanelProps & { landed?: boolean }) {
  const { unit, conversion, assetsOnChain, assetError } = snapshot;
  // Every payment sent takes bitcoin along for good. Once there is none for
  // another, that is said beside whatever else stops the wallet.
  const more = conversion
    ? null
    : snapshot.assetBalance?.sendablePayments ?? null;
  // One reason is one sentence, whatever it stops.
  const reasons = [
    closedBy(snapshot, 'send'),
    closedBy(snapshot, 'receive'),
    more === 0 ? assetMessage('CHANNEL_BITCOIN_SHORT') : null,
  ];
  const closed = [...new Set(reasons)].filter(Boolean).join(' ');
  const held = unit && unit !== 'unknown' ? unit : null;
  const line = (label: string, amount: Amount) => (
    <Line
      label={label}
      value={hidden ? MASK : amountText(amount, face, symbol)}
      said={hidden ? copy.amount.hidden : copy.amount.spoken(amount)}
    />
  );
  return (
    <View style={styles.stack}>
      {closed ? (
        <Reason
          tone={
            !conversion ? 'info' : isStopped(conversion) ? 'warning' : 'pending'
          }
          landed={landed}
        >
          {closed}
        </Reason>
      ) : null}
      {conversion ? (
        <>
          {conversion.gives
            ? line(words.gives, sideOf(conversion.gives))
            : null}
          {conversion.gets ? line(words.gets, sideOf(conversion.gets)) : null}
          {conversion.phase === 'confirming' && conversion.needed ? (
            <Line
              label={words.blocks}
              value={words.blocksOf(
                conversion.confirmations ?? 0,
                conversion.needed,
              )}
            />
          ) : null}
        </>
      ) : null}
      {unit &&
      assetError &&
      !closed.includes(assetError.message) &&
      !isKnown(holdingOf(snapshot).total) ? (
        <Note>{assetError.message}</Note>
      ) : null}
      {held ? <Asset unit={held} /> : null}
      {more ? <Note>{words.along(hidden ? null : more)}</Note> : null}
      {assetsOnChain?.map(({ unit: asset, units }) => (
        <React.Fragment key={asset.assetId}>
          {line(words.onChain, { unit: asset, units })}
          {asset.assetId === held?.assetId ? null : <Asset unit={asset} />}
        </React.Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ stack: { gap: space.md } });
