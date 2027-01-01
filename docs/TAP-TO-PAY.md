# Tap to pay

A terminal tap opens Send for review and a hold by default. To pay eligible taps automatically, turn on **Settings > This phone > Auto-pay**, choose your limit and enable **Include tap-to-pay**. A fixed-amount Lightning invoice can then pay if its amount plus the maximum routing fee is at or below your limit. The limit applies per payment, regardless of how many hops the route takes.

The case it is built for is a payment terminal that presents its Lightning request to a tap: Square Register (2nd generation), and open tills such as Numo.

An Android phone also does the terminal's part. While Receive shows a request, the phone presents that request as a tag, so another phone held to it reads the request and applies the payer's Auto-pay settings. See [Receive presents its request](#receive-presents-its-request).

## What a terminal presents

Square documents the feature and not the protocol. Its help article says a buyer holds a phone with a Lightning wallet near the NFC reader on the customer display of a Square Register (2nd generation), and that Square Terminal, Square Stand and mobile devices do not take bitcoin by tap.

The exchange below was reported on 2026-11-12 from a reading of Square's terminal source. Nobody has yet observed it at a Register with Chicory, so every line is what to expect, not what has been confirmed.

- The terminal acts as an NFC Forum Type 4 tag over ISO-DEP. The NDEF application is `D2760000850101`, the capability container is file `E103`, and the NDEF file is `E104`, read-only.
- The file holds one NDEF URI record: well-known type `U`, identifier code `0x00` (no abbreviation), then the request as text.
- The request is `lightning:<BOLT11>` with the invoice in capitals. It is the same string the terminal's QR carries.
- A real invoice makes the record longer than 255 bytes, so it is written in the long record format: header `C1` and a four byte length. A 465 byte message begins `C1 01 00 00 01 CA 55 00 6C 69 67 68 74 6E 69 6E 67 3A`.
- The capability container allows 255 bytes a read, so a reader has to loop over the file.
- The terminal counts a tap only once the wallet has read to the end of the file.

Square is reported to be moving from `lightning:<BOLT11>` to the BIP 321 form `bitcoin:?lightning=<BOLT11>`, which Numo presents already. Chicory takes both, with any part of either in capitals:

| On the tag                                       | Read as                                     |
| ------------------------------------------------ | ------------------------------------------- |
| `lightning:LNBC...`                              | the invoice                                 |
| `bitcoin:?lightning=LNBC...`                     | the invoice                                 |
| `BITCOIN:?LIGHTNING=LNBC...`                     | the invoice                                 |
| `bitcoin:<address>?amount=<btc>&lightning=<...>` | a unified request, as a scanned one is read |

An invoice in capitals carries the same warning by tap as by its QR, so a payment that needs manual confirmation has a 1000ms hold.

Not paid: LNURL, a Lightning address and a BOLT12 offer. A tag that carries one is treated as a QR code or a link that carries one is. An LNURL or a Lightning address is refused by the open scanner on its mark, and from any other screen opens Send with it marked as one that cannot be paid. An offer is a request the wallet reads, so from either lane it opens Send, and the review says this version cannot pay it and asks for an invoice.

## How the phone reads it

The app never speaks to the tag itself. Android's NFC service and iOS's Core NFC each run the Type 4 procedure: they select the application, loop the 255 byte reads, parse the long record and read the file to its end before the app hears of a tag. The app is given records, and decides only whether one of them is a request it can pay.

### Android: a tag the system hands over

With the phone unlocked, Android reads a tag held to it and offers the tag's first record to the apps that filter for it. Chicory accepts the `lightning` and `bitcoin` schemes through an activity alias protected by Android's `DISPATCH_NFC_MESSAGE` permission. A tap delivered to that alias opens Send on a cold start or while the app is running. The app preserves its NFC source so Send can apply the tap-to-pay setting. A regular payment link still needs manual confirmation. Requests that arrive during a payment are dropped, and requests already submitted use the same duplicate-payment checks as a camera scan (rule 6).

- Android lower-cases the scheme before it matches, so `LIGHTNING:` on a tag is taken too.
- If another wallet claims the same scheme, Android shows its chooser.
- Android offers only a tag's first record, so that is the one reviewed here.
- A phone that drifts out of a terminal's field and back reads its tag again, and Android hands over each read. A link for the request the Send in front is composing or reviewing changes nothing, so a review, and a hold under way, stay as they are. Once a payment has an outcome, or the request has been refused, the same tap is a new ask and opens a fresh Send.
- Android keeps the intent an activity was first made with, and hands it over each time it makes that activity again. After it took a background process back, or from Recents, it says so, by saved state or a mark. After an update of the app Android 17 puts an open Chicory back where it was, at once if it was in front and when it is next opened if not, and says nothing. A tap comes back as a tap then, and would count as a new one for Auto-pay too. In `onCreate`, Chicory drops a request its activity was already made with. To know the last kind, the phone keeps which request that was: after which start of the phone, in which task, and a hash of it (`LaunchRequest.kt`). Each request opens Send once, and the same tap made again opens it again. In `onNewIntent`, it keeps the newly delivered intent so React Native can read the current request even if JavaScript is still starting.
- An app can outlive its activity. On Android 7 to 11, Back at Home closes the activity and leaves the app running, where from Android 12 it leaves the activity in place. The tap or link that comes next makes a new activity, and a running app is told only of an intent handed to an activity it already has. So on Android the launch request is read once for each time the app is mounted, not once for the process (`src/services/links.ts`): React Native mounts the app once for each activity, and the two rules above see to it that an activity's request is never one already dealt with. Before this such a tap was dropped, and a second was taken.
- A tap or a link that finds a paired wallet still to be read waits until it is, the newest alone, and goes with the wallet if another is opened. Such a tap opens Send as a link does: it may be a while old, so it is never paid without a hold.
- From Android 16 the system tells the owner the first time a tag opens an app, and lets them switch that off for the app (Settings > Apps > Special app access > Launch via NFC).

To test the NFC path, use a payment tag or the [test till](#trying-it-without-a-terminal). The system NFC service holds the permission to deliver a terminal tap.

### After the tap: a wallet that is still coming up

A tap often finds the app closed. What the payer then meets, in order:

1. If the app lock is on, the lock. Nothing is started and no request is read until it opens.
2. Send, with the request filled in, as soon as the wallet's saved page is up. That is before the engine has started: in one cold start of the release build on an emulator the page was drawn 2.1 seconds after launch, the engine was up at 7.2 seconds and its first live read landed at 7.3. On a first run with nothing saved, Send comes once the engine has made its first read.
3. Send requests a review automatically for an eligible tap when both switches are on. Otherwise, the payer requests the review. Asked for while the wallet is still opening, it waits, busy, for the first live read and is made as that lands (REDESIGN.md 6, cached launch). If that read is 15 seconds overdue the balance is called old and Send asks for a refresh.
4. The engine reconnects to its primary by itself, a moment after it is up. A review the engine refuses because the primary is not yet back waits as well, busy, and is asked for again every 2 seconds until the primary is back or 20 seconds have gone by (REDESIGN.md 6, Engine errors). Only then does the payer see that the primary needs to reconnect. A primary that has been away longer than that with the wallet up is not waited for.
5. Once the live review is ready, Send checks the Auto-pay settings and limit. Payments over the limit and reviews that had to retry after a primary disconnect wait for a hold.

### Android: a tag held to the open scanner

With the payment scanner open, the app takes the tag itself (`NfcAdapter` reader mode). This is the lane for a phone with a second wallet installed, since no chooser comes up, for a tag whose request is not its first record, and for a camera that is switched off.

- The scanner listens for as long as it is open and in front, whether or not the camera can be used. It says so with the `contactless` mark above its controls: cream while it listens, steam with NFC switched off, when the mark opens the NFC settings, and absent on a phone with no NFC.
- Android has read the tag's message to its end before the app hears of the tag. The app takes that message and never asks Android to skip the read (`FLAG_READER_SKIP_NDEF_CHECK` is never set).
- Every record is looked at, not only the first. One request is taken. The same request in two spellings is one request, and so is an invoice written alone and again in a link that carries it beside an address. Two that differ in whom or how much they pay are refused, since nothing says which was meant: two addresses beside one invoice are two requests. They are told apart by what the wallet reads in each, never by their text (`src/scenes/send/sameRequest.ts`).
- A tag with a message and nothing to pay in it is refused on the mark, the same tag at most once in 1.5 seconds. A tag with no message at all, such as a bank card kept in the phone's case, is passed over in silence.
- A request read this way reaches Send with its NFC source. **Include tap-to-pay** controls whether it can use Auto-pay.
- While the scanner listens the radio is the app's alone: Android offers a tag to no other app, and the phone's own card payments are off. The radio is given back as the scanner closes or the app leaves the front.
- As the scanner closes on a request, the phone may still be on the terminal. The reader asks Android to pass over that tag until it has been away for 1.5 seconds, and the link lane drops a link equal to a request taken by tap in the last 5 seconds, so one tap opens one Send.
- NFC switched off from the quick settings shade while the scanner is open is noticed the next time the app comes to the front, not at once.

| What                                                    | Where                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------- |
| What a tag's records say                                | `src/services/ndef.ts`                                     |
| The seam over the native reader, and its stand-in       | `src/services/tapReader.ts`, `test-support/tap.ts`         |
| The Android reader                                      | `android/app/src/main/java/com/chicory/NfcReaderModule.kt` |
| Listening, the mark, and the one-request rule           | `src/components/Scanner.tsx`                               |
| The guard against the same tap arriving again as a link | `src/services/links.ts`                                    |
| The guard against a request Android hands over again    | `android/app/src/main/java/com/chicory/LaunchRequest.kt`   |

### iPhone: a tag read from the scanner's control

iOS opens an app for a tag only through a universal link, never for `lightning:` or `bitcoin:`, so on an iPhone a tap starts inside the app. The payment scanner has a `contactless` control beside the paste.

- Pressing it raises Core NFC's sheet (`NFCNDEFReaderSession`) for one tag, with one line of the scan's own on it. Core NFC reads the tag's message to its end and hands over its records, and the first tag ends the session.
- The sheet is the system's, raised at the app's asking, so it is raised inside `duringSystemPrompt` and the scan stays in view behind it. The camera rests while the sheet is up. What the sheet read is held until the app is in front again.
- The sheet comes down after 20 seconds without a tag. iOS would hold it for 60, and the app lock counts 30 seconds behind a prompt as time away.
- A sheet closed by hand, or left to run out, is no refusal. A tag that cannot be paid is refused on the control, by the rules the Android scanner keeps: every record is looked at, one request is taken, two different ones are refused.
- The control is absent where tags cannot be read: the simulator and an iPad. A build signed without the entitlement shows it until its first press, when iOS refuses the read and the control goes.

Signing: the app carries `com.apple.developer.nfc.readersession.formats` holding `TAG` (`ios/chicory/chicory.entitlements`), and `NFCReaderUsageDescription` in its `Info.plist`. NFC Tag Reading has to be turned on once for the `com.chicory` App ID, in the developer portal or through Xcode's Signing & Capabilities. A free personal team cannot be given it, so such a build leaves the entitlement out with `CODE_SIGN_ENTITLEMENTS=` on the `xcodebuild` line, and has every other part of the app.

| What                                          | Where                                                        |
| --------------------------------------------- | ------------------------------------------------------------ |
| The iPhone reader                             | `ios/chicory/NfcReaderModule.swift`, `NfcReaderModule.m`     |
| Its entitlement and the words iOS asks for    | `ios/chicory/chicory.entitlements`, `ios/chicory/Info.plist` |
| The control, the sheet's line and the landing | `src/components/Scanner.tsx`, `src/design/copy/scan.ts`      |

## Receive presents its request

While Receive shows a request that can be shared, and the app is in front, an Android phone answers a reader as an NFC tag holding that request. There is no button: presenting follows the code. The payer needs nothing beyond the reading described above.

| Receiving phone | Payer on Android | Payer on iPhone                              |
| --------------- | ---------------- | -------------------------------------------- |
| Android         | Yes              | Yes, from the control in the payment scanner |
| iPhone          | No               | No                                           |

The limit is Apple's. An Android app may act as a tag (host card emulation) with public APIs. An iPhone app may read a tag and may not act as one without Apple's card emulation entitlement, which is granted in the EEA or under a paid agreement. So an iPhone pays by tap and cannot be tapped, and with an iPhone receiving the code stays the way.

### What is presented

- The same string as the code, in one URI record of the well-known type `U`, written whole after `0x00`. A request is one request however it is taken, and rule 6 holds it under the invoice it carries.
- The request is normally a unified `bitcoin:<address>?amount=...&lightning=<invoice>` link. In the Lightning only fallback the request is a bare invoice, and it goes out as `lightning:<invoice>` so that it carries a scheme a reader matches.
- A message over 8 KiB, the most the wallet's own reader takes, is not presented.
- The tag is an NFC Forum Type 4 tag, as a terminal's is: the NDEF application `D2760000850101`, a capability container at `E103` that allows 255 bytes a read, and a read-only NDEF file at `E104`. It answers SELECT and READ BINARY. It refuses a write (`6982`), an instruction it does not know (`6D00`), and anything asked while nothing is presented (`6A82`).

### When it is withdrawn

The tag is there for exactly as long as share and copy are (REDESIGN.md rule 4), and goes the moment:

- the request is paid, expires, or is scattered for a reused address
- plus replaces it, or Receive is left
- the app leaves the front or locks

A new request is presented in place of the old one. A reader part way through the old one is refused its next read, so it is never handed part of each.

Native code withdraws by itself as the activity pauses and at the moment the request expires, since JavaScript may be paused by then. A reader is answered from what is presented at that instant, with the clock checked on every command, so a request cannot be read after its screen has gone. Since a pause always withdraws, the request is presented again every time the app comes back to the front.

With no request showing, and with the app closed, the wallet claims nothing a reader looks for. The manifest registers the service for a private placeholder identifier only. The NDEF application is claimed in code as a request is presented (`CardEmulation.registerAidsForService`) and given back as it is withdrawn. A claim left behind by a process that ended while it presented is given back the next time Receive is opened, which is when the presenter is loaded, or the first time a reader finds it, and is answered `6A82` until then. While it presents, the service is the one Android prefers (`setPreferredService`), so a phone with another app that acts as a tag shows no chooser.

### What the receiver sees

`contactless`, cream on a 32pt cocoa disc, in the left of the request's controls row. A long press whispers what it means. With NFC switched off the glyph is steam and the mark is a button that opens the NFC settings. On a phone that cannot act as a tag, which is every iPhone and an Android phone without NFC or card emulation, there is no mark. The phone is asked every 2 seconds whether its NFC is still on, since nothing tells the app when it is switched off from the shade.

### What the two people do

1. The receiver opens Receive and makes a request. The code blooms and the mark appears.
2. The payer opens the payment scanner, and the two phones are held back to back. On Android the scanner is the dependable way: with the payer on Home both phones are reading and listening at once, and either may take the other for a tag, so a tap from Home may need a second try. An iPhone payer presses the scanner's control.
3. The payer reviews the payment and holds to send, or sees it pay automatically if it qualifies for their settings.
4. The receiver sees the arrival it sees today. Nothing tells it that its tag was read.

### How it is built

- `src/services/ndef.ts` writes the message (`uriMessage`, `presentedUri`), beside the code that reads one, and `src/services/tapPresenter.ts` is the seam Receive sees: a status, `present(request, expiresAt)` and `withdraw()`. With no native module, as under Jest and on an iPhone, there is no presenter.
- `src/scenes/receive/presenting.ts` presents while the request is shareable, the pane is in use and the app is in front, and withdraws otherwise. Receive never turns the reader on, which would switch card emulation off.
- `NfcPresenterModule.kt` is the native module (`ChicoryNfcPresenter`), `NfcPresenterService.kt` the `HostApduService`, and `PresentedTag.kt` the tag itself, which touches nothing of Android and is read in `PresentedTagTest.kt` as a phone reads a tag. Native code serves bytes and reads nothing into them.
- The service and its group are described by `@string/app_name`, so no new words are shipped.
- A phone that says it can present and then does not draws no mark, and Settings > Diagnostics keeps why, by its code: `TAP_TOO_LARGE`, `TAP_OFF`, `TAP_NOT_IN_FRONT`, `TAP_EXPIRED` or `TAP_REFUSED`. The phone's own log says more, under the tag `ChicoryNfc`: when a request is presented and for how long, when it is withdrawn, and how far each reader read (`a reader left after 4 reads, 602 of 602 bytes, to the end`). Both hold codes, counts and sizes, and never a request.

## Trying it without a terminal

`native-tests/tap-till` is a stand-in for a terminal: a separate Android app that turns a phone into the tag described above, with the same application, the same 255 byte read cap, a read-only file and one long-format URI record holding whatever request it is given, capitals included. It shows the first bytes it presents, to set against `C1 01 00 00 ...`, and it counts the taps that began and the ones read to the end of the file, which is what a Register is said to wait for.

It is built with the wallet's Gradle wrapper and is never part of the wallet's build. It needs a real phone with NFC, as the paying phone does. See [its README](../native-tests/tap-till/README.md) for the build line and the requests worth presenting.

A writable tag (an NTAG216 sticker holds a real invoice) written with a `lightning:` or `bitcoin:` URI record does for the refusals: an LNURL, a web link, two different requests, an expired invoice, one for another network.

## Trust

An NFC read identifies how the invoice reached the wallet. The tag itself can be placed by anyone. The default hold lets you inspect the amount and recipient before sending. With tap-to-pay enabled for Auto-pay, tapping a tag can authorize its invoice up to your per-payment limit.

A read sends nothing from the wallet, and no request is logged.

Presenting hands out exactly what the code shows, to a reader within a few centimetres, where the code is open to anyone who can see the screen. A request holds no secret: someone who reads or relays the tag gets a request that pays the receiver. It is presented only while Receive would let it be shared, and no payload is logged.

## Checked so far

Recorded November 12, 2026. No radio took part in any of it, since an emulator and a simulator have none.

- **Android, the system lane.** On an Android 17 emulator with the release build, `am start -a android.nfc.action.NDEF_DISCOVERED` opened Send on the invoice, its amount locked, for `lightning:LNBC...` from a cold start, and for `bitcoin:?lightning=lnbc...`, `bitcoin:?LIGHTNING=LNBC...` and `lightning:LNBC...` with the app behind the launcher and in front. The same request sent again while Send was open left one Send. `lightning:LNURL1...` opened Send with the request marked as one that cannot be paid. With the app opened from the launcher, sent behind others and its process taken back (`am kill`), the invoice opened Send on itself, where before the fix it opened Home. Taken back again with that Send open, `bitcoin:<address>?amount=0.0001` opened Send on the address and its 10,000 sats, where before it opened the invoice again. Taken back once more and opened from the launcher, and force stopped and opened from the recents list, the app opened on Home. With the app running at Home, an intent that made a new activity for itself (`am start --activity-clear-task`, which is what Back and then a tap come to on Android 7 to 11) opened Send on its request in the same process, where before it opened Home. A new activity from the launcher then opened Home, and another for a second request opened Send on that one. No Android 7 to 11 phone or emulator has run it. The drop while a payment is in flight is held by Jest alone: the emulator's wallet has nothing to send.
- **Android, the scanner.** On that emulator, which has no NFC, the payment scanner opened with no tap mark. Listening itself is held by Jest against a stand-in reader.
- **iPhone.** The Release build signed with the tag reading entitlement built for the iOS 27 simulator, installed and opened to Home. A simulator cannot read tags, so the control is absent there, and the sheet has not been seen.
- **The test till.** Its unit tests pass, and on the emulator it shows its message, beginning `C1 01 00 00 00 8C 55 00` for its sample request.
- **The mark.** The gallery draws it listening, with NFC off, refusing a tag and saying why.

Recorded November 13, 2026, for the presenting half, again with no radio:

- **The tag.** `./gradlew :app:testDebugUnitTest` reads it in 16 unit tests as a phone reads a Type 4 tag: messages from 1 byte to 8 KiB read back whole in goes of 255, the capability container byte for byte, nothing read before a file is chosen or after the request is withdrawn or has expired, and a new request never mixed with the old one.
- **The message.** Jest writes a request and reads it back as a phone's NFC stack takes a message apart, then as this wallet reads a tag. A 457 character request begins `C1 01 00 00 01 CA 55 00`, as a Register is reported to write one.
- **Receive.** Jest drives the screen over a stand-in for the phone: presenting as the request shows, and withdrawing as it is paid, expires, is scattered or replaced, as Receive is left and as the app leaves the front.
- **Android.** The release build runs on an Android 17 emulator, and Android lists the service under the card emulation action, bound by the NFC service's permission. The registration file packaged in that build names the placeholder identifier alone. That emulator has no NFC, so nothing there read the service's registration or claimed an application. A throwaway entry that called the module there was answered `missing` for its status, `TAP_OFF` for a request and `TAP_TOO_LARGE` for an empty one, each refusal in the phone's log, and a withdrawal that did nothing. The wallet itself opened Receive as before. Asked for a request it showed its refusal mark and made none, so the request step was seen in the gallery only.
- **The mark.** The gallery, built for Android and run on that emulator, drew the request with its mark in cream while presented and in steam with NFC off, on its disc at the left of the controls. The state that asks what the mark means ran with no error and was not caught in a screenshot.

## Not yet confirmed

Nobody has yet held Chicory to a tag of any kind. Before a Register, with the test till on an Android phone:

1. Tap it with an iPhone, from the scanner's control. This settles whether Core NFC reads a tag a phone emulates, whether the till shows the read reaching the end, and how the camera and the sheet behave together.
2. Tap it with a second Android phone, from Home and with the scanner open. Note how many taps the till counts for one hold, and that closing the scanner with the phones still together opens no second Send.
3. Present a real invoice of 400 to 500 characters in capitals, and the BIP 321 form.

Nobody has yet read a request Receive presents either. With the wallet on an Android phone showing a request:

1. Read it with a general tag reader (NXP TagInfo) and compare its one URI record with the code's string: for an open amount, a fixed amount, a note, an offline request and the Lightning only fallback. Record how long the longest takes to read.
2. Pay it from a second Android phone with the scanner open, from Home, and from a cold start, and from an iPhone with the scanner's control. Note whether a tap from Home needs a second try.
3. Try to read it again after each withdrawal: paid, expired, plus pressed, Receive left, the app behind another, the phone locked. A reader should find no tag from Chicory.
4. With no request showing and with the app closed, check that a reader finds no tag from Chicory and that no chooser appears. Then install another app that acts as a tag and check that none appears while a request is presented.
5. Check how soon after the code blooms a tap is answered, which is how long Android takes to route the NDEF application to the wallet.

`adb logcat -s ChicoryNfc` follows all of it from a computer: each request presented and withdrawn, and each reader's reads. If the mark does not appear on a phone with NFC on, Settings > Diagnostics names why.

Nobody has yet tapped Chicory on a Register either. At the first visit, with the Register taking bitcoin:

1. Pay by tap from an Android phone and from an iPhone. Record the phones, their OS versions and what happened.
2. Compare the invoice in the review with the one in the Register's QR, and note whether the Register shows the payment.
3. If a tap does nothing, read the tag with NXP TagInfo (Android) or NFC Tools (iPhone), and record whether a tag appears at all, its technologies, its capability container and each NDEF record's type and payload.

| Date | Register software | Phone | Result |
| ---- | ----------------- | ----- | ------ |
|      |                   |       |        |

## Sources

- [Square help: Accept and manage bitcoin payments](https://squareup.com/help/us/en/article/8622-accept-and-manage-bitcoin-payments)
- [Square release notes, Vol 5, June 4, 2026](https://squareup.com/us/en/release-notes/release-notes-june-4th)
- [BIP 321: URI scheme for Bitcoin payment instructions](https://github.com/bitcoin/bips/blob/master/bip-0321.mediawiki)
- [Android: NFC basics and tag dispatch](https://developer.android.com/develop/connectivity/nfc/nfc)
- [awesome-bitcoin-nfc](https://github.com/guggero/awesome-bitcoin-nfc)
