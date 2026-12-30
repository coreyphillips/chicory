import { Platform } from 'react-native';

/**
 * What a screen reader hears after a control's label, for its
 * `accessibilityValue`: `text`, or nothing.
 *
 * React Native on Android renews what is heard of a control only for a value
 * that has a text. Words that went away with their value were heard on, for as
 * long as the control stayed. An empty text takes their place there, which
 * leaves the label and a comma. The same goes for a state: one that can be
 * busy is always given whole, with `busy: false` for a control that is done.
 */
export function spokenValue(text: string | false | null | undefined) {
  if (text) return { text };
  return Platform.OS === 'android' ? { text: '' } : undefined;
}
