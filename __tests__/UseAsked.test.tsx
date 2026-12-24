import React from 'react';
import * as Reanimated from 'react-native-reanimated';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Odometer } from '../src/glyphs/Odometer';
import { Vessel } from '../src/glyphs/Vessel';

/**
 * Animations that turn back before they have moved. When the app comes back
 * the balance can go old and be read again within one frame: the value being
 * dimmed still reads as bright, and must be sent back to bright all the same,
 * or it dims a moment later and stays so on a wallet that is connected.
 */

afterEach(() => jest.restoreAllMocks());

/** How long the balance takes to dim and to brighten. */
const DIM_MS = 600;

/** Everything the dimming is sent to, in order, by a value that never moves. */
function targets() {
  const sent: unknown[] = [];
  jest.spyOn(Reanimated, 'useSharedValue').mockImplementation(
    ((first: unknown) =>
      // One value for the life of the component, as the real hook keeps it.
      React.useRef({
        value: first,
        get: () => first,
        set: () => {},
      }).current) as never,
  );
  jest.spyOn(Reanimated, 'withTiming').mockImplementation(((
    to: unknown,
    config?: { duration?: number },
  ) => {
    if (config?.duration === DIM_MS) sent.push(to);
    return to;
  }) as never);
  return sent;
}

test.each([
  [
    'the balance',
    (stale: boolean) => (
      <Odometer sats={1_000} unit="sats" variant="hero" stale={stale} />
    ),
  ],
  [
    'the vessel',
    (stale: boolean) => (
      <Vessel
        availableSats={1_000}
        pendingSats={0}
        totalSats={1_000}
        connected
        unit="sats"
        stale={stale}
      />
    ),
  ],
])('%s brightens again when read before its dimming began', (_, draw) => {
  const sent = targets();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(draw(false));
  });
  // Nothing plays as it is drawn.
  expect(sent).toEqual([]);
  act(() => tree.update(draw(true)));
  expect(sent).toEqual([1]);
  act(() => tree.update(draw(false)));
  expect(sent).toEqual([1, 0]);
  // A read that changes nothing asks for nothing.
  act(() => tree.update(draw(false)));
  expect(sent).toEqual([1, 0]);
  act(() => tree.unmount());
});
