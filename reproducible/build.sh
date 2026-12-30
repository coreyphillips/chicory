#!/bin/sh
# Builds the release APK, unsigned and for arm64, from the checkout it sits in.
# It runs inside the image reproducible/Dockerfile describes: either through
# scripts/build-reproducible-apk.sh, or by a rebuilder that clones the release
# tag into /build/repo and runs `sh reproducible/build.sh` there. The APK is
# android/app/build/outputs/apk/release/app-release-unsigned.apk.
set -eu

cd "$(dirname "$0")/.."
npm ci --no-audit --no-fund
sh scripts/build-paykit-android.sh
# Tor from source, in place of the prebuilt copy react-native-nitro-tor ships.
sh scripts/build-tor-android.sh arm64-v8a

# One Gradle task at a time, on CHICORY_GRADLE_CPUS processors (2 unless set),
# with the Kotlin compiler in Gradle's own process: the build then fits Docker
# Desktop's default 8 GB, where the JavaScript bundle's workers and the native
# compiles otherwise run out of memory together. None of this changes the APK.
cpus="${CHICORY_GRADLE_CPUS:-2}"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=4096"
cd android
taskset -c "0-$((cpus - 1))" ./gradlew --no-daemon --no-build-cache \
  --no-watch-fs --max-workers=1 -Pkotlin.compiler.execution.strategy=in-process \
  :app:assembleRelease -PreactNativeArchitectures=arm64-v8a -PchicoryUnsigned
