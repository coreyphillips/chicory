# Features

What Chicory does, in detail. The [README](../README.md) has the short version.

## Paying

- **Scan, choose or paste a request.** From Home or Send, scan a QR code with the camera, choose a screenshot of one, or paste a request. Chicory reads the image on the phone. Requests from a photo or the clipboard always wait for your review. Canceling returns to the Send draft you had.
- **Auto-pay.** With Auto-pay on, a fixed-amount Lightning invoice scanned with the camera pays at once if the amount plus the most it can cost in routing fees fits your limit, however many hops it takes. Everything else waits for your review and hold.
- **Pay a pubky.** Send takes a pubky wherever it takes a request, pasted, typed or scanned: the bare key, `pubky<key>` or `pubky://<key>`.
  - Chicory looks up the owner's public Payment List with [paykit-discovery](https://github.com/coreyphillips/paykit-discovery), through its Rust library in `native/paykit-lookup`. The TypeScript package needs WebAssembly, which Hermes lacks.
  - It pays the first endpoint it can use, a `btc-lightning-bolt11` invoice or else an address for the wallet's network, through the usual review and hold.
  - Payment Lists are not signed, so the payee's homeserver decides what is listed, and the review says so.
  - A lookup shows your IP address and the pubky to the PKARR relays and that homeserver. It only reads public data and writes nothing.
- **Payment links.** On Android, tapping a `bitcoin:` or `lightning:` link in a browser or another app slides Chicory up over it to review and pay, then returns you to it. On an iPhone, which lets no app draw over another, it opens Send with the request filled in. A link never sends a payment: that waits for your hold. [The payment sheet](PAYMENT-SHEET.md) has the details.
- **Tap a payment terminal.** A terminal's tap opens Send for your review and hold.
  - To let Auto-pay cover taps too, turn on **Settings > This phone > Auto-pay > Include tap-to-pay**.
  - On Android an unlocked phone takes a tap from any screen, and the open payment scanner listens for one, with or without a camera, marked by a `contactless` glyph above its controls.
  - On an iPhone the same glyph is a control in the scanner that opens the system's sheet for one tag.
  - [Tap to pay](TAP-TO-PAY.md) covers what a Square Register is reported to present, the forms of request that are read, how to try it without a terminal, and what is still to be confirmed at one. `native-tests/tap-till` is that stand-in: a separate Android app, never packaged with the wallet, that presents a request as the Register is reported to and counts the reads it gets.

## Receiving

- **One code.** Receive shows what receiving will cost first, then one request code that takes both Lightning and on-chain payments.
- **Be tapped, on Android.** While Receive shows a request, an Android phone presents it over NFC as a tag, so a payer can read it with their phone and pay with their own settings. It is the same text as the code, marked by the same `contactless` glyph in the request's controls. It is presented only while the request can be shared and the app is in front, and with no request showing the phone answers no reader. An iPhone cannot act as a tag, so on an iPhone the code is the way to receive.
  - Status: the tag is read in native unit tests the way a phone reads one (`cd android && ./gradlew :app:testDebugUnitTest`), since no emulator has an NFC radio. Nobody has read it with a phone yet. More in [Tap to pay](TAP-TO-PAY.md#receive-presents-its-request).
- **Receive offline.** A fixed-amount request can be paid while the app is closed. See [Offline receiving](OFFLINE-RECEIVE.md).

## Primary nodes

The wallet's primary node opens its channel and carries its payments. Settings > Primary nodes can hold several, ranked; [Wallet setup](ARCHITECTURE.md#wallet-setup) explains the defaults and the ranking. Besides an ordinary address or an onion address, a node can be reached by:

- **An Iroh link**, experimental, as a Beignet Umbrel node gives it in a URI or QR, with an optional Tor fallback to the same node key. Its native bindings raise the iOS minimum to 17.5. See [Iroh links](IROH.md) for privacy details, dependency pins, the simulator payment check and what is left to qualify on devices.
- **A Porch link**, from a node behind a Porch relay (Beignet 0.39.0 and later), of the form `<node key>@wss://<relay>/v1/p/<route id>`. It can be pasted or scanned, needs Native networking and takes no Tor fallback. The relay sees the phone's IP address and when it connects, but not what is sent, and the node does not see the phone's IP address. See [Porch links](PORCH.md) for what the app accepts, who sees what, and what is still to be run on a device.

## Paired Umbrel wallets

The phone can open wallets that run on an Umbrel beside its own. The README has [the steps to pair one](../README.md#pair-with-chicory-on-umbrel).

- **Up to five, one pairing for each.** Pairing a wallet again replaces its key and keeps its private notes. With five, the scan asks you to forget one first.
- **One tap to any of them.** Settings has a row for each in the phone's own wallet, and for each of the others in a paired one. A single pairing reads "Open paired Umbrel wallet". Several go by name, with the network added where two would read the same, and then the start of the wallet's ID. Home, Send and Receive show the same name at the top.
- **The next launch opens the wallet that was open.** If the phone cannot read which one that was, it opens the paired wallet that it can read, and says which one it is.
- **Forget pairing** takes the open wallet's pairing off the phone, with its saved balance, notifications and private notes. The others stay, and the phone's own wallet opens.
- **A paired wallet that holds an asset** shows its balance and its payments in that asset, and receives and sends in it. To receive, enter an amount in the asset, see what arrives and what it costs, and you have an ordinary Lightning invoice that any Lightning wallet can pay in bitcoin. The price is good for a minute and the invoice for about ten. To send, scan, paste or tap any Lightning invoice. The review shows what it costs in the asset, the most the fee can be, and the few hundred sats of the wallet's own bitcoin that go along with every payment. Such a wallet pays Lightning invoices only, so no addresses and no offers, and Auto-pay does not apply to it.
- **Switching between bitcoin and an asset.** For a paired wallet that can hold an asset, Settings > This wallet holds lists what its primary node offers. A tap asks for the price, which says what the wallet gives, about what it gets and the fee, and a hold agrees to it. While the network fee is more than a tenth of what the switch moves, it says the fee first, and you choose whether to wait or to ask for the price with that fee. Where the network limits how much one switch can move, it says the least or the most, and what this wallet would give. The switch takes three blocks, about half an hour and sometimes much longer, and nothing can be sent or received until it is done. Should it wait for its Bitcoin server meanwhile, the same page says so. The money in the channel of such a wallet lives on the Umbrel's disk alone, so keep small amounts there.
- **Payment notifications** work for one paired wallet at a time. Tapping one while another wallet is open leaves that wallet open.

## Amounts and the balance

- **Sats first.** The balance shows sats after the bitcoin sign, `₿2,000`, as [BIP 177](https://github.com/bitcoin/bips/blob/master/bip-0177.mediawiki) writes it. Tap it to roll to BTC, then to `2,000 sats`, and back to `₿`. The app keeps the one you last chose. A screen reader hears sats on both whole-number views.
- **Entering amounts.** Amounts are entered in sats, with separators added for reading and removed before the value is read, so no decimal parsing touches the money path.
- **Hide balances.** Hold the balance to hide or show it. The choice is kept on this device, and while the app reads it at launch, both the screen and the screen reader keep amounts masked.
- **Activity** has search, history grouped by day, and a Requests filter that still finds a request after it has been paid.

## Security

- **App lock.** Face ID, a fingerprint or the device passcode can be required before a wallet opens and before the recovery phrase is shown.
  - It is asked for at launch and after time in the background. While locked, no wallet storage is opened and no engine is started, so nothing runs for someone who has not authenticated.
  - It guards the app's screens. It does not change how wallet data is encrypted, which already uses a random key held by the phone's secure storage.
  - A phone with no biometrics or passcode cannot turn it on. Turning it on asks for authentication straight away, so nobody is locked out by a setting they cannot undo. A lock setting that cannot be read fails open rather than locking you out of your own wallet.
- **Erase and start over.** Settings > Funds and exits can erase every wallet from the phone: the encrypted databases of every network, the keys that opened them, the saved selection and the cached figures. It sits behind its own row, a second explicit button, and the app lock when one is on. Afterwards the app is back at its first screen, ready to create a wallet or restore one from its recovery phrase, which is typed once, passed once to the engine and never shown back.

## Staying current

- **Opening on the wallet page.** A returning wallet opens straight onto its page with the last figures the app saw, marked with when they were confirmed, while the engine starts and live figures replace them. Send and Receive can open meanwhile, with reviews and quotes waiting for live data, but paying still needs a fresh balance and your confirmation. A wallet with nothing cached yet shows a quiet opening page. The connection screen, with its retry, network and recovery phrase controls, appears only when the connection has actually failed.
- **A fresh balance to pay.** Send and Receive are turned off when the wallet's last confirmed figures are more than 45 seconds old, as in the browser client. Outside the opening window above, this check keeps its own clock: a sheet that is already open closes itself off when the balance gets too old, and a review or receive quote that has expired offers a fresh one for the same request.
- **Quiet refreshes.** The wallet reads its engine every 12 seconds, and the receive sheet every 2 seconds. Neither shows a spinner or moves anything: figures stay put until new ones replace them, a single missed read is not reported, and only pull-to-refresh animates.
- **Short copy.** The words across the app are cut to what a state calls for: one short line per arriving amount, naming the figure and what the wallet is doing with it, and no taglines, hints or footnotes.
- **Haptics** mark payment outcomes, arriving payments and copying, and motion follows Reduce Motion.

## Networks

Switch between mainnet, testnet and regtest in Settings > Network & servers; the server details sit behind Edit servers. A wallet created on another network reuses the original recovery phrase. The flow says which wallet's phrase it shares, and does not ask you to write down a phrase you already have.
