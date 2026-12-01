#!/bin/sh
# Builds Chicory's release APK, unsigned, in the pinned Linux x86_64 image
# (reproducible/Dockerfile), from a clean clone of a tag or commit on GitHub,
# and writes it to <out-dir>/chicory-<rev>-arm64-unsigned.apk. The key never
# enters the container: sign the APK afterwards (README, Rebuilding a release).
# Usage: scripts/build-reproducible-apk.sh <tag or commit> [out-dir]
# Needs Docker. On Apple silicon the image runs under emulation, and a build
# takes about half an hour.
set -eu

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "Usage: $0 <tag or commit> [out-dir]" >&2
  exit 2
fi
rev="$1"
out="${2:-.}"
root="$(cd "$(dirname "$0")/.." && pwd)"
toolchain="$(sed -n 's/^channel = "\(.*\)"$/\1/p' \
  "$root/native/paykit-lookup/rust-toolchain.toml")"

docker build --platform linux/amd64 --build-arg "RUST_TOOLCHAIN=$toolchain" \
  -t chicory-reproducible "$root/reproducible" >&2

mkdir -p "$out"
apk="$out/chicory-$rev-arm64-unsigned.apk"
# Gradle's and Cargo's download caches live in volumes, so a second build
# fetches less; they hold downloads only, which do not change the APK. The
# APK comes back on standard output, and the build's own output goes to
# standard error.
docker run --rm --platform linux/amd64 \
  -v chicory-reproducible-gradle:/build/.gradle \
  -v chicory-reproducible-cargo:/build/.cargo/registry \
  -e CHICORY_GRADLE_CPUS \
  chicory-reproducible sh -c '
    set -eu
    git clone -q https://github.com/coreyphillips/chicory /build/repo
    cd /build/repo
    git checkout -q "$1"
    sh reproducible/build.sh >&2
    cat android/app/build/outputs/apk/release/app-release-unsigned.apk
  ' sh "$rev" > "$apk.part"
mv "$apk.part" "$apk"
echo "$apk"
