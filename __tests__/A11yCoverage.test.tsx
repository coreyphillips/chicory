import React from 'react';
import {
  Platform,
  Pressable,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Reanimated from 'react-native-reanimated';
import { act } from 'react-test-renderer';
import { Button, Chip, IconButton } from '../src/components/ui';
import { AmountField } from '../src/components/AmountField';
import { spokenValue } from '../src/design/spoken';
import {
  a11yProblems,
  vanishingRoles,
  vanishingWords,
} from '../test-support/a11y';
import { mount } from '../test-support/guard';
import { appSources } from '../test-support/worklets';

/**
 * The accessibility check's harness: negative controls proving it catches a
 * control a screen reader cannot name and passes one it can. Each track holds
 * the states it redraws to it in its own file under __tests__/guards.
 */
const noop = () => {};

async function problems(element: React.ReactElement) {
  const tree = await mount(element);
  const found = a11yProblems(tree);
  await act(async () => tree.unmount());
  return found;
}

describe('negative controls', () => {
  test('a pressable with no label is reported', async () => {
    const found = await problems(
      <Pressable accessibilityRole="button" onPress={noop} />,
    );
    expect(found).toEqual([
      expect.objectContaining({
        handlers: ['onPress'],
        missing: 'accessibilityLabel',
      }),
    ]);
  });

  test('an empty or blank label counts as none', async () => {
    const found = await problems(
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel=""
          onPress={noop}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="  "
          onLongPress={noop}
        />
      </View>,
    );
    expect(found.map(item => item.missing)).toEqual([
      'accessibilityLabel',
      'accessibilityLabel',
    ]);
  });

  test('a labelled control with no role is reported', async () => {
    const found = await problems(
      <TouchableOpacity accessibilityLabel="Close" onPress={noop} />,
    );
    expect(found.map(item => item.missing)).toEqual(['accessibilityRole']);
  });

  test('a long press alone still needs a label and a role', async () => {
    const found = await problems(<Pressable onLongPress={noop} />);
    expect(found.map(item => item.missing)).toEqual([
      'accessibilityLabel',
      'accessibilityRole',
    ]);
  });

  test('a text field needs a label but not a role', async () => {
    const found = await problems(
      <View>
        <TextInput onChangeText={noop} />
        <TextInput accessibilityLabel="Note" onChangeText={noop} />
      </View>,
    );
    expect(found).toEqual([
      expect.objectContaining({
        handlers: ['onChangeText'],
        missing: 'accessibilityLabel',
      }),
    ]);
  });

  test('a switch takes its role from the platform but not its label', async () => {
    expect(
      await problems(
        <Switch accessibilityLabel="Haptics" value onValueChange={noop} />,
      ),
    ).toEqual([]);
    expect(
      (await problems(<Switch value onValueChange={noop} />)).map(
        item => item.missing,
      ),
    ).toEqual(['accessibilityLabel']);
  });

  test('a problem names the components above the control', async () => {
    function Toolbar() {
      return <Pressable accessibilityRole="button" onPress={noop} />;
    }
    const [found] = await problems(<Toolbar />);
    expect(found.path).toContain('Toolbar');
  });

  test('named controls pass, through any wrappers', async () => {
    const found = await problems(
      <View>
        <Button label="Review payment" onPress={noop} />
        <Chip label="10,000" selected={false} onPress={noop} />
        <IconButton accessibilityLabel="Close" name="close" onPress={noop} />
        <AmountField value="4200" onChangeText={noop} presets={[1000]} />
        <Text
          accessibilityRole="link"
          accessibilityLabel="Terms"
          onPress={noop}
        >
          Terms
        </Text>
      </View>,
    );
    expect(found).toEqual([]);
  });

  test('a control whose pane is inactive has no handler to check', async () => {
    const found = await problems(<Pressable accessibilityRole="button" />);
    expect(found).toEqual([]);
  });

  test('a pressable keeps its role while it takes no touch', async () => {
    const AnimatedPressable = Reanimated.createAnimatedComponent(Pressable);
    const found = await problems(
      <View>
        <Pressable accessibilityLabel="Sent." />
        <AnimatedPressable accessibilityLabel="Payment request" />
        <Pressable accessibilityRole="none" accessibilityLabel="Sent." />
        <Pressable accessible={false} />
      </View>,
    );
    expect(found).toEqual([
      expect.objectContaining({ handlers: [], missing: 'accessibilityRole' }),
      expect.objectContaining({ handlers: [], missing: 'accessibilityRole' }),
    ]);
  });
});

/**
 * React Native's iOS props keep the role an element had when its role prop
 * is taken away, so a role that comes and goes is written with 'none' for
 * its absence (REDESIGN.md 9, Controls).
 */
describe('roles that come and go', () => {
  test('no role in the app can be taken away while its element stays', () => {
    const { files, read, name } = appSources();
    const found = files.flatMap(file =>
      vanishingRoles(read(file) ?? '').map(hit => `${name(file)}:${hit}`),
    );
    expect(found).toEqual([]);
  });

  test('the scan catches undefined, null and false, and passes none', () => {
    const source = `const a = <View accessibilityRole={on ? 'image' : undefined} />;
const b = <View role={on ? null : 'button'} />;
const c = <View accessibilityRole={on && 'alert'} />;
const d = { accessibilityRole: (on ? 'button' : undefined) as Role };
const e = <View accessibilityRole={on ? 'image' : 'none'} />;
const f = <View accessibilityRole={role ?? 'none'} accessibilityHint={undefined} />;
const g = { role: undefined, accessibilityRole: 'text' };`;
    expect(vanishingRoles(source).map(hit => hit.split(':')[0])).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
  });
});

/**
 * React Native on Android keeps the words it had when a control's value or
 * state is taken away, so "The switch is waiting" was heard at Send long
 * after the switch was done.
 */
describe('words that come and go', () => {
  afterEach(() => jest.restoreAllMocks());

  test('no value or state in the app can be taken away while its element stays', () => {
    const { files, read, name } = appSources();
    const found = files.flatMap(file =>
      vanishingWords(read(file) ?? '').map(hit => `${name(file)}:${hit}`),
    );
    expect(found).toEqual([]);
  });

  test('the scan catches a whole value, a text alone and a state, and passes the helper', () => {
    const source = `const a = <View accessibilityValue={why ? { text: why } : undefined} />;
const b = <View accessibilityValue={why && { text: why }} />;
const c = <View accessibilityValue={{ now: 1, text: why ? why : undefined }} />;
const d = <View accessibilityValue={{ now: 1, ...(why ? { text: why } : {}) }} />;
const e = <View accessibilityState={busy ? { busy } : undefined} />;
const f = <View accessibilityValue={spokenValue(why)} accessibilityState={{ busy }} />;
const g = <View accessibilityValue={{ now: 1, ...spokenValue(why) }} />;
const h = <View accessibilityValue={{ text: why ?? 'Ready' }} />;`;
    expect(vanishingWords(source).map(hit => hit.split(':')[0])).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });

  test('words that go away leave an empty text on Android, and no value on iOS', () => {
    for (const [os, nothing] of [
      ['ios', undefined],
      ['android', { text: '' }],
    ] as const) {
      jest.replaceProperty(Platform, 'OS', os);
      expect(spokenValue('Your primary node is away.')).toEqual({
        text: 'Your primary node is away.',
      });
      for (const none of [undefined, null, false, ''] as const) {
        expect(spokenValue(none)).toEqual(nothing);
      }
    }
  });
});
