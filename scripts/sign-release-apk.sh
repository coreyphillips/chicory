#!/bin/sh
# Signs an unsigned release APK from scripts/build-reproducible-apk.sh with the
# release key, then checks it with scripts/check-release-apk.sh. The signature
# is all it adds: apksigner would otherwise re-pad every entry as it signs, and
# a rebuild of the same tag, compared unsigned (README, Rebuilding a release),
# would no longer match. Signed this way, the APK is byte for byte what
# apksigner 34 writes by default; F-Droid's reproducible build docs warn
# about apksigner 35 and later, which re-pad unless told not to.
# Usage: scripts/sign-release-apk.sh <unsigned.apk> <signed.apk>
# The keystore comes from CHICORY_UPLOAD_STORE_FILE, CHICORY_UPLOAD_KEY_ALIAS,
# CHICORY_UPLOAD_STORE_PASSWORD and CHICORY_UPLOAD_KEY_PASSWORD; apksigner
# reads the passwords from the environment, not the command line. Needs the
# Android build tools the app builds with, and a JDK on JAVA_HOME or PATH.
set -eu

if [ $# -ne 2 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <unsigned.apk> <signed.apk>" >&2
  exit 2
fi
unsigned="$1"
signed="$2"
: "${CHICORY_UPLOAD_STORE_FILE:?}" "${CHICORY_UPLOAD_KEY_ALIAS:?}"
: "${CHICORY_UPLOAD_STORE_PASSWORD:?}" "${CHICORY_UPLOAD_KEY_PASSWORD:?}"

root="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
build_tools="$(sed -n 's/.*buildToolsVersion = "\(.*\)".*/\1/p' "$root/android/build.gradle")"
tools="$ANDROID_HOME/build-tools/$build_tools"
# apksigner runs whichever java is first on PATH.
if [ -n "${JAVA_HOME:-}" ]; then
  PATH="$JAVA_HOME/bin:$PATH"
fi

"$tools/apksigner" sign --alignment-preserved true \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true \
  --v4-signing-enabled false \
  --ks "$CHICORY_UPLOAD_STORE_FILE" --ks-key-alias "$CHICORY_UPLOAD_KEY_ALIAS" \
  --ks-pass env:CHICORY_UPLOAD_STORE_PASSWORD \
  --key-pass env:CHICORY_UPLOAD_KEY_PASSWORD \
  --out "$signed" "$unsigned"
"$root/scripts/check-release-apk.sh" "$signed"
