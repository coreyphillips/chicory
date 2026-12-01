#!/bin/sh
# Builds native/paykit-lookup for Android and puts libpaykit_lookup.so for each
# ABI into android/app/src/main/jniLibs, where Gradle packages it.
# Needs cargo-ndk. Run it before the first Android build and after any change to the crate.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
crate="$root/native/paykit-lookup"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  # Use the NDK the app itself builds with.
  ndk="$(sed -n 's/.*ndkVersion = "\(.*\)".*/\1/p' "$root/android/build.gradle")"
  export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/$ndk"
fi
min_sdk="$(sed -n 's/.*minSdkVersion = \([0-9]*\).*/\1/p' "$root/android/build.gradle")"

# Devices with 16 KB pages refuse a library aligned to 4 KB, which this NDK still defaults to.
RUSTFLAGS="${RUSTFLAGS:-} -C link-arg=-Wl,-z,max-page-size=16384"

# Panic messages name source files. Write the dependencies' paths under
# Cargo's home, and the standard library's under Rust's own /rustc/<commit>
# even when rust-src is installed, so the library is the same bytes from any
# machine (#162).
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
sysroot="$(cd "$crate" && rustc --print sysroot)"
commit="$(cd "$crate" && rustc -vV | sed -n 's/^commit-hash: //p')"
RUSTFLAGS="$RUSTFLAGS --remap-path-prefix=$cargo_home=/cargo"
RUSTFLAGS="$RUSTFLAGS --remap-path-prefix=$sysroot/lib/rustlib/src/rust=/rustc/$commit"
RUSTFLAGS="$RUSTFLAGS --remap-path-prefix=$crate=/paykit-lookup"
export RUSTFLAGS

# cargo-ndk reads the Cargo.toml of the directory it runs in.
cd "$crate"
cargo ndk --platform "$min_sdk" \
  -t arm64-v8a -t armeabi-v7a -t x86_64 \
  -o "$root/android/app/src/main/jniLibs" build --release --locked
