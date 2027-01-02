# Architecture

How the wallet runs on the phone, the networks and servers it uses, how it keeps its data, and how a wallet and its primary nodes are set up. Chicory is built on React Native 0.88.1.

## The wallet runs on this phone

Chicory runs the actual Beignet engine in Hermes, through its portable fork ([beignet-portable-engine](https://github.com/coreyphillips/beignet-portable-engine), or `../../beignet-engine` when developing both). Keys, signing, channels, invoices and activity all live on the phone.

The payment reviews and much of the screen logic come from [beignet-wallet-core](https://github.com/coreyphillips/beignet-wallet-core) (`../../shared` when developing both), shared with the browser client. The app talks to its engine in-process through a local adapter, with `connection.url === 'embedded:'`. That is the only client the app builds: controlling a wallet on a Beignet host and browsing a sample wallet are browser features, and a host credential saved by an older build is cleared on the next launch.

There is nowhere else a wallet could run, so the app does not ask:

- Launching opens the wallet storage with the saved defaults, creates a wallet if there is none, and shows the wallet page, with the recovery phrase waiting behind a banner until it is saved. A returning phone reopens the same wallet.
- **Restore from recovery phrase** and **Network settings** are links under the opening state, for the two cases that need a form. The picker's **Create wallet** creates with the same defaults. A network whose profile has no primary node opens the create form instead, since a wallet cannot be made without one.
- Selecting a stopped wallet starts it.

Keep the app open for payments and channel updates. On Android the wallet stays connected for up to about three minutes after you leave it, while a payment is on its way or a request is waiting to be paid ([Payments while the app is away](BACKGROUND-PAYMENTS.md)). Beyond that, Chicory does not run as a background node and has no independent watchtower. **Lock device wallet** stops the engine and closes storage without deleting the wallet.

## Connections

### Direct connections

- Native TCP and TLS connect straight to Electrum servers and to clearnet Lightning peers, and TLS certificates are verified. Lightning's own encrypted transport protects a connection to a Lightning peer, so a reachable clearnet peer needs no relay.
- TLS protects the connection to an Electrum server such as `bitkit.to:9999`. It does not reach an onion Lightning peer; Tor does.
- An onion server connects without TLS, because its address is already the server's key.
- After a long stay in the background on Android, the wallet reads its balance at once and checks its primary connection. A peer that answers keeps its socket; a silent one is dialled again.
- `react-native-tcp-socket` is patched on install, from `patches/` through `patch-package`. Its Android client started two threads per socket and never stopped them, so every closed connection left two parked threads behind, and a day of Electrum checks and reconnects grew the process past a thousand threads (#69). The patch releases both in `destroy()` and after a failed connect.
- `react-native-gesture-handler` is patched the same way, for the keypad. Its Android button refuses a touch while anything else is being touched, even when told not to be `exclusive`, so the second of two quick thumbs was lost. The patch makes a button that is not exclusive give way only to a gesture inside itself. The keys are the only such buttons here.

### Tor

The app bundles a Tor client, `react-native-nitro-tor`, an embedded Tor 0.4.9.11 daemon.

- It stays stopped until a connection needs it. An `.onion` Electrum server or primary node starts it and dials through its local SOCKS5 proxy; a clearnet endpoint never touches Tor. The daemon only dials out, and the app publishes no onion service.
- Once started it runs for the life of the app process. It is one daemon whose proxy is the same on every network, so stopping it when a wallet closed only bought a second cold start on the way back, and could abort the process from native code when a worker thread still held a lock the shutdown destroyed.
- A cold start takes tens of seconds before the first onion connection completes. The engine allows the primary dial 15 seconds in all, which a cold start does not fit, so a wallet whose primaries are all onion addresses waits for Tor before the engine starts. A wallet with a direct primary starts at once, even if a fallback or another ranked primary needs Tor; only its onion dial waits.
- Tor starts when the wallet opens, so the wait overlaps the engine's load. If Tor fails, the start still runs, and the primary's setup error names the Tor failure.
- Settings > Help > Diagnostics logs Tor starting, ready or failed, with the time taken, and the boot report marks `tor-ready`.

### The byte transport relay

The relay in `../../beignet-relay` is an alternative to the built-in Tor client, and still what a browser needs. It carries Electrum and encrypted BOLT 8 traffic; it never receives the seed and never signs payments.

- Configure its fixed Electrum and peer targets to match the wallet. Native clients need `RELAY_ALLOW_NO_ORIGIN=1`, and the relay token is still required.
- Relay settings are saved separately for each network, and must forward to that network's server and node.
- Turning the relay off selects native transport, which dials clearnet endpoints directly and onion endpoints through Tor.

Enter the Electrum host, port and TLS setting, and the WSS relay address and token when one is used, once. They are saved in the Keychain or Keystore, and the connection fields collapse after setup. Regtest on the iOS simulator can reach the host's loopback directly; Android uses the emulator's host address or adb port forwarding.

### QR codes

QR codes are read on the phone.

- On Android, both the camera and a picture are read with [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) (Apache-2.0, from Maven Central). `react-native-camera-kit` is patched on install, from `patches/`, to use it in place of Google's ML Kit, which needs Google Play services and sends usage metrics to Google, and to drop the face detector it carried and Chicory never used (#162).
- zxing-cpp's Android defaults are its fastest settings, and they miss noisy or dim codes. So live scans try harder, on a downscaled copy and inverted, and a picture tries every way.
- `scripts/check-release-apk.sh` fails an APK that carries Play services, ML Kit, Firebase or Google data transport classes, or ML Kit's decoder library.
- iOS reads codes with the system's own readers.

## Networks and default servers

Settings > Network & servers switches between mainnet, testnet and regtest, and its Edit servers holds what each network uses: an Electrum host, port and TLS setting, and a default liquidity node.

| Network | Electrum server | Primary node |
| --- | --- | --- |
| Mainnet | `ssl://bitkit.to:9999`, native transport | the supplied node, at its relay-only Iroh link, which needs no Tor (see [Wallet setup](#wallet-setup)) |
| Testnet | none: set one | none: set one |
| Regtest | `tcp://192.168.50.211:60401`, TLS off | none |

- Regtest has no default node: there is none worth guessing at, and an address that is merely plausible would cost a Tor start on every open for a peer that is not there.
- The default node only seeds a wallet created on that network. Edit servers in an open wallet's Settings leaves it out; that wallet's own node changes under Primary nodes. First-run setup and the wallet screens still offer it.
- A profile saved by an earlier build keeps the node it was saved with. An upgrade fills in the regtest server only where none was ever saved; a server that was actually typed is never replaced.

## One wallet per network

Each network has its own SQLCipher databases, volume files and encryption keys. Mainnet funds and history stay in their own wallet when a test network is selected.

- **Switching** waits for the old engine to stop, then opens the selected network's existing wallet. The page appears as soon as the new engine exists, on that network's last known figures, while the chain catches up behind it. A switch that fails leaves the phone on the network it was on, and says why.
- **Failure paths.** The storage lease is released whether or not the engine stopped cleanly, and the engine gives up its one-per-process claim on every failure path: an engine that took either down with it used to make every later open and switch fail until the app was killed. The close is bounded, so a stuck engine cannot hold the wallet open forever.
- **A first visit** to a network offers wallet creation and the usual recovery phrase backup. Existing wallets are never moved to another network. The original device wallet, from before wallets were kept per network, was inspected once and stays mapped to the chain it actually used, including a testnet or regtest wallet.
- **One recovery phrase.** A wallet created on another network reuses the original wallet's recovery phrase, while keeping that network's channels, balance and history separate.
  - Older network wallets that already have different phrases keep them; their seeds and channel databases are never replaced or merged. On migration, the oldest existing wallet supplies the phrase for future network wallets.
  - A checked Keychain entry holds only its namespace and wallet identity. The phrase is read from its encrypted storage during creation, outside the screen's state. If that source is missing or corrupt, creation stops rather than making up a new phrase. Existing wallets still open independently.

## Keeping the wallet on the phone

- **Reopening.** The app remembers which network and wallet were last open, and reopens them after a fresh launch. **Lock device wallet** keeps it locked and offers **Open device wallet** at the next launch. Installs from before this was remembered are recognised from their secure storage and offered the same reopen. Reopening never creates a replacement for a missing wallet. A session saved by an older build that controlled a wallet host is discarded at first launch, with that build's saved host credentials, and the phone's own wallet is offered instead.
- **When a connection fails.** A failed Electrum or primary node connection does not hide the wallet: its identity and recovery access stay available when live balances are not. A setup interrupted before a wallet exists can be resumed, and an interrupted backup asks you to save the phrase after reopening.
- **Encryption.** `src/embedded/storage.ts` requires an OP-SQLite build with SQLCipher. The engine's channel database and its file volume, seed and metadata included, are encrypted with a random 256-bit key protected by the Keychain or Keystore with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. Random numbers come straight from the native secure generator, which fails closed if it is unavailable; the library's JavaScript fallback is not used.
- **Durable writes.** The SQLite adapter runs synchronously through JSI, with WAL, `synchronous=FULL`, fullfsync and checkpoint_fullfsync. A transaction returns only after COMMIT completes, keeping the engine's rule that state is written before anything goes on the wire. BLOB results keep the Buffer form channel recovery needs. A separate exclusive SQLite lease, holding no wallet data, stops another runtime from opening the wallet while it is in use. Storage shuts down after the engine.
- **Asset files.** When the engine requests wallet files, the app opens them under the same storage lease. A separate Keychain entry identifies the device for that wallet namespace. Erasing a wallet reads its encrypted directory of signing files, including unfinished writes. It removes those files before the directory and keys so a failed erase can be retried. The OP-SQLite patch checks the lease and reports file deletion errors. After installing dependencies, rebuild the native app to pick up the patch.
- **No cloud backups.** iOS leaves the wallet's Library and Documents folders out of system backups, and Android turns application backup off, so stale channel state is never silently restored.
- **The recovery phrase** is shown only on purpose, and hidden when the app goes to the background. A new wallet asks you to confirm the backup. The seed stays encrypted in the wallet's storage, and the screen's phrase state is not saved separately. A phrase alone does not restore current Lightning channel state, so keep the phone and its current encrypted database safe. Exporting the database, and a complete recovery and import flow, are not offered yet.
- **Updating.** An update keeps the app's data when it has the same application id and signing key and is installed over the existing app. The 0.4.0 rename from Beignet to Chicory changed that id from `com.beignetrn` to `com.chicory`, so that build installed beside an older one rather than over it: a wallet left in a `com.beignetrn` install stays there, reachable only by that build, and a wallet whose phrase was saved can be restored into Chicory, without its Lightning channel state. Drain or close a channel before moving. The move to the release key at 0.7.25 is covered in the README, under [Moving from a test build](../README.md#moving-from-a-test-build).

## Wallet setup

### The default primary node

Create a wallet from the picker. On mainnet the default primary node is the requested node, at its relay-only Iroh link:

```
025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c@iroh:8ec01f040891cb3f9973a1f6139d36c24a4e42b2939186e1508848fc09f8a640?relay=https%3A%2F%2Fuse1-1.relay.n0.iroh.link.%2F
```

- The phone reaches it through n0's public relay `use1-1`, and never starts Tor for it.
- The node keeps the link on the relay, so the link carries no IP address and the phone never learns the node's. The relay sees the phone's IP address and the node's, and Create Wallet says so beside the field.
- The link names that one relay, and the phone looks nothing up. If the node moves to another relay, a wallet on this link cannot reach it until the link is replaced under Primary nodes. n0 runs its public relays without an uptime guarantee.
- Iroh needs Native networking. To use Relay networking, give the wallet a node the relay can reach first.

The same node also answers at its onion address, through the bundled Tor client:

```
025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c@ulyeemszaigzrvpjcjcby4ehibrvsuqi5sq4dmmew2urk2nse5f7spid.onion:9102
```

That was the default before 0.7.21. A wallet created with it keeps it, and so does a network profile saved with it; the new default reaches only an install with no saved profile. Either address can be typed in place of the other, and the onion address can be set as an Iroh link's Tor fallback under Primary nodes. Both reach the same node key, so a wallet's channels stay when one replaces the other.

The primary node is trusted for instant funding. Change it in Settings > Primary nodes; existing channels remain. With a fixed-target relay, update the relay's peer target too. Regtest and testnet need matching data servers and liquidity nodes.

### Ranked primary nodes

With a Beignet engine of 0.37.0 or later (bundled from 0.7.15), a wallet can keep several ranked primary nodes (coreyphillips/beignet#1924).

- **The list.** Settings > Primary nodes lists them in rank order. Each row shows the host the node answers at, the mark of its connection, a bolt on the one the next receive goes to, and a bar of how full it is: with several nodes, the balance held with it against the fill target; with one, the balance against the channel as the wallet knows it, the balance plus the room left to receive.
- **Changing it.** Drag a node up or down by its grip; a screen reader moves it with an action. Open a node for its address, its channels and a two-press remove; a removed node's channels and funds stay in the wallet and keep counting toward the total. Add a node by address or QR, and it ranks last.
- **The fill target.** Once there are two nodes, a fill target in sats appears under the list, prefilled with the saved one or, the first time, 1,000,000 sats, which the app saves as the second node is added. Receives fill each node to that amount in rank order before moving to the next.
- **Receiving.** A receive the app quotes names no node, so the engine takes the first that answers, and the Receive screen says which node took it. A saved offline request is quoted again at the node it was first quoted at, or refused if that node has been removed.
- **Sending.** Send and Max can use any connected primary. [Empty wallet](RECOVERY.md#before-you-change-phones-or-uninstall-chicory) supports at most one active channel. Its normal close requires that channel’s primary. For an eligible offline channel, the phone can [force close](RECOVERY.md#if-your-primary-node-goes-offline) after a separate review and hold.
- **Force close recovery.** The drain journal binds the address, channel, commitment transaction, delayed output, block delay and reviewed coins before broadcast. The monitor claims the delayed output to the wallet. The coordinator verifies the claim against the reviewed outpoint and a confirmed wallet coin, then uses a durable single-input sweep for the final payment. Any reviewed loose coins have a separate signed sweep. The wallet pauses new funding during recovery and excludes unrelated deposits from the payout and anchor fee bumps. The same journal resumes on startup and groups the transactions in Activity.
- With one primary nothing changes: the row, the panel and every engine call are as before.
- In Relay networking the relay reaches one node, so adding a second is refused. Switch to Native networking to add more.

## How payments behave

- **No silent retries.** Pull-to-refresh reconnects and refreshes engine state; the periodic reads only read. An unknown payment outcome never triggers an automatic retry or a second payment route.
- **Amounts.** An invoice with no amount needs one entered. BOLT 12 offers are recognised but refused until the engine's API supports a bounded fee authorization.
- **Not enough yet.** A payment larger than what can be sent right now, but within the wallet's total, explains what is arriving and roughly when, rather than reporting a flat shortage.
- **Direct funding.** A Bitcoin request from another Beignet wallet can carry a direct-funding envelope. When this wallet holds a confirmed coin outside its channel that covers the amount plus a 1,000 sat fee ceiling, the review names the method as direct funding, and the send hands that coin to the recipient's channel in one transaction. A refusal before anything leaves is reported as a failed send that spent nothing, and reviewing the same request again pays the address by an ordinary transaction. When the request also carries an invoice, the wallet first asks the engine for its outgoing Lightning payment of that invoice, at the review and again at the send. It then hands the engine the invoice's payment hash with the funding. The engine judges that hash as it admits the spend, the way it judges a second Lightning payment, so no payment can start in between and a failed payment whose HTLC is still out counts as on its way. Direct funding is refused while the Lightning payment is settled or can still settle, and allowed once nothing sent for it can settle (#189). A funding refused at the send was never submitted. Send shows it as a refusal and does not hold the request for it, so the request can be reviewed again. Both checks are patched in on install, from `patches/`: the read into `@beignet/wallet-core` and the admission check into `@beignet/portable-engine`.
- **Deposits into the channel.** Confirmed deposits of 25,000 sats or more move into the channel automatically. The wallet page says what it is doing with them, including a refusal and its reason.
- **Sending to an address** splices the channel, which spends the channel's own funding output. While that output is unconfirmed, the wallet says so and declines the send, offering Lightning instead: the engine keeps its obligation to rebroadcast a zero-conf splice only until the peer says it is locked, which comes before any chain evidence, so a payment started in that window could be lost with neither an arrival nor a failure.
- **Changing the liquidity node** reports one of three outcomes: saved and reconnected, saved but not yet reconnected, or refused with the draft kept for correcting.
- **Diagnostics.** Settings > Help > Diagnostics reads the engine's figures (setup, the last channelize decision, the last direct-funding offer answered, chain tip, peers, channels and coins) and the process's thread count, as `threads`, with a copy button.
