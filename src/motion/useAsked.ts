import { useCallback, useRef } from 'react';

/**
 * Whether a shared value has to be sent to a new target: a function that
 * answers true, once, for each target that is not the one it was last asked
 * for. `first` is where the value starts, so nothing plays as it is drawn.
 *
 * Reading the value itself is not the same question. It says where an
 * animation has got to, not where it is going, and one set a moment ago has
 * not moved yet. A balance that went old and was read again within a frame,
 * as it is when the app comes back, read as bright, was not brightened, and
 * then dimmed for good.
 */
export function useAsked<T>(first: T): (target: T) => boolean {
  const last = useRef(first);
  return useCallback((target: T) => {
    if (last.current === target) return false;
    last.current = target;
    return true;
  }, []);
}
