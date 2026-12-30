import { createContext, useContext, useEffect, useRef } from 'react';
import { Linking, Platform } from 'react-native';

/**
 * `bitcoin:` and `lightning:` links handed to the app by another app, a browser
 * or a scanned code elsewhere on the phone.
 *
 * An ordinary link only fills in Send. Android also uses Linking for a
 * payment terminal. MainActivity marks those requests after checking that
 * Android delivered them to the NFC dispatcher's protected activity alias.
 *
 * Links that arrive before a wallet is open are dropped rather than queued.
 * Holding one across an unlock would mean acting on an intent from a moment the
 * user may not remember, and the sender can simply tap it again. A paired wallet
 * keeps the newest (`usePaymentLinks`): it has no lock, and a link always finds
 * it still to be read again.
 */
const PAYMENT_SCHEME = /^(bitcoin|lightning):/i;
const ANDROID_NFC_PREFIX = 'chicory-nfc:';

// The URL the app was launched with is one intent. Reading it again after a
// network switch or a wallet change would reopen Send with a request the user
// already dealt with, so it is consumed once.
//
// Once for the process on an iPhone, which keeps the URL it was launched
// with for as long as it runs.
//
// Once for each time the app is mounted on Android, where the launch URL is
// the activity's, and an app can outlive its activity: Back at Home closes
// the activity on Android 7 to 11 and leaves the app running, and the tap or
// link that comes next makes a new activity, which the running app is not
// told of. React Native mounts the app once for each activity, stopping it
// as one is destroyed, so a mount is a new activity with a launch URL of
// its own. `MainActivity` sees to it that this is never a request already
// dealt with: an activity built again from saved state or from the recents
// list forgets its request (docs/TAP-TO-PAY.md).
let initialConsumed = false;

// One Android activity can display several wallet subtrees during its life.
export const PaymentLaunchContext = createContext<{ current: boolean } | null>(
  null,
);

export function normalizePaymentLink(url: string | null | undefined) {
  if (!url) return '';
  const value = url.trim();
  if (!PAYMENT_SCHEME.test(value)) return '';
  // A bare `lightning:` prefix is not part of the invoice the parser reads.
  return value.replace(/^lightning:/i, '');
}

/**
 * How long a request the scanner read from a tag is remembered, so the same
 * tap is not taken twice.
 */
export const TAP_ECHO_MS = 5000;

let tapped: { request: string; at: number } | null = null;

/**
 * The scanner has just read `request` from an NFC tag. While the scanner is
 * open the radio is the app's alone. As it closes, Android may find the tag
 * still there and offer it as a link (docs/TAP-TO-PAY.md), which would open a
 * second Send over the one the tap opened. The scanner's reader asks Android
 * not to. This is for a phone that offers it anyway.
 */
export function tookByTap(request: string) {
  tapped = { request: request.toLowerCase(), at: Date.now() };
}

/** Whether `request` is the one a tap brought a moment ago. */
function echoesTap(request: string): boolean {
  if (!tapped || Date.now() - tapped.at >= TAP_ECHO_MS) return false;
  return tapped.request === request.toLowerCase();
}

/** What a link asks to be paid, if anything, and whether a terminal sent it. */
function readLink(url: string | null | undefined) {
  const fromTerminal =
    Platform.OS === 'android' && !!url?.startsWith(ANDROID_NFC_PREFIX);
  const request = normalizePaymentLink(
    fromTerminal ? url!.slice(ANDROID_NFC_PREFIX.length) : url,
  );
  return { request: echoesTap(request) ? '' : request, fromTerminal };
}

/**
 * Hands the payment links that reach the app to `onRequest` while the wallet
 * is `ready` for them, the one the app was launched with among them.
 *
 * With `keep`, the newest that comes while it is not ready is handed over once
 * it is, for as long as this wallet is the one on the screen. It is then a link
 * like any other, also when a terminal sent it: a tap may pay without a hold,
 * and this one may be from a while ago.
 */
export function usePaymentLinks(
  ready: boolean,
  onRequest: (value: string, source?: 'tap') => void,
  keep = false,
) {
  const ownMount = useRef(false);
  const activity = useContext(PaymentLaunchContext) ?? ownMount;
  const kept = useRef('');
  useEffect(() => {
    if (ready || !keep) return;
    const subscription = Linking.addEventListener('url', ({ url }) => {
      kept.current = readLink(url).request || kept.current;
    });
    return () => subscription.remove();
  }, [ready, keep]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const handle = (url: string | null | undefined) => {
      if (!active) return;
      const { request, fromTerminal } = readLink(url);
      if (!request) return;
      if (fromTerminal) onRequest(request, 'tap');
      else onRequest(request);
    };
    const consumed =
      activity.current || (Platform.OS !== 'android' && initialConsumed);
    const waited = kept.current;
    kept.current = '';
    if (waited) onRequest(waited);
    // A new intent can arrive while Android is still returning the launch
    // URL. It takes precedence, even if both carry the same terminal tap.
    let receivedLive = !!waited;
    const subscription = Linking.addEventListener('url', ({ url }) => {
      receivedLive = true;
      handle(url);
    });
    if (!consumed) {
      activity.current = true;
      initialConsumed = true;
      Linking.getInitialURL()
        .then(url => {
          if (!receivedLive) handle(url);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      subscription.remove();
    };
  }, [ready, onRequest, activity]);
}
