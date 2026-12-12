#!/bin/sh
# Builds Tor for Android from source (#162): the Rust library that
# react-native-nitro-tor links, with Tor, Libevent, OpenSSL and zlib inside,
# from the upstream commit of the installed version's tag. It writes
# native/tor/<abi>/libreactnativenitrotor.a, which the package's CMake uses in
# place of its own prebuilt copy (patches/react-native-nitro-tor+*.patch).
# A release runs it; without it, a build falls back to the prebuilt copy.
#
# Usage: scripts/build-tor-android.sh [abi ...]   (default: arm64-v8a)
# Needs cargo-ndk, and autoconf, automake, libtool, make and Perl for the C
# builds. The first build takes a while: it compiles OpenSSL and Tor.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/node_modules/react-native-nitro-tor/package.json")"

# The commit each version's tag names upstream, so a moved tag cannot change
# what is built. A new version needs its line here.
case "$version" in
  0.6.1) commit=6a294c1b688243543d5890030deb56802154d650 ;;
  *)
    echo "No pinned source for react-native-nitro-tor $version: add its tag's commit to $0." >&2
    exit 1
    ;;
esac

# A fixed folder, whatever the checkout's path: OpenSSL records the compiler
# command line it was built with, paths included, in the library itself.
work="/tmp/chicory-tor"
src="$work/react-native-nitro-tor"
# CHICORY_TOR_SOURCE names a checkout to copy from instead of cloning, for
# a builder that fetches sources itself (F-Droid's srclibs, for one).
if [ "$(git -C "$src" rev-parse HEAD 2>/dev/null || true)" != "$commit" ]; then
  rm -rf "$src"
  mkdir -p "$work"
  if [ -n "${CHICORY_TOR_SOURCE:-}" ]; then
    cp -R "$CHICORY_TOR_SOURCE" "$src"
  else
    git clone -q --depth 1 --branch "v$version" \
      https://github.com/smolcars/react-native-nitro-tor "$src"
  fi
  got="$(git -C "$src" rev-parse HEAD)"
  if [ "$got" != "$commit" ]; then
    echo "The Tor source is at $got, not the pinned $commit for v$version." >&2
    exit 1
  fi
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  ndk="$(sed -n 's/.*ndkVersion = "\(.*\)".*/\1/p' "$root/android/build.gradle")"
  ANDROID_NDK_HOME="$ANDROID_HOME/ndk/$ndk"
fi
min_sdk="$(sed -n 's/.*minSdkVersion = \([0-9]*\).*/\1/p' "$root/android/build.gradle")"

# The NDK at a fixed path too, through a link: OpenSSL records the full path
# of the compiler, which lives in the NDK.
ln -sfn "$ANDROID_NDK_HOME" "$work/ndk"
export ANDROID_NDK_HOME="$work/ndk" ANDROID_NDK_ROOT="$work/ndk"
# The cxx crate's C++ records its own source path, under Cargo's home. Only
# C++ gets this map: OpenSSL is C, and it records its flags as well.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
export CXXFLAGS="${CXXFLAGS:-} -ffile-prefix-map=$cargo_home=/cargo"

# As upstream's own build sets it (scripts/craby-build-env.sh): Android's
# pipe2 is not what Tor's configure test expects.
export ac_cv_func_pipe2=no
# OpenSSL records a build date unless given one: the tag's commit time.
SOURCE_DATE_EPOCH="$(git -C "$src" log -1 --format=%ct)"
export SOURCE_DATE_EPOCH
# Upstream pins its Rust in rust-toolchain.toml; install it if it is missing.
# The install names it, since rustup before 1.28 (Debian's, which F-Droid's
# build uses, is 1.27) can't read the name from that file.
if command -v rustup >/dev/null 2>&1; then
  toolchain="$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$src/rust-toolchain.toml")"
  (cd "$src" && rustup toolchain install "$toolchain" >/dev/null)
fi
# Rust records source paths in panic messages: Cargo's home and the
# standard library's local sources become fixed names, as in
# scripts/build-paykit-android.sh. The crate itself is at a fixed path.
sysroot="$(cd "$src" && rustc --print sysroot)"
rust_commit="$(cd "$src" && rustc -vV | sed -n 's/^commit-hash: //p')"
RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$cargo_home=/cargo"
RUSTFLAGS="$RUSTFLAGS --remap-path-prefix=$sysroot/lib/rustlib/src/rust=/rustc/$rust_commit"
export RUSTFLAGS

[ $# -gt 0 ] || set -- arm64-v8a
triple_of() {
  case "$1" in
    arm64-v8a) echo aarch64-linux-android ;;
    armeabi-v7a) echo armv7-linux-androideabi ;;
    x86_64) echo x86_64-linux-android ;;
    x86) echo i686-linux-android ;;
    *) echo "Unknown ABI $1" >&2; exit 1 ;;
  esac
}
targets=""
triples=""
for abi in "$@"; do
  targets="$targets -t $abi"
  triples="$triples $(triple_of "$abi")"
done

cd "$src"
# Its rust-toolchain.toml names no Android targets.
if command -v rustup >/dev/null 2>&1; then
  # shellcheck disable=SC2086
  rustup target add $triples >/dev/null
fi
# shellcheck disable=SC2086
cargo ndk --platform "$min_sdk" $targets build --release --locked -p react_native_nitro_tor

for abi in "$@"; do
  mkdir -p "$root/native/tor/$abi"
  cp "target/$(triple_of "$abi")/release/libreactnativenitrotor.a" \
    "$root/native/tor/$abi/libreactnativenitrotor.a"
  echo "native/tor/$abi/libreactnativenitrotor.a"
done
