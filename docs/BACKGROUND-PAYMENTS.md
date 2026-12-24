# Payments while the app is away

Lightning needs both ends awake. A payment to this wallet settles only while the wallet is connected to its primary node, and one it sends can need a few more messages after the app has been left.

The everyday case is on one phone: make a request, copy it, switch to the app that pays it. On Android the wallet now stays connected for that. On an iPhone it does not: keep Chicory in front until the payment lands, or make the request [offline](OFFLINE-RECEIVE.md).

## What stopped it

Two things, measured on an Android 17 emulator:

- React Native stops its timers as the activity pauses, so nothing in the wallet runs on time.
- From Android 15 the system cuts an app's network five seconds after it leaves the screen. `adb shell dumpsys netpolicy` lists the app's uid as `effective=APP_BACKGROUND`.

## The payment window

As the app goes off the screen, the wallet asks whether it has something to wait for (`waitingFor` in `src/services/paymentWindow.ts`):

- a payment out that has not settled: its call has not answered, or the history shows it pending or unknown with no transaction, for 10 minutes after it was sent;
- a request made, copied or shared in the last 15 minutes that can still be paid.

With nothing to wait for, no window opens and the app rests as it always has. A Bitcoin payment already on its way is not waited for, since it needs a block and not this phone. Neither is an offline request, which the primary holds.

Otherwise Android starts a foreground service of type `shortService` (`PaymentWindow.kt`), which keeps the network, and a headless task inside it, which keeps the timers. A quiet notification says what the wallet is waiting for and counts down, if Android lets Chicory show notifications; the window works the same without. While the window is open the wallet reads itself every 5 seconds, and a payment the engine reports is read at once.

The window ends when the first of these happens:

- the app is back in front;
- nothing is left to wait for, 5 seconds after the last payment settled;
- 165 seconds have passed. Android allows a short service about three minutes. The native half stops at 170 seconds in case JavaScript did not;
- the wallet is closed, or the app is swiped away.

Leaving with the back button opens a window too, when Chicory was opened from its icon. Opened by another app through a payment link, back closes the app, and no window opens; Home and the app switcher work either way.

It is never restarted by itself. Coming back to the app and leaving again opens a new one if there is still something to wait for.

## What it is not

- **Not a background node.** Past the window, or with the app closed, the wallet is offline and a payment to it waits or fails as before.
- **Not a retry.** The window sends nothing. It only lets what was already started finish.
- **Not a way past the lock.** A window opens only beside a wallet that is already open, and never starts one.

## Payment alerts

Settings > This phone > **Payment alerts** posts a notification when a payment arrives during a window. It is off by default, and turning it on asks for Android's notification permission. The amount is left out while the balance is hidden or the app has a lock, and a locked phone shows only the title. The window works the same with alerts off or notifications refused.

The choice is the Keychain preference `com.beignet.wallet.payment-alerts`.

## Checking it on a phone

1. Turn on Settings > Payment alerts, so the notification can be seen.
2. Make a request, copy it, and press Home. The notification appears.
3. After ten seconds, `adb shell dumpsys netpolicy | grep <uid>` should not show the uid blocked by `APP_BACKGROUND`.
4. Pay the request from another wallet. It settles, and the notification goes about 5 seconds later.
5. Settings > Help > Diagnostics lists `payment-window` with how long it was open.
