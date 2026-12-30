import { useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { BehindSheet } from '../../sheet/share';

/**
 * Whether the app is in front, so a loop nobody can see stops drawing. Under
 * Jest the state is unknown, which counts as in front. The app's screens are
 * not in front while a payment sheet is: that is over another app, and they
 * are behind it.
 */
export function useAppActive(): boolean {
  const behind = useContext(BehindSheet);
  const [active, setActive] = useState(
    () =>
      AppState.currentState !== 'background' &&
      AppState.currentState !== 'inactive',
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setActive(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  return active && !behind;
}
