# Development

Building Chicory, signing and checking a release, the reproducible build, testing, and the state gallery.

The version shown in Settings comes from `package.json`. `android/app/build.gradle` (`versionName`, and `versionCode` one higher each release) and the Xcode project (`MARKETING_VERSION`, and `CURRENT_PROJECT_VERSION` equal to the `versionCode`) are kept in step with it.

## Develop and build

Use Node.js 22.13 or newer on 22.x, 24.3 or newer on 24.x, or 26 and above.

The engine and the wallet core are ordinary git dependencies, so a fresh clone
needs nothing beside it:

```sh
npm install
(cd ios && pod install)
npm run typecheck
npm run lint
npm test -- --runInBand
npm start
```

`npm install` fetches [`beignet-portable-engine`](https://github.com/coreyphillips/beignet-portable-engine)
and [`beignet-wallet-core`](https://github.com/coreyphillips/beignet-wallet-core)
from GitHub; the engine builds its portable bundle on `prepare`, so the first
install is slower than the rest.

To work on the engine or the wallet core at the same time as the app, check them
out beside it as `../../beignet-engine` and `../../shared` and run
`npm run deps:local`, which installs both by path without changing
`package.json`, so the published dependencies stay the ones a clone gets. Metro
watches those two directories when they exist, so an edit there reloads here.
`npm install` puts the GitHub copies back.

`react-native-camera-kit` (QR scanning) and `react-native-haptic-feedback` are native modules, so a build made before they were added will not have them. Both are loaded optionally at runtime: without them the app still runs, the scanner explains that this build has no camera module and offers the clipboard instead, and haptics fall back to a short Android vibration or to silence. Rebuild the native apps, including `pod install`, after pulling this change.

In another terminal:

```sh
npm run ios -- --simulator 'iPhone 17 Pro'
# or
npm run android
```

The native registration name and the displayed name are both Chicory; the application id is `com.chicory` on Android and the bundle identifier is `com.chicory` on iOS. Metro watches the sibling engine and wallet core directories when a development checkout has them. Strict UTF-8 decoding and complete URL parsing are installed before the Hermes engine loads. OP-SQLite is configured in package.json with SQLCipher enabled; rebuild native apps after changing native dependencies.

Signed iOS simulator release build on this machine:

```sh
xcodebuild -workspace ios/chicory.xcworkspace -scheme chicory \
  -configuration Release \
  -destination 'platform=iOS Simulator,id=0B1580C5-105F-4DE9-8FEE-6998A78A74A1' \
  -derivedDataPath /tmp/beignet-rn-build \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
```

Keep simulator signing enabled: Keychain needs the application entitlement. Device/distribution builds need your Apple signing configuration, with NFC Tag Reading turned on for the `com.chicory` App ID, since the app is signed with the tag reading entitlement (`ios/chicory/chicory.entitlements`). A free personal team cannot be given that capability: add `CODE_SIGN_ENTITLEMENTS=` to the `xcodebuild` line to build without it. The scanner's tap control still shows in such a build, and goes at its first press, when iOS refuses the read (see [Tap to pay](TAP-TO-PAY.md)). Android requires SDK / Build Tools 37 and NDK 27.1.12297006:

```sh
cd android
JAVA_HOME=/Library/Java/JavaVirtualMachines/jdk-17.jdk/Contents/Home \
ANDROID_HOME=/Users/coreyphillips/Library/Android/sdk \
./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a --no-daemon
```

APK: `android/app/build/outputs/apk/debug/app-debug.apk`. A debug APK expects Metro; use a signed release configuration for distribution.

For a standalone **test APK** with the JavaScript engine bundled, run `:app:assembleRelease` with the same environment and architecture arguments plus `-PchicoryTestKey`. The artifact is `android/app/build/outputs/apk/release/app-release.apk`, application ID `com.chicory`, signed with the public test key in `android/app/debug.keystore`. Anyone can sign with that key, so such an APK is never published, and it cannot update an install signed with the release key, nor the reverse. Install an update over a test build signed with the same key; do not uninstall or clear app data to replace the APK.

A published release is signed with the release key instead (see [Verifying a download](../README.md#verifying-a-download)). Its keystore and passwords stay outside the repository and reach Gradle as the `CHICORY_UPLOAD_STORE_FILE`, `CHICORY_UPLOAD_STORE_PASSWORD`, `CHICORY_UPLOAD_KEY_ALIAS` and `CHICORY_UPLOAD_KEY_PASSWORD` properties, as `ORG_GRADLE_PROJECT_*` environment variables for example. With neither those nor `-PchicoryTestKey` (or `-PchicoryUnsigned`, for an APK signed afterwards), a release build stops before it starts. A release meant to be rebuilt is built unsigned with `scripts/build-reproducible-apk.sh` and signed with `scripts/sign-release-apk.sh`, which reads the same four values from the environment without the `ORG_GRADLE_PROJECT_` prefix and adds the signature and nothing else. Before an APK is attached to a release, `scripts/check-release-apk.sh <apk>` checks that it is `com.chicory`, signed by the release key alone, with APK Signature Scheme v2 and v3, and that its signing block holds nothing but those signatures and padding. The Android Gradle Plugin would otherwise add the app's dependency list there, encrypted for Google, so `dependenciesInfo` keeps it out of the APK; the bundle uploaded to Play keeps it.

Release builds are shrunk with R8, which drops the Java and Kotlin code nothing reaches: the dex went from 46 MB to 9 MB (#162). It does not rename anything (`-dontobfuscate`), so code that native libraries find by name keeps working and a stack trace in Diagnostics stays readable. `android/app/proguard-rules.pro` keeps what is reached only by reflection or JNI: JNA and Iroh's uniffi bindings, and the rustls verifier that `native/paykit-lookup` calls. A library added later that finds its own classes by name needs a rule there too. The state gallery, built as a release, is the quickest check that R8 left the screens whole.

A release APK does not depend on the folder or home directory it was built in (#162). Native libraries carry no absolute paths: `android/reproducible-native.cmake`, which every CMake build includes, maps the checkout, the Gradle home, the NDK and the build folder to fixed names, and `android/compile-relative.js` hands the compiler each source by a relative path, since ThinLTO (in Reanimated) hashes that path into symbol names. `scripts/build-paykit-android.sh` does the same for the Rust library, and a release carries `localhost` where React Native would write the build machine's network address. Two clean builds of one commit on Linux x86_64, from different folders, Gradle and Cargo homes and CPU counts, give the same APK byte for byte. A build on macOS still differs from one on Linux: Cargo's hashes cover the proc macros and build scripts it compiles for the host, and the macOS NDK's `crtbegin_so.o` names the compiler that built it. So a release meant to be rebuilt is built in the Linux image (see [Rebuilding a release](../README.md#rebuilding-a-release)). A native library added later is covered by the same files; two clean builds compared entry by entry show anything new.

## Testing

Jest covers payment fee approval, duplicate send prevention, quote expiry, uncertain outcomes, recovery acknowledgement, native randomness failure, SQLite commit ordering/rollback/reopen, recovery BLOB handling, pending wallet-selection serialization, retaining a newly created wallet when startup fails, and locking, erasing or switching networks while the engine is still starting. It now also covers satoshi entry (separators shown, digits reported), Activity search and the Requests filter, day grouping, balance masking including the screen-reader label, the staleness gate, the biometric lock (including the device that cannot satisfy the prompt), the three settings outcomes, and `bitcoin:`/`lightning:` link handling with every other scheme refused. It also covers that a background poll sets no visible state, that a direct-funding review shows its method and fee ceiling and a refusal says nothing was sent, and that the wallet page renders the engine's channelize line. These unit tests do not replace native integration checks. Paying a pubky is covered at the lookup's interface (`src/services/paykit.ts`), which the suites stub: recognition of the three forms and the refusals beside them, endpoint selection per network with expired invoices dropped, every Send entry path, the looking, empty, unpayable and failed states, the deadline, a late answer, the held set and Auto-pay staying off. The native binding itself is checked on a device.

The app's connection lifecycle lives in `src/services/useWalletSession.ts` rather than in `App.tsx`. Its generation counter is unchanged: every asynchronous action captures the session generation and re-checks it before each state write, which is what the restore and lifecycle tests assert. Its in-flight latches are ownership tokens: an action lets go only of a latch it still holds, and an open or a selection lets go of its own as it commits, when the wallet page is drawn, rather than when the engine has finished starting. So Lock, Erase and a network switch work during a start, which over Tor takes tens of seconds and has no limit: each moves the generation, stands the replaced start's busy flags down and closes the engine, which waits for the start up to the 20 second close deadline, and a start that ends later writes nothing. A second selection is still refused while a start runs. A wallet whose close failed or ran out of time is kept, and the next open waits for that close to settle before it claims the vault.

Every cold start writes a boot report (`src/services/perf.ts`). For its first minute the app notes when each step of the boot first happened, every time the JavaScript thread was held 100ms or more (a stall), the wallet's SQLite statements and commits, its reads and the taps a moving pane refused. Then it prints five lines, read off a phone with `adb logcat -s ReactNativeJS:V | grep CHICORY_PERF`, and adds the same lines, as phase `perf`, to the report Settings > Help > Diagnostics copies. Times are milliseconds since launch. `boot` lists the app's steps; `engine` lists the engine's own timings; `sqlite` lists SQLite's; `stalls` counts them over the minute and over the 15 seconds after the wallet page first painted, then the reads and refused taps; `hitches` lists every stall of 250ms or more as `ms at time`, so each can be placed beside the steps. `PERF_WINDOW_MS = 0` turns it off.

`native-tests/Smoke.tsx` is a separate developer entry for a dedicated simulator bundle id. It exercises native RNG, actual SQLCipher, independent mainnet/testnet/regtest storage reopening, committed state reopening, the native exclusive database lease, real Hermes Beignet startup, native TCP Electrum/BOLT8, a signed regtest invoice, and full engine close/reopen with seed and history restoration. It never sends funds and refuses a non-regtest wallet. This native platform check creates an invoice directly; the CLN test peer does not implement Beignet JIT quotes. The workspace funded Beignet integration covers the public receive/fee flow. Its fixed local services are Electrum `127.0.0.1:60001` and CLN `127.0.0.1:19846`. Production entry remains `index.js`. See the workspace `VALIDATION.md` for recorded native/build outcomes and remaining limitations.

`native-tests/ColdStartSeed.tsx` is a separate emulator-only developer entry for that bounded test. It creates one unfunded regtest wallet with unavailable Electrum, closes storage and emits only public verification details. It refuses established sessions and existing regtest wallets. Build it only with an explicit `ENTRY_FILE` override on a disposable emulator, then rebuild with the normal `index.js` entry before distributing any APK. It is excluded from the delivered app bundle.

## State gallery

Jest runs worklets on the JS thread through Reanimated's mock, so a worklet that reads a value the UI thread never received passes every suite and crashes only on a device. `native-tests/Gallery.tsx` is a developer entry that draws every visual state on the real UI thread instead: each glyph in every mode, tone, variant and event, then Home, Activity, every payment's detail, Settings, the shell phases, and Send and Receive through each step and outcome. Only the scanner is left out, since it would ask for the camera. It runs over fake data and a fake wallet that answers at once, holds each state for 1.2 seconds once reached, and loops. It never opens a vault, starts the engine or touches the secure store or clipboard; `native-tests/gallery/sealed.ts` replaces both before anything is drawn.

Each state is logged as it comes up, as `GALLERY <index> <name>`, and the same index shows in the bottom-left corner, so the last line before a crash names the state that caused it. A full pass logs `GALLERY COMPLETE`. A step that cannot find the control it presses logs `GALLERY MISS`, and a state that throws logs `GALLERY ERROR`. Build it as a release bundle, since that is where the UI thread runs the compiled worklets:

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

# Android
cd android
ENTRY_FILE=native-tests/Gallery.tsx \
JAVA_HOME=/Library/Java/JavaVirtualMachines/jdk-17.jdk/Contents/Home \
ANDROID_HOME=/Users/coreyphillips/Library/Android/sdk \
./gradlew :app:assembleRelease -PchicoryTestKey -PreactNativeArchitectures=arm64-v8a --no-daemon
adb install -r app/build/outputs/apk/release/app-release.apk
adb logcat -c
adb shell monkey -p com.chicory -c android.intent.category.LAUNCHER 1
adb logcat -s ReactNativeJS:V | grep GALLERY
```

The reel (`native-tests/Reel.tsx`) is the gallery's recording cut: only the Send and Receive moments that move, each played once in real time with the wallet answering late, as a phone's does, and a blank slate between them. Build it the same way with `ENTRY_FILE=native-tests/Reel.tsx`, start `scripts/reel-record.sh <udid> <dir>` before launching it, and each shot lands in that directory as its own `.mov`, keyed off the `REEL` lines the reel logs (`REEL <index> <name>` as a shot's slate starts, `REEL DONE <index>` as its hold ends, `REEL COMPLETE` after the last). `__tests__/Reel.test.tsx` runs its one pass under Jest.

The gallery installs as Chicory itself, over whatever build is there, and its APK is written where the normal release APK goes. Prefer a simulator or emulator. On a phone that holds a wallet, the wallet's data is left as it was, since the gallery never reads it, but the phone runs the gallery until the normal build is installed again: rebuild without `ENTRY_FILE` and install that before opening the wallet or distributing any APK. Run it once more with Reduce Motion on, since several glyphs take other paths under it. `__tests__/Gallery.test.tsx` runs one full pass under Jest with fake timers, which proves every state draws and every step finds its control, but not what only the UI thread would show.

The store listing (`fastlane/metadata/android/en-US`, which IzzyOnDroid and F-Droid read) takes its phone screenshots from the gallery too. `native-tests/Store.tsx` draws the states it names in `LISTING`, over the gallery's fake wallet and without the gallery's index, and holds each still. With that entry built (`ENTRY_FILE=native-tests/Store.tsx`, the same release build with `-PchicoryTestKey`) and installed on an emulator, `scripts/store-screenshots.sh` puts the status bar in demo mode and writes `images/phoneScreenshots/01.png` onwards. The listing's icon comes from `scripts/app-icon.mjs`. Each release adds `changelogs/<versionCode>.txt`, under 500 characters.
