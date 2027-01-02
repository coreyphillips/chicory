# Chicory

A Bitcoin wallet for Android and iOS that puts Lightning first. Chicory opens your phone wallet. You can also pair with your own Umbrel wallet over iroh from Settings. In phone mode, Beignet runs on the device and encrypts wallet data using a key held in the phone's secure storage. In paired mode, Beignet and the wallet keys stay on Umbrel. There is no account and no analytics.

<p align="center">
  <img src="docs/screenshots/chicory-ios.png" width="100%" alt="Chicory on iOS: the balance with a payment just received, the activity history, a payment checked before it is held to send, and a receive request's code">
</p>
<p align="center"><sub>Home, Activity, Send and Receive, drawn from the state gallery's sample wallet.</sub></p>

**[Download for Android](https://github.com/coreyphillips/chicory/releases/latest)** · [Verify a download](#verifying-a-download) · [Build from source](#build-from-source) · [Documentation](#documentation)

## Features

There is one balance, with Send, Receive and Activity. Scan a code, see the amount and the most it can cost, then hold to send. Receive shows what receiving will cost first, then one code that takes both Lightning and on-chain payments.

- **Pay anything you can scan or paste.** Lightning invoices, Bitcoin addresses and BIP 21 requests, from the camera, a screenshot, the clipboard, or a `bitcoin:` or `lightning:` link.
- **Pay without leaving the browser.** On Android, a payment link slides Chicory up over the page to review and pay. See [The payment sheet](docs/PAYMENT-SHEET.md).
- **Pay a pubky**, by looking up its owner's public payment list.
- **Tap to pay.** Take a payment terminal's tap, and on Android present your own request over NFC for another phone to read. See [Tap to pay](docs/TAP-TO-PAY.md).
- **Auto-pay**, if you turn it on, for invoices scanned with the camera, up to a limit you set. Everything else waits for your review and hold.
- **One balance.** A confirmed on-chain deposit of 25,000 sats or more moves into the Lightning channel, and a payment to a Bitcoin address is sent out of it.
- **Receive offline.** A fixed-amount request can be paid while the app is closed, through a channel you already have. See [Offline receiving](docs/OFFLINE-RECEIVE.md).
- **Your choice of node.** Use any primary node by its address, an onion address, an [Iroh link](docs/IROH.md) or a [Porch link](docs/PORCH.md), and rank several.
- **Built-in Tor** for onion servers and nodes, started only when one is used.
- **Privacy on the screen.** Amounts in sats with the bitcoin sign (BIP 177), or in BTC; hold the balance to hide it; an optional fingerprint, face or passcode lock.
- **Mainnet, testnet and regtest**, each with its own wallet from the same recovery phrase.

Every feature in detail: [Features](docs/FEATURES.md).

## Pair with Chicory on Umbrel

Open **Settings** in the Umbrel wallet and choose **Paired phones** and **Pair a phone**. On the phone, open **Settings** and tap **Scan Umbrel pairing code** under **Wallet**. Scan the QR with the camera or choose its image. Compare the six digits on both devices and approve on Umbrel. Each phone can view the balance, receive payments and open Activity. Grant spending permission on Umbrel for sending, setup and swaps.

When you reopen a paired wallet, Chicory shows its last confirmed balance and recent Activity while it reconnects. On a first connection it shows the usual wallet loading screen. Sending requires a live connection. Pairing leaves existing phone funds and channels on the phone. In paired Settings, **Use wallet on this phone** switches back. **Open paired Umbrel wallet** in phone Settings reconnects to the saved pairing. In the paired wallet's Settings, you can opt into incoming payment notifications while Chicory is closed. With a compatible Umbrel host, Android can also show the amount and payment type for each receipt. The host needs a configured push provider. [Native notification setup](docs/DEVELOPMENT.md#incoming-payment-notifications-from-umbrel)

One phone can be paired with up to five Umbrel wallets, one pairing for each. Tap **Scan Umbrel pairing code** again, in the phone wallet's Settings or in a paired wallet's. With more than one, Settings has a row for each in the phone's own wallet, and for each of the others in a paired one: **Open** and the wallet's name. One tap opens it, and Home then shows that name. **Forget pairing** removes only the pairing of the wallet that is open. Payment notifications work for one paired wallet at a time. Turn them off in that wallet before you turn them on in another.

On a paired wallet with asset balances, open **Settings** and tap **Assets**. Choose a balance to use it on Home, in Activity and for payments. The same choice appears on Umbrel. Tap a new asset to see how much bitcoin will move, what stays in bitcoin, what buys the asset and the fees. You can cancel setup during opening. Leave the wallet running on Umbrel to finish. If the wallet needs a change to channel recovery, review that on Umbrel first.

Tap **Swap**, choose the two balances and enter what to give. Review both amounts, the price and fee, then tap **Swap** to confirm. A changed amount or expired price needs a new review. When a reply is interrupted, reopen **Assets** to check the swap and review Activity before trying again.

Chicory 0.2.0 on Umbrel can also keep an asset wallet, whose one channel holds bitcoin or an asset. Its page has a **Paired phones** button of its own, and the code there is read by Chicory 0.7.34 or later. Home shows that wallet's balance in the asset's units. In its Settings, **This wallet holds** switches the channel between bitcoin and an asset, at a price that you see first. Receive makes a Lightning invoice for an amount in the asset, which anyone pays in bitcoin, and Send pays Lightning invoices from the asset. The money in its channel lives on the Umbrel's disk alone: its recovery phrase does not bring it back.

## How the phone wallet works

The engine runs inside the app. It follows the blockchain through an Electrum server and reaches the Lightning network through a primary node, which opens the wallet's channel when it first receives. Keys, channels and payment history live in an encrypted database on the phone. How the wallet starts, stores its data and talks to its servers: [Architecture](docs/ARCHITECTURE.md).

When using the phone wallet:

- **Keep the app open to receive**, unless a request uses Receive offline. The app does not run in the background.
- **Save your recovery phrase.** It restores your keys and on-chain funds. Open Lightning channels also need the current data on this phone. Keep the app and its data until you have [moved your funds](docs/RECOVERY.md#before-you-change-phones-or-uninstall-chicory).
- **If your primary node goes offline**, keep the original phone wallet and its data. If an eligible channel cannot reconnect, **Empty wallet to an address** offers a manual force close. Check the fees and block delay, then reopen the same wallet until the payment confirms. [What happens if the primary stays offline](docs/RECOVERY.md#if-your-primary-node-goes-offline)

## What it connects to

A new mainnet wallet uses, by default:

| Service | Default | Used for | Change it in |
| --- | --- | --- | --- |
| Electrum server | `bitkit.to` | following the blockchain | Settings > Network & servers |
| Primary node | the node supplied with the app, through n0's public Iroh relay | the wallet's channel and its payments | Settings > Primary nodes |
| Lightning network map | `rapidsync.lightningdevkit.org` | snapshots of the network graph | the engine's default; not in Settings |

Paying a pubky also asks its PKARR relays and the payee's homeserver, which see your IP address and the pubky. The Iroh relay sees your IP address and the node's. Details, and the defaults on other networks: [Architecture](docs/ARCHITECTURE.md#networks-and-default-servers).

## Install on Android

Each [GitHub release](https://github.com/coreyphillips/chicory/releases) carries one APK for arm64 phones, `chicory-<version>-arm64.apk`.

To be offered each new release, add Chicory to [Obtainium](https://github.com/ImranR98/Obtainium) with [this link](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/coreyphillips/chicory), and check the certificate below with AppVerifier once it is installed.

Chicory is also on [Zapstore](https://zapstore.dev/apps/com.chicory). It lists the same APK, signed with the same key, so an install from GitHub, Obtainium or Zapstore takes updates from any of them.

### Verifying a download

From the first release after 0.7.24, every APK is signed with Chicory's release key. The SHA-256 of its certificate is:

```
280440ee8ed092330a44b644baab0ae5a6590d524b1751779530043985d247fd
```

On the phone, [AppVerifier](https://github.com/soupslurpr/AppVerifier) compares it with an installed app or with an APK shared to it. On a computer with the Android build tools, `apksigner verify --print-certs chicory-<version>-arm64.apk` prints it as `Signer #1 certificate SHA-256 digest`. Each release's notes also give the APK's own SHA-256.

Android installs an update only when it is signed with the same key as the installed app, so once Chicory is installed from a release, nobody without the release key can replace it. Releases up to 0.7.24 were signed with a public test key instead (certificate SHA-256 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`), which anyone can sign with, so they are test builds.

### Rebuilding a release

A release built in the reproducible image can be built again from its tag and compared byte for byte. `scripts/build-reproducible-apk.sh <tag> <dir>` builds the APK unsigned in a pinned Linux x86_64 image (`reproducible/Dockerfile`: Node, the Android SDK and both NDKs, CMake, Rust and cargo-ndk at fixed versions) from a clean clone of the tag. [apksigcopier](https://github.com/obfusk/apksigcopier) then copies the release's signature onto that build and checks that the two match:

```sh
scripts/build-reproducible-apk.sh v0.7.31 rebuild
apksigcopier compare chicory-0.7.31-arm64.apk --unsigned rebuild/chicory-v0.7.31-arm64-unsigned.apk
```

It needs Docker. On Apple silicon the image runs under emulation, and a build takes about half an hour in Docker Desktop's default 8 GB. A build made directly on macOS does not match: its Rust library differs (see [The reproducible build](docs/DEVELOPMENT.md#the-reproducible-build)).

### Moving from a test build

An APK signed with the release key cannot install over a test build: Android refuses the update. Uninstalling deletes the app's Lightning channel state, which the recovery phrase does not bring back. So empty the old app first:

1. In the old app, empty each wallet you use, on each network, with Settings > Empty wallet to an address. Send to a Bitcoin address in a wallet outside Chicory. This closes the wallet's channel and sends its balance and loose coins to that address.
2. Follow the send in Activity until it has confirmed. Do not uninstall while a channel is open or a send is still pending. If a wallet cannot be emptied, keep the old app and open an issue.
3. Uninstall the old app, install the new APK, then create a wallet or restore from your recovery phrase.

## Build from source

You need Node.js 22.13 or newer on 22.x, 24.3 or newer on 24.x, or 26 and above, and Rust for the pubky lookup library, with [cargo-ndk](https://github.com/bbqsrc/cargo-ndk) for Android. Android needs JDK 17, the Android SDK with build tools 37 and NDK 27.1.12297006. iOS needs Xcode and CocoaPods.

```sh
npm install
sh scripts/build-paykit-android.sh     # or: sh scripts/build-paykit-ios.sh, then (cd ios && pod install)
npm start                              # Metro, in its own terminal
npm run android                        # or: npm run ios -- --simulator 'iPhone 17 Pro'
```

Checks: `npm run typecheck`, `npm run lint` and `npm test -- --runInBand`. A release build needs the release key, or `-PchicoryTestKey` for a local test build that is never published. Signing, the reproducible release build, native test entries and the state gallery: [Development](docs/DEVELOPMENT.md).

## Documentation

- [Features](docs/FEATURES.md): everything the app does, in detail.
- [Architecture](docs/ARCHITECTURE.md): the engine on the phone, networks and servers, storage, wallet setup and primary nodes.
- [Development](docs/DEVELOPMENT.md): building, signing, testing, the state gallery and the reproducible build.
- [Payments while the app is away](docs/BACKGROUND-PAYMENTS.md), [The payment sheet](docs/PAYMENT-SHEET.md), [Tap to pay](docs/TAP-TO-PAY.md), [Iroh links](docs/IROH.md), [Porch links](docs/PORCH.md) and [Offline receiving](docs/OFFLINE-RECEIVE.md).
- [REDESIGN.md](REDESIGN.md): the product rules and the design, from layout to motion.
- Validation records: [send max](docs/SEND-MAX-VALIDATION.md), [offline receiving](docs/FFOR-VALIDATION.md), and [earlier releases](docs/VERIFICATION-HISTORY.md).

## Not implemented

Screenshot blocking is not claimed: neither platform offers it through React Native core, and a partial version would be worse than none. The recovery phrase is still cleared whenever the app stops being active, is never copied to the clipboard, and can be put behind the biometric lock. There is also no fiat display, no LNURL or Lightning address, no BOLT12 payment, and no background or push-woken receiving. Restoring from a recovery phrase exists (Settings), but it does not yet offer peer-storage channel recovery (#4).

## License

MIT. See [LICENSE](LICENSE). The Beignet engine it runs is MIT as well, Copyright (c) 2023 Synonym.
