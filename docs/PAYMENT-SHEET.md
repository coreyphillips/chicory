# The payment sheet

On Android, a `bitcoin:` or `lightning:` link tapped in a browser, or in any other app, opens Chicory as a sheet over that app. You review the payment there and hold to send it. The sheet then goes away by itself, and you are where you were.

The sheet is Send, for the one request the link carried:

- A request that names its amount goes straight to its review. One that does not asks for the amount first.
- **A link never pays by itself.** Every payment from the sheet waits for the hold, whatever Auto-pay is set to.
- The request cannot be swapped for another: there is no paste, no scan and no editing it.
- If the app lock is on, the sheet asks for it first, on the same terms as the app.
- The close control, Back, a touch above the sheet, or a pull down on its top edge sends it away. Once a payment has gone out it stays for the answer, for as long as Send itself would.
- The wallet control opens the whole app, on the same request unless it has been paid.

The sheet hands the link to the app when it cannot pay from it: with no wallet on the phone yet, with a wallet you have closed or one that will not open, with an Umbrel wallet, or with one that holds an asset or is switching to or from one. The app takes it from there, or says why it cannot. It never creates a wallet. If the app is already in view, in split screen, the link opens Send there.

## iPhone

iOS lets no app draw over another, and a tapped link always switches to the app that opens it. Links there open Chicory on Send, as before.

## One wallet, two activities

The sheet is a second activity, `PaymentSheetActivity`, see-through and in a task of its own, so what is behind it is the app the link was tapped in. Both activities draw from one React Native, and only one Lightning engine may run in it. `src/sheet/share.ts` keeps to that:

- **The app is open, out of sight.** The sheet uses its lock and its session. Nothing is started or stopped.
- **The app is closed.** The sheet opens the wallet itself, and closes it as it leaves.
- **The app is opened while the sheet has the wallet.** The app waits its turn, and the sheet lets go at once, or when a payment it has sent answers, 15 seconds at most. The payment is held either way and is never paid twice.

While the sheet is up, React Native reports the app as in front, which is not true of the screens behind the sheet. `BehindSheet` tells them so, and they take no touches, start no camera and pay no scanned code.

## Leaving mid-payment

Going Home while a payment is on its way hides the sheet instead of ending it. The [payment window](BACKGROUND-PAYMENTS.md) opens as it does for the app, and the sheet closes for good once the payment has answered and the window has ended.

## What is native, and why

`PaymentSheetView` draws the dimming and the panel and moves them, so a tap is answered at once. With the app closed, JavaScript takes a second or so to load, and by then the panel is up and can already be sent away.

| File                                    | What it does                                                 |
| --------------------------------------- | ------------------------------------------------------------ |
| `android/.../PaymentSheetActivity.kt`   | Takes the link, hosts the sheet, and decides when it is over |
| `android/.../PaymentSheetView.kt`       | The dimming, the panel, and the touches that send it away    |
| `android/.../WalletActivityDelegate.kt` | Lets two activities share React Native in split screen       |
| `android/.../LaunchRequest.kt`          | Keeps a link from opening again with an activity made again  |
| `src/sheet/PaymentSheet.tsx`            | What the panel shows                                         |
| `src/sheet/share.ts`                    | Whose wallet it is, and whose turn                           |
| `src/sheet/native.ts`                   | The calls and events between the two halves                  |

A terminal's tap does not open the sheet. It goes to the app through its own protected alias ([Tap to pay](TAP-TO-PAY.md)).

## Trying it

Serve a page with a payment link and tap it in the phone's browser. `adb shell am start -a android.intent.action.VIEW -d "lightning:<invoice>"` opens the sheet too, over whatever is on the screen.

Worth trying after a change here: Chicory closed, open behind, and stopped by Android (`adb shell am kill com.chicory`); the app lock on; Home, and opening the app, with a payment on its way; and split screen.
