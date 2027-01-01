# Development

Setting up, running and building Chicory, signing and checking a release, the reproducible build, testing, and the state gallery.

## Setup

Use Node.js 22.13 or newer on 22.x, 24.3 or newer on 24.x, or 26 and above. Native builds also need Rust for the pubky lookup library (`native/paykit-lookup`), with [cargo-ndk](https://github.com/bbqsrc/cargo-ndk) for Android; `native/paykit-lookup/rust-toolchain.toml` picks the Rust version.

The engine and the wallet core are ordinary git dependencies, so a fresh clone needs nothing beside it:

```sh
npm install
sh scripts/build-paykit-android.sh      # and/or scripts/build-paykit-ios.sh
(cd ios && pod install)
npm run typecheck
npm run lint
npm test -- --runInBand
```

- `npm install` fetches [beignet-portable-engine](https://github.com/coreyphillips/beignet-portable-engine) and [beignet-wallet-core](https://github.com/coreyphillips/beignet-wallet-core) from GitHub. The engine builds its portable bundle on `prepare`, so the first install is slower than the rest.
- Run the paykit build script again after any change to `native/paykit-lookup`.
- To work on the engine or the wallet core alongside the app, check them out beside it as `../../beignet-engine` and `../../shared` and run `npm run deps:local`. It installs both by path without changing `package.json`, so the published dependencies stay the ones a clone gets. Metro watches those two folders when they exist, so an edit there reloads here. `npm install` puts the GitHub copies back.
- Rebuild the native apps, including `pod install`, after changing native dependencies. `react-native-camera-kit` (QR scanning) and `react-native-haptic-feedback` are loaded optionally: a build without them still runs, the scanner explains that it has no camera module and offers the clipboard, and haptics fall back to a short Android vibration or to silence.

## Running

Start Metro with `npm start`, then in another terminal:

```sh
npm run ios -- --simulator 'iPhone 17 Pro'
# or
npm run android
```

- The app is called Chicory in both its native registration and its display name. The application id is `com.chicory` on Android and the bundle identifier is `com.chicory` on iOS.
- Strict UTF-8 decoding and complete URL parsing are installed before the Hermes engine loads.
- OP-SQLite is configured in `package.json` with SQLCipher enabled.
- A debug build cannot draw the staged screens; use a release build for visual checks.

## Building

### iOS

A signed simulator release build:

```sh
xcodebuild -workspace ios/chicory.xcworkspace -scheme chicory \
  -configuration Release \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  -derivedDataPath /tmp/chicory-build \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
```

- Keep simulator signing on: the Keychain needs the app's entitlement.
- Device and distribution builds need your Apple signing setup, with NFC Tag Reading turned on for the `com.chicory` App ID, since the app carries the tag reading entitlement (`ios/chicory/chicory.entitlements`).
- A free personal team cannot have that capability. Add `CODE_SIGN_ENTITLEMENTS=` to the `xcodebuild` line to build without it. The scanner's tap control still shows in such a build, and goes away at its first press, when iOS refuses the read (see [Tap to pay](TAP-TO-PAY.md)).

### Android

Android needs JDK 17, the Android SDK with build tools 37 and NDK 27.1.12297006, with `JAVA_HOME` and `ANDROID_HOME` set:

```sh
cd android
./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a --no-daemon
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. A debug APK expects Metro.

A **test APK** with the JavaScript bundled is a release build signed with the public test key:

```sh
./gradlew :app:assembleRelease -PchicoryTestKey -PreactNativeArchitectures=arm64-v8a --no-daemon
```

- It is `android/app/build/outputs/apk/release/app-release.apk`, application id `com.chicory`, signed with the test key in `android/app/debug.keystore`.
- Anyone can sign with that key, so such an APK is never published. It cannot update an install signed with the release key, nor the reverse.
- Install a test build over one signed with the same key; do not uninstall or clear app data to replace it.

### Release signing

A published release is signed with the release key (see [Verifying a download](../README.md#verifying-a-download)).

- **The key** stays outside the repository. Gradle reads it from the `CHICORY_UPLOAD_STORE_FILE`, `CHICORY_UPLOAD_STORE_PASSWORD`, `CHICORY_UPLOAD_KEY_ALIAS` and `CHICORY_UPLOAD_KEY_PASSWORD` properties, as `ORG_GRADLE_PROJECT_*` environment variables for example.
- **No silent fallback.** A release build with none of those, `-PchicoryTestKey`, or `-PchicoryUnsigned` (an APK signed afterwards) stops before it starts.
- **A release meant to be rebuilt** is built unsigned with `scripts/build-reproducible-apk.sh`, then signed with `scripts/sign-release-apk.sh`. That script reads the same four values from the environment, without the `ORG_GRADLE_PROJECT_` prefix, and adds the signature and nothing else.
- **The release check.** Before an APK is attached to a release, `scripts/check-release-apk.sh <apk>` checks that it is `com.chicory`, signed by the release key alone with APK Signature Scheme v2 and v3, that its signing block holds nothing but those signatures and padding, and that it carries no Google Play services, ML Kit, Firebase or data transport code.
- **No dependency list.** The Android Gradle Plugin would otherwise add the app's dependency list to the signing block, encrypted for Google, so `dependenciesInfo` keeps it out of the APK. The bundle uploaded to Play keeps it.

### Shrinking with R8

Release builds are shrunk with R8, which drops the Java and Kotlin code nothing reaches: the dex went from 46 MB to 9 MB (#162).

- It renames nothing (`-dontobfuscate`), so code that native libraries find by name keeps working, and a stack trace in Diagnostics stays readable.
- `android/app/proguard-rules.pro` keeps what is reached only by reflection or JNI: JNA and Iroh's uniffi bindings, and the rustls verifier that `native/paykit-lookup` calls. A library added later that finds its own classes by name needs a rule there too.
- The state gallery, built as a release, is the quickest check that R8 left the screens whole.

### The reproducible build

A release APK does not depend on the folder or home directory it was built in (#162):

- Native libraries carry no absolute paths. `android/reproducible-native.cmake`, which every CMake build includes, maps the checkout, the Gradle home, the NDK and the build folder to fixed names.
- `android/compile-relative.js` hands the compiler each source by a relative path, since ThinLTO (in Reanimated) hashes that path into symbol names.
- `scripts/build-paykit-android.sh` does the same for the Rust library.
- A release carries `localhost` where React Native would write the build machine's network address.

Two clean builds of one commit on Linux x86_64, from different folders, Gradle and Cargo homes and CPU counts, give the same APK byte for byte. A build on macOS still differs from one on Linux: Cargo's hashes cover the proc macros and build scripts it compiles for the host, and the macOS NDK's `crtbegin_so.o` names the compiler that built it. So a release meant to be rebuilt is built in the Linux image (`reproducible/Dockerfile`, see [Rebuilding a release](../README.md#rebuilding-a-release)). A native library added later is covered by the same files; two clean builds compared entry by entry show anything new.

### Tor from source

`react-native-nitro-tor` ships Tor as a prebuilt static library: Tor, Libevent, OpenSSL and zlib inside a Rust library. A release builds that library itself instead (#162):

- `scripts/build-tor-android.sh [abi ...]` (default `arm64-v8a`) clones [react-native-nitro-tor](https://github.com/smolcars/react-native-nitro-tor) at the commit the script pins for the installed version's tag, builds it with `cargo-ndk`, locked, and writes `native/tor/<abi>/libreactnativenitrotor.a`. `CHICORY_TOR_SOURCE` names a checkout to copy from instead of cloning.
- `patches/react-native-nitro-tor+0.6.1.patch` makes the package's CMake use that file when it exists for the ABI, and its own prebuilt copy otherwise; the CMake log says which. After building Tor in a checkout that has built before, delete `node_modules/react-native-nitro-tor/android/.cxx` so CMake looks again.
- It needs Autoconf, Automake, Libtool, Perl and pkg-config besides Rust and cargo-ndk, and the first build takes a while: it compiles OpenSSL and Tor. Upstream's `rust-toolchain.toml` picks its Rust.
- It builds in a fixed folder, `/tmp/chicory-tor`, with a link to the NDK there too: OpenSSL records the compiler command line it was built with, the compiler's own path included. The cxx crate's C++ records the path of its source under Cargo's home, so C++ alone gets a prefix map for it; OpenSSL, which is C, would record that flag too. It sets `SOURCE_DATE_EPOCH` to the commit's time for OpenSSL's build date.
- A new version of `react-native-nitro-tor` needs its tag's commit added to the script, and the patch made again.

`reproducible/build.sh` runs it before Gradle, so every release carries Tor built from source.

### Versions

The version shown in Settings comes from `package.json`. `android/app/build.gradle` (`versionName`, and a `versionCode` one higher each release) and the Xcode project (`MARKETING_VERSION`, and `CURRENT_PROJECT_VERSION` equal to the `versionCode`) are kept in step with it.

### The store listing

The store listing lives in `fastlane/metadata/android/en-US`, which IzzyOnDroid and F-Droid read.

- Its phone screenshots come from the state gallery: `native-tests/Store.tsx` draws the states it names in `LISTING`, over the gallery's fake wallet, without the gallery's index, and holds each still. Build that entry (`ENTRY_FILE=native-tests/Store.tsx`, the same release build with `-PchicoryTestKey`), install it on an emulator, and `scripts/store-screenshots.sh` puts the status bar in demo mode and writes `images/phoneScreenshots/01.png` onwards.
- The icon comes from `scripts/app-icon.mjs`.
- Each release adds `changelogs/<versionCode>.txt`, plain ASCII and under 500 characters.

## Incoming payment notifications from Umbrel

Pair the phone with the Umbrel wallet, then open its Settings in Chicory and enable incoming payment notifications. One paired wallet at a time can have them. The host needs an enabled delivery provider. With the Umbrel wallet selected, the alert opens Activity after unlock and pairing verification. With the phone wallet or another paired wallet selected, tapping an alert leaves that wallet open and clears the receipt tap. Activity loads from Umbrel over iroh. The default notification announces that a payment arrived. On Android, the paired phone can opt in to encrypted receipt previews showing the amount, payment type and count. Chicory for Umbrel 0.1.8 supplies the display format selected on the Umbrel balance. For a 1,000-sat payment, the three forms are `₿1,000`, `1,000 sats` and `0.00001 BTC`. An amount of an asset comes as the Umbrel wrote it, such as `32.10 USDT`, and is shown that way. The push service can see timing and the delivery address. The phone decrypts and formats the preview locally.

On iOS, enable Push Notifications for the app identifier and sign the app with a matching provisioning profile. The app target sets `CHICORY_APS_ENVIRONMENT` to `development` for Debug and `production` for Release. Override the value when the signing profile uses a different environment. The sender needs credentials authorized for the bundle identifier and matching APNs environment. Keep provider signing keys on the sender. [Apple registration guide](https://developer.apple.com/documentation/usernotifications/registering-your-app-with-apns)

On Android, install a UnifiedPush distributor, grant Chicory notification permission, then select the distributor when prompted. The host supplies its VAPID public key during enrollment and encrypts receipt messages with the phone's Web Push keys. Android delivers these to a native service even after the wallet UI process has exited. [UnifiedPush Android protocol](https://unifiedpush.org/developers/spec/android/) and [Android notification permission](https://developer.android.com/develop/ui/compose/notifications/notification-permission)

Delivery depends on the phone's notification settings, connectivity and the provider. Android force-stop suspends receipt delivery until the app is reopened. Reopen Chicory after explicitly quitting it on iOS as well. A sleeping phone can show an alert while Chicory has no active iroh connection. Check the refreshed wallet Activity for the payment outcome.

Run the notification checks from the repository root.

```sh
npm test -- --runInBand __tests__/ControllerReceiptAlerts.test.tsx __tests__/NativeReceipts.test.ts __tests__/NativeTap.test.ts
(cd android && ./gradlew :app:testDebugUnitTest --tests com.chicory.ReceiptPushServiceTest --tests com.chicory.LaunchRequestTest)
swiftc ios/chicory/ReceiptTap.swift native-tests/receipt-alerts/main.swift -o /tmp/chicory-receipt-tap-test
/tmp/chicory-receipt-tap-test
```

## Testing

### Force close recovery on regtest

Use a **disposable** regtest stack. The tests mine blocks and spend its test coins. The Bitcoin Core container needs a funded `default` wallet, transaction indexing and the Polar test RPC defaults on port 43782. Run electrs on the same chain with a local TCP port. Point `BEIGNET_SOURCE_DIR` at an installed Beignet peer with `dist/cli/beignet-node.js` and its dependencies. The phone runs Chicory’s pinned packages from `npm ci`.

```sh
export BEIGNET_REGTEST_BITCOIN=your-disposable-container
export BEIGNET_ELECTRUM_PORT=60001
export BEIGNET_SOURCE_DIR=/path/to/beignet
node scripts/regtest-force-close.cjs phone
node scripts/regtest-force-close.cjs jit
node scripts/regtest-force-close.cjs cooperative
```

Run the cases in sequence. The first two stop the primary and reopen the portable wallet from disk in fresh processes before confirmation, during the delay, after maturity, during payout and after completion. The tests inspect Bitcoin Core’s transactions, verify a later deposit stays in the wallet and check Activity for duplicate payments. The third case keeps the primary online and verifies the ordinary cooperative close.

The December 2026 run used Bitcoin Core 27.0, electrs 0.11.0 and a Beignet 0.46.2 peer. Before moving this code into the pinned packages, a separate test-key Android build exercised the phone wallet’s native database and networking on a disposable emulator. The test entry called the wallet client directly. It stopped and relaunched the app at all five checkpoints, advanced the chain through the 144-block delay while the app was stopped, and verified the final 97,035 sat payment in Bitcoin Core. The Settings tests cover the checkbox, review and hold.

### Unit tests

Jest covers:

- payments: fee approval, duplicate send prevention, quote expiry, uncertain outcomes, and a direct-funding review showing its method and fee ceiling, with a refusal saying nothing was sent;
- the wallet: recovery acknowledgement, retaining a newly created wallet when startup fails, pending wallet-selection serialization, and locking, erasing or switching networks while the engine is still starting;
- storage: native randomness failure, SQLite commit ordering, rollback and reopen, and recovery BLOB handling;
- the screens: entering sats (separators shown, digits reported), Activity search, the Requests filter and day grouping, balance masking including the screen reader label, the fresh-balance check, the biometric lock (including a device that cannot satisfy the prompt), the three settings outcomes, the wallet page's channelize line, and that a background read sets no visible state;
- `bitcoin:` and `lightning:` links, with every other scheme refused;
- the payment sheet: whose wallet it pays from, that it pays only for a hold, the app and the sheet never opening the wallet at once, and what it leaves to the app. How it looks and moves over another app is checked on a device;
- paying a pubky, at the lookup's interface (`src/services/paykit.ts`), which the suites stub: the three forms and the refusals beside them, endpoint choice per network with expired invoices dropped, every Send entry path, the looking, empty, unpayable and failed states, the deadline, a late answer, the held set, and Auto-pay staying off. The native binding itself is checked on a device.

These tests do not replace native integration checks.

### The wallet session

The app's connection lifecycle lives in `src/services/useWalletSession.ts`, not in `App.tsx`.

- **The generation counter.** Every asynchronous action captures the session generation and checks it again before each state write, which is what the restore and lifecycle tests assert.
- **In-flight latches are ownership tokens.** An action lets go only of a latch it still holds. An open or a selection lets go of its own as it commits, when the wallet page is drawn, not when the engine has finished starting.
- **So Lock, Erase and a network switch work during a start,** which over Tor takes tens of seconds and has no limit. Each moves the generation, stands the replaced start's busy flags down and closes the engine, which waits for the start up to the 20 second close deadline; a start that ends later writes nothing. A second selection is still refused while a start runs.
- A wallet whose close failed or ran out of time is kept, and the next open waits for that close to settle before it claims the wallet storage.

### The boot report

Every cold start writes a boot report (`src/services/perf.ts`).

- For its first minute, the app notes when each boot step first happened, every time the JavaScript thread was held for 100 ms or more (a stall), the wallet's SQLite statements and commits, its reads, and the taps a moving pane refused.
- It then prints five lines, read off a phone with `adb logcat -s ReactNativeJS:V | grep CHICORY_PERF`, and adds the same lines, as phase `perf`, to the report Settings > Help > Diagnostics copies. Times are milliseconds since launch:
  - `boot`: the app's steps;
  - `engine`: the engine's own timings;
  - `sqlite`: SQLite's;
  - `stalls`: stalls counted over the minute and over the 15 seconds after the wallet page first painted, then the reads and refused taps;
  - `hitches`: every stall of 250 ms or more, as `ms at time`, so each can be placed beside the steps.
- `PERF_WINDOW_MS = 0` turns it off.

`index.js` starts the launch's first Keychain reads before it loads the app (`src/services/readAhead.ts`): the lock, then where the wallet lives, then the saved session and networks. Each waits for the one before it to allow it, so a locked app reads nothing past its lock, and each is handed out once, so a retry reads afresh.

### Native test entries

The production entry is `index.js`. These are separate developer entries:

- **`native-tests/Smoke.tsx`**, for a dedicated simulator bundle id. It exercises native randomness, real SQLCipher, separate mainnet, testnet and regtest storage reopening, committed state reopening, the native exclusive database lease, real Hermes Beignet startup, native TCP Electrum and BOLT 8, a signed regtest invoice, and a full engine close and reopen with seed and history restored. It never sends funds and refuses a wallet that is not on regtest. It creates an invoice directly, since its CLN test peer does not implement Beignet JIT quotes; the workspace's funded Beignet integration covers the public receive and fee flow. Its fixed local services are Electrum `127.0.0.1:60001` and CLN `127.0.0.1:19846`. The workspace `VALIDATION.md` records its native and build results and remaining limits.
- **`native-tests/ColdStartSeed.tsx`**, emulator only, for the bounded cold start test. It creates one unfunded regtest wallet with Electrum unavailable, closes storage and emits only public verification details. It refuses established sessions and existing regtest wallets. Build it only with an explicit `ENTRY_FILE` override on a disposable emulator, then rebuild with `index.js` before distributing any APK. It is left out of the delivered app bundle.

## State gallery

Jest runs worklets on the JavaScript thread through Reanimated's mock, so a worklet that reads a value the UI thread never received passes every suite and crashes only on a device. `native-tests/Gallery.tsx` is a developer entry that draws every visual state on the real UI thread instead:

- every glyph in every mode, tone, variant and event, then Home, Activity, every payment's detail, Settings, the shell phases, and Send and Receive through each step and outcome. Only the scanner is left out, since it would ask for the camera;
- over fake data and a fake wallet that answers at once, holding each state for 1.2 seconds, in a loop;
- without ever opening wallet storage, starting the engine, or touching the secure store or clipboard: `native-tests/gallery/sealed.ts` replaces both before anything is drawn.

Each state is logged as it comes up, as `GALLERY <index> <name>`, and the same index shows in the bottom left corner, so the last line before a crash names the state that caused it. A full pass logs `GALLERY COMPLETE`, a step that cannot find the control it presses logs `GALLERY MISS`, and a state that throws logs `GALLERY ERROR`. Build it as a release, since that is where the UI thread runs the compiled worklets:

```sh
# iOS simulator
xcodebuild -workspace ios/chicory.xcworkspace -scheme chicory \
  -configuration Release \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  -derivedDataPath /tmp/chicory-gallery \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- \
  ENTRY_FILE=native-tests/Gallery.tsx
xcrun simctl install booted /tmp/chicory-gallery/Build/Products/Release-iphonesimulator/chicory.app
xcrun simctl launch booted com.chicory
xcrun simctl spawn booted log stream --predicate 'eventMessage CONTAINS "GALLERY"'

# Android, with JAVA_HOME and ANDROID_HOME set
cd android
ENTRY_FILE=native-tests/Gallery.tsx \
./gradlew :app:assembleRelease -PchicoryTestKey -PreactNativeArchitectures=arm64-v8a --no-daemon
adb install -r app/build/outputs/apk/release/app-release.apk
adb logcat -c
adb shell monkey -p com.chicory -c android.intent.category.LAUNCHER 1
adb logcat -s ReactNativeJS:V | grep GALLERY
```

- **It installs as Chicory itself,** over whatever build is there, and its APK goes where the normal release APK goes. Prefer a simulator or emulator. On a phone that holds a wallet, the wallet's data is left as it was, since the gallery never reads it, but the phone runs the gallery until the normal build is installed again: rebuild without `ENTRY_FILE` and install that before opening the wallet or distributing any APK.
- **Run it again with Reduce Motion on,** since several glyphs take other paths under it.
- **`__tests__/Gallery.test.tsx`** runs one full pass under Jest with fake timers. That proves every state draws and every step finds its control, but not what only the UI thread would show.

The reel (`native-tests/Reel.tsx`) is the gallery's recording cut: only the Send and Receive moments that move, each played once in real time with the wallet answering late, as a phone's does, and a blank slate between them. Build it the same way with `ENTRY_FILE=native-tests/Reel.tsx`, start `scripts/reel-record.sh <udid> <dir>` before launching it, and each shot lands in that folder as its own `.mov`, keyed off the lines the reel logs: `REEL <index> <name>` as a shot's slate starts, `REEL DONE <index>` as its hold ends, and `REEL COMPLETE` after the last. `__tests__/Reel.test.tsx` runs its one pass under Jest.

The store listing's screenshots come from the gallery too; see [The store listing](#the-store-listing).
