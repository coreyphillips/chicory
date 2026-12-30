import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { Activity, Conversion } from '@beignet/wallet-core';
import { forgetSpoken } from '../src/design/announce';
import { copy } from '../src/design/copy';
import { haptics } from '../src/design/haptics';
import { CopyChip } from '../src/glyphs/CopyChip';
import { Odometer } from '../src/glyphs/Odometer';
import { QrBloom } from '../src/glyphs/QrBloom';
import { FOCUS_SETTLE_MS, forgetSafety } from '../src/motion/speech';
import {
  ALL,
  activitySections,
  activityStatus,
  attentionOf,
} from '../src/scenes/activity/model';
import { amountVisual, ringVisual } from '../src/scenes/activity/visual';
import { feeShown, ringWords } from '../src/scenes/detail/model';
import { headerIn } from '../src/scenes/detail/motion';
import { ActivityScreen } from '../src/screens/wallet/Activity';
import { DetailScreen } from '../src/screens/wallet/Detail';
import {
  NOW,
  activityOf,
  assetUnitOf,
  conversionOf,
  hex,
  receiptOf,
  requestOf,
  snapshotOf,
} from '../test-support/fixtures';
import { mount } from '../test-support/guard';
import { allText, drawnIn, find, visibleText } from '../test-support/query';

/**
 * The history of a wallet that has held more than bitcoin: each payment in the
 * list and in its detail in the unit it was made in, a switch with both of its
 * sides, a receipt that was taken back, and a request that nobody can pay
 * here any more.
 */

const usdt = assetUnitOf();
/** An asset that nobody has given a ticker or a name. */
const plain = assetUnitOf({
  assetId: hex(701),
  name: null,
  ticker: null,
  decimals: 0,
});

/** What wallet-core knows a payment in units was worth, which nothing shows. */
const WORTH = 4_321;
const paid = activityOf('received', 'completed', {
  amountSats: WORTH,
  asset: { unit: usdt, units: '125050' },
});
const sent = activityOf('sent', 'completed', {
  seed: 1,
  amountSats: WORTH,
  feeSats: 0,
  feeKnown: false,
  asset: { unit: usdt, units: '900', feeUnits: '5' },
});
const taken = activityOf('received', 'failed', {
  seed: 2,
  amountSats: WORTH,
  feeKnown: false,
  asset: { unit: usdt, units: '700', lost: true },
});
const other = activityOf('received', 'completed', {
  seed: 3,
  amountSats: WORTH,
  asset: { unit: plain, units: '18446744073709551615' },
});
const sats = activityOf('received', 'completed', { seed: 4 });

const STATUS = {
  starting: 'pending',
  agreeing: 'pending',
  confirming: 'pending',
  cancelling: 'pending',
  stuck: 'pending',
  done: 'completed',
  returned: 'failed',
  closed: 'failed',
  uncertain: 'uncertain',
} as const;
/** A switch of 50,000 sats to 32.10 USDT, as wallet-core lists one. */
const switchOf = (
  phase: Conversion['phase'],
  over: Partial<Conversion> = {},
): Activity => {
  const conversion = conversionOf(phase, over);
  return activityOf('transfer', STATUS[phase], {
    id: `switch:${conversion.id}`,
    reference: `switch:${conversion.id}`,
    title: 'Switching to an asset',
    amountSats: 50_000,
    feeSats: 420,
    feeKnown: true,
    feeEstimated: phase !== 'done',
    txid: conversion.txid,
    conversion,
  });
};

const leave = async (tree: ReactTestRenderer) =>
  act(async () => tree.unmount());

beforeEach(() => {
  forgetSafety();
  forgetSpoken();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('the list', () => {
  const list = (activity: Activity[], hidden = false) =>
    mount(
      <GestureHandlerRootView>
        <ActivityScreen
          snapshot={snapshotOf({ activity })}
          onDetail={() => {}}
          filter={ALL}
          onFilter={() => {}}
          hidden={hidden}
        />
      </GestureHandlerRootView>,
    );

  test('has each payment in the unit it was made in, and tells of nothing under it', async () => {
    const tree = await list([paid, sent, switchOf('done'), sats]);
    const said = allText(tree);
    for (const row of [
      'Payment received, 1,250.50 USDT, Completed',
      'Payment sent, 9.00 USDT, Completed',
      'Switching to an asset, 50,000 sats for 32.10 USDT, Completed',
      'Payment received, 4,200 sats, Completed',
    ]) {
      expect(said).toContain(row);
    }
    expect(said).not.toMatch(/4,?321/);
    await leave(tree);
  });

  test('hidden, says neither how much nor of what', async () => {
    const tree = await list([paid, sent, switchOf('done')], true);
    expect(allText(tree)).not.toMatch(/USDT|1,250|32\.10|50,000|4,?321/);
    await leave(tree);
  });

  describe('is searched by what its rows show', () => {
    const rows = [paid, sent, switchOf('done'), other, sats];
    const found = (needle: string) =>
      activitySections(rows, ALL, needle.toLowerCase())
        .map(section => section.id)
        .filter(id => rows.some(row => row.id === id));

    test.each<[string, Activity[]]>([
      ['1,250.50', [paid]],
      ['1250.5', [paid]],
      ['1,250.50 USDT', [paid]],
      ['1250.50 usdt', [paid]],
      ['usdt', [paid, sent, rows[2]]],
      ['Test Dollar', [paid, sent, rows[2]]],
      [usdt.shortId, [paid, sent, rows[2]]],
      [usdt.assetId, [paid, sent, rows[2]]],
      ['18,446,744', [other]],
      ['18446744073709551615', [other]],
      [plain.assetId, [other]],
      // Both sides of a switch.
      ['32.10', [rows[2]]],
      ['50,000', [rows[2]]],
      ['50,000 sats', [rows[2]]],
      ['4,200 sats', [sats]],
      // Not what a payment in units was worth in bitcoin.
      [String(WORTH), []],
      ['4,321', []],
    ])('%s', (needle, rowsOf) => {
      expect(found(needle)).toEqual(rowsOf.map(row => row.id));
    });

    test('and never by an amount that nobody knows', () => {
      const unsaid = switchOf('uncertain', {
        gives: { unit: null, sats: null },
        gets: null,
      });
      const nameless = {
        ...paid,
        asset: { unit: 'unknown', units: null } as const,
      };
      for (const needle of ['nan', 'null', 'undefined', '4321', '-']) {
        expect(activitySections([unsaid, nameless], ALL, needle)).toEqual([]);
      }
    });
  });

  test('says a receipt was taken back on chain, and strikes it', async () => {
    expect(ringVisual(taken)).toEqual({
      tone: 'radish',
      pattern: 'full',
      glyph: 'rewind',
    });
    expect(activityStatus(taken)).toBe('Taken back on chain');
    expect(amountVisual(taken)).toMatchObject({ tone: 'dust', struck: true });
    // One that failed in any other way is still a failure.
    expect(ringVisual({ ...taken, asset: paid.asset }).glyph).toBe('cross');
    const tree = await list([taken]);
    expect(allText(tree)).toContain(
      'Payment received, 7.00 USDT, Taken back on chain',
    );
    await leave(tree);
  });

  test('pins a switch that waits for somebody, and no other', () => {
    const pinned = (['stuck', 'uncertain'] as const).map(phase =>
      switchOf(phase),
    );
    const held = switchOf('confirming', { held: true });
    for (const item of [...pinned, held]) {
      expect(attentionOf(item)).toBe('uncertain');
      expect(activityStatus(item)).toBe('Needs checking');
    }
    const goesOn = (
      [
        'starting',
        'agreeing',
        'confirming',
        'cancelling',
        'done',
        'returned',
        'closed',
      ] as const
    ).map(phase => switchOf(phase));
    // Over, whatever its channel waits for since.
    const over = switchOf('done', { held: true });
    for (const item of [...goesOn, over]) {
      expect(attentionOf(item)).toBeNull();
      expect(activityStatus(item)).not.toBe('Needs checking');
    }
    const [first, header] = activitySections([sats, held], ALL, '');
    expect(first).toMatchObject({ id: held.id, band: 'solo' });
    expect(header.kind).toBe('header');
  });

  test('draws a switch by how it stands', () => {
    const looks = (item: Activity) => {
      const { tone, pattern, glyph } = ringVisual(item);
      return [tone, pattern, glyph];
    };
    expect(looks(switchOf('confirming'))).toEqual(['bloom', 'orbit', 'swap']);
    expect(looks(switchOf('done'))).toEqual(['steam', 'full', 'swap']);
    expect(looks(switchOf('returned'))).toEqual(['radish', 'full', 'cross']);
    expect(looks(switchOf('uncertain'))).toEqual(['honey', 'held', 'pause']);
    // Nothing on it moves: it does not go on by itself.
    for (const stopped of [
      switchOf('stuck'),
      switchOf('confirming', { held: true }),
    ]) {
      expect(looks(stopped)).toEqual(['honey', 'full', 'alert']);
    }
    expect(looks(switchOf('done', { held: true }))).toEqual([
      'steam',
      'full',
      'swap',
    ]);
  });

  test('never takes a request in units for one of any amount', async () => {
    const request = requestOf({ amountSats: null });
    const open = activityOf('request', 'pending', { receiveRequest: request });
    expect(amountVisual(open).open).toBe(true);
    const units = { ...open, asset: { unit: usdt, units: '4200' } };
    expect(amountVisual(units).open).toBe(false);
    const tree = await list([units]);
    expect(allText(tree)).toContain(
      'Payment request, 42.00 USDT, Awaiting payment',
    );
    await leave(tree);
  });
});

describe("a payment's detail", () => {
  const detail = (
    item: Activity,
    props: Partial<React.ComponentProps<typeof DetailScreen>> = {},
  ) => mount(<DetailScreen item={item} symbol {...props} />);
  /** The element a screen reader hears as `label`, and what it draws. */
  const line = (tree: ReactTestRenderer, label: string) =>
    tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityLabel === label,
    )[0];
  const drawn = (tree: ReactTestRenderer, label: string) =>
    line(tree, label) ? drawnIn(line(tree, label)) : undefined;
  const chips = (tree: ReactTestRenderer) =>
    tree.root
      .findAllByType(CopyChip)
      .map(chip => [chip.props.label, chip.props.value]);

  test('is in the unit it was made in, with its fee, and tells of nothing under it', async () => {
    let tree = await detail(sent);
    expect(drawn(tree, 'Amount, 9.00 USDT')).toBe('−9.00USDT');
    expect(drawn(tree, 'Fee, 0.05 USDT')).toBe('0.05 USDT');
    expect(allText(tree)).not.toMatch(/4,?321|\bsats\b|₿/);
    await leave(tree);
    tree = await detail({ ...sent, asset: { unit: usdt, units: '900' } });
    expect(line(tree, copy.detail.feeUnavailable)).toBeDefined();
    await leave(tree);
    // What came in has a fee only where it is known to have cost something.
    for (const [feeUnits, shown] of [
      [undefined, false],
      ['0', false],
      ['3', true],
    ] as const) {
      const item = { ...paid, asset: { ...paid.asset!, feeUnits } };
      expect(feeShown(item)).toBe(shown);
    }
    tree = await detail(paid);
    expect(drawn(tree, 'Amount, 1,250.50 USDT')).toBe('+1,250.50USDT');
    expect(allText(tree)).not.toMatch(/4,?321|\bsats\b|₿|Fee/);
    await leave(tree);
  });

  test('of an amount that nobody knows went neither way', async () => {
    const tree = await detail({
      ...sent,
      asset: { unit: 'unknown', units: null },
    });
    const amount = tree.root.findByType(Odometer);
    expect(amount.props.sign).toBeNull();
    expect(line(tree, 'Amount, an unknown amount of an asset')).toBeDefined();
    expect(chips(tree).map(([label]) => label)).not.toContain('Asset ID');
    await leave(tree);
  });

  test('gives the whole ID of its asset to copy, but not while amounts are hidden', async () => {
    let tree = await detail(sent);
    expect(chips(tree)).toEqual([
      ['Payment hash', sent.paymentHash],
      ['Asset ID', usdt.assetId],
    ]);
    expect(find(tree, 'Copy payment hash')).toBeDefined();
    expect(find(tree, 'Copy asset ID')).toBeDefined();
    await leave(tree);
    tree = await detail(switchOf('done'));
    expect(chips(tree)).toContainEqual(['Asset ID', usdt.assetId]);
    await leave(tree);
    for (const item of [sent, switchOf('confirming')]) {
      tree = await detail(item, { hidden: true });
      expect(allText(tree)).not.toMatch(
        /USDT|9\.00|0\.05|32\.10|50,000|420|4,?321/,
      );
      expect(allText(tree)).not.toContain(usdt.assetId);
      await leave(tree);
    }
    tree = await detail(sats);
    expect(chips(tree)).toEqual([['Payment hash', sats.paymentHash]]);
    await leave(tree);
  });

  test('of a receipt that was taken back says that it is not in the balance', async () => {
    const sentence =
      'This payment was taken back on chain. It is not in your balance.';
    expect(ringWords(taken)).toEqual({
      label: sentence,
      value: 'Status, Taken back on chain',
      safety: false,
    });
    // The request it was paid to knows no more than that it was taken back.
    expect(
      ringWords({
        ...taken,
        receiveRequest: requestOf(),
        receiveStatus: receiptOf('failed'),
      }).label,
    ).toBe(sentence);
    const tree = await detail(taken);
    expect(line(tree, sentence)).toBeDefined();
    await leave(tree);
  });

  describe('of a switch', () => {
    test('says how it stands, in the words of wallet-core', () => {
      for (const phase of Object.keys(STATUS) as Conversion['phase'][]) {
        const item = switchOf(phase);
        expect(ringWords(item).label).toBe(item.conversion!.message);
      }
      expect(ringWords(switchOf('confirming')).safety).toBe(false);
      expect(ringWords(switchOf('done')).safety).toBe(false);
      for (const stopped of [
        switchOf('stuck'),
        switchOf('uncertain'),
        switchOf('confirming', { held: true }),
      ]) {
        expect(ringWords(stopped).safety).toBe(true);
      }
    });

    test('is said at once where it waits for somebody, and not felt again', async () => {
      jest.useFakeTimers();
      const announce = jest.mocked(
        AccessibilityInfo.announceForAccessibilityWithOptions,
      );
      const feels = [
        jest.spyOn(haptics, 'held').mockImplementation(() => {}),
        jest.spyOn(haptics, 'warning').mockImplementation(() => {}),
      ];
      for (const phase of ['stuck', 'uncertain'] as const) {
        announce.mockClear();
        forgetSpoken();
        const tree = await detail(switchOf('confirming'));
        await act(async () => jest.advanceTimersByTime(FOCUS_SETTLE_MS + 100));
        expect(announce).not.toHaveBeenCalled();
        const stopped = switchOf(phase);
        await act(async () =>
          tree.update(<DetailScreen item={stopped} symbol />),
        );
        await act(async () => jest.advanceTimersByTime(FOCUS_SETTLE_MS + 100));
        expect(announce.mock.calls).toEqual([
          [stopped.conversion!.message, { queue: false }],
        ]);
        await leave(tree);
      }
      // Home feels it, whatever is in front of it.
      for (const felt of feels) expect(felt).not.toHaveBeenCalled();
    });

    test.each<[Conversion['phase'], string, string]>([
      ['confirming', 'Gives 50,000 sats', '−₿50,000'],
      ['stuck', 'Gives 50,000 sats', '−₿50,000'],
      ['done', 'Gave 50,000 sats', '−₿50,000'],
      ['returned', 'Would have given 50,000 sats', '₿50,000'],
      ['closed', 'Would have given 50,000 sats', '₿50,000'],
    ])('%s has what it got over what it gave', async (phase, label, shown) => {
      const tree = await detail(switchOf(phase));
      expect(drawn(tree, 'Amount, 32.10 USDT')).toBe('32.10USDT');
      expect(drawn(tree, label)).toBe(shown);
      await leave(tree);
    });

    test('back to bitcoin gave units', async () => {
      const tree = await detail(
        switchOf('done', {
          gives: { unit: usdt, units: '3210' },
          gets: { unit: null, sats: 49_000 },
        }),
      );
      expect(drawn(tree, 'Amount, 49,000 sats')).toBe('₿49,000');
      expect(drawn(tree, 'Gave 32.10 USDT')).toBe('−32.10 USDT');
      await leave(tree);
    });

    test('says nothing of a side that nobody knows', async () => {
      for (const over of [
        { gives: null },
        { gives: { unit: null, sats: null } },
      ]) {
        const tree = await detail(switchOf('done', over));
        expect(allText(tree)).not.toMatch(/Gave|NaN|unknown/);
        await leave(tree);
      }
    });

    test('hidden, says that it gave without how much', async () => {
      const tree = await detail(switchOf('done'), { hidden: true });
      expect(drawn(tree, 'Gave, amount hidden')).toBe('••••••');
      await leave(tree);
    });

    test('counts its blocks while it waits for them', async () => {
      let tree = await detail(switchOf('confirming'));
      expect(drawn(tree, '1 of 3 blocks')).toBe('1/3');
      await leave(tree);
      tree = await detail(switchOf('confirming', { confirmations: undefined }));
      expect(drawn(tree, '0 of 3 blocks')).toBe('0/3');
      await leave(tree);
      for (const item of [
        switchOf('done', { confirmations: 3, needed: 3 }),
        switchOf('confirming', { needed: undefined }),
      ]) {
        tree = await detail(item);
        expect(allText(tree)).not.toContain('blocks');
        await leave(tree);
      }
    });

    test('has the fee it paid, and none if it was not made', async () => {
      const fees = async (item: Activity) => {
        const tree = await detail(item);
        const said = visibleText(tree).length
          ? tree.root
              .findAll(
                node =>
                  typeof node.type === 'string' &&
                  /fee/i.test(node.props.accessibilityLabel ?? ''),
              )
              .map(node => node.props.accessibilityLabel)
          : null;
        await leave(tree);
        return said;
      };
      expect(await fees(switchOf('done'))).toEqual(['Fee, 420 sats']);
      expect(await fees(switchOf('confirming'))).toEqual([
        'Estimated fee, 420 sats',
      ]);
      expect(await fees(switchOf('returned'))).toEqual([]);
      expect(await fees(switchOf('closed'))).toEqual([]);
    });
  });

  test('flies out of the line its row drew the amount on', () => {
    const flight = {
      from: { x: 24, y: 480, width: 327, height: 64 },
      card: { x: 0, y: 300, width: 375 },
    };
    const at = (item: Activity, hidden = false) => {
      const start = headerIn(flight, item, hidden).amount!({
        targetWidth: 200,
        targetHeight: 48,
      } as never);
      return (start.initialValues.transform as { translateY?: number }[])[1]
        .translateY;
    };
    const noted = at(activityOf('sent', 'completed', { description: 'Tea' }));
    const alone = at(activityOf('sent', 'completed'));
    expect(noted).not.toBe(alone);
    // What a switch gave stands where a note does.
    expect(at(switchOf('done'))).toBe(noted);
    expect(at(switchOf('done'), true)).toBe(alone);
    expect(at(switchOf('returned'))).toBe(alone);
  });
});

describe('an old request', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  const waiting = activityOf('request', 'pending', {
    receiveRequest: requestOf(),
  });
  // QrBloom is a memo: its function is drawn.
  const code = (QrBloom as unknown as { type: React.ComponentType }).type;
  const offered = async (props: { record?: boolean }) => {
    const tree = await mount(<DetailScreen item={waiting} {...props} />);
    const said = {
      codes: tree.root.findAllByType(code).length,
      share: allText(tree).includes(copy.detail.shareOriginal),
      copies: tree.root.findAllByType(CopyChip)[0].props.copyable,
      kept: tree.root.findAllByType(CopyChip)[0].props.value,
    };
    await leave(tree);
    return said;
  };

  test('can be shown, shared and copied while it can be paid', async () => {
    const { uri } = waiting.receiveRequest!;
    expect(await offered({})).toEqual({
      codes: 1,
      share: true,
      copies: true,
      kept: uri,
    });
    expect(await offered({ record: true })).toEqual({
      codes: 0,
      share: false,
      copies: false,
      kept: uri,
    });
  });
});
