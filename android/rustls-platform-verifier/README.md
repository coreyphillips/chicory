# rustls-platform-verifier (Android)

The Android side of [rustls-platform-verifier](https://github.com/rustls/rustls-platform-verifier), which the Rust library in `native/paykit-lookup` calls over JNI to check TLS certificates against Android's own trust store.

`src/` is upstream's `android/rustls-platform-verifier/src/main` at tag `v/0.7.1`, unchanged. That tag matches `rustls-platform-verifier` 0.7.1 in `native/paykit-lookup/Cargo.lock`, and its network security config is byte for byte the one in the `org.rustls:rustls-platform-verifier:0.2.0` library this replaces. Licensed MIT or Apache-2.0, as upstream: see `LICENSE-MIT` and `LICENSE-APACHE`.

`build.gradle` sets `BuildConfig.TEST` to false, as upstream's published library has it; upstream turns it on only for its own instrumented tests, which use a mock trust store.

The library's manifest sets the app's network security config: no cleartext traffic, except to the certificate authorities' revocation list servers the verifier fetches over HTTP.

When the Rust crate moves to a new version, copy `src/main` again from the matching upstream tag.
