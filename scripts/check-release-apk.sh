#!/bin/sh
# Checks an APK before it is published on a GitHub release, which the other
# Android stores take it from too (#162). It must be Chicory's application id,
# signed by the release key alone, with APK Signature Scheme v2 and v3, and its
# signing block must hold nothing but those signatures and padding. It must
# carry no Google Play services, ML Kit, Firebase or Google data transport code.
# Check the merged APK for legacy storage permissions contributed by libraries.
# Usage: scripts/check-release-apk.sh path/to/chicory-X.Y.Z-arm64.apk
# Needs the Android build tools the app builds with, a JDK on JAVA_HOME or PATH,
# and Node.
set -eu

# The release key (the Play upload key). The README gives the same digest
# under "Verifying a download".
release_cert=280440ee8ed092330a44b644baab0ae5a6590d524b1751779530043985d247fd
# The public test key in android/app/debug.keystore, which signed every APK up
# to 0.7.24 and still signs builds made with -PchicoryTestKey.
test_cert=fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c

if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <apk>" >&2
  exit 2
fi
apk="$1"

root="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
build_tools="$(sed -n 's/.*buildToolsVersion = "\(.*\)".*/\1/p' "$root/android/build.gradle")"
tools="$ANDROID_HOME/build-tools/$build_tools"
# apksigner runs whichever java is first on PATH.
if [ -n "${JAVA_HOME:-}" ]; then
  PATH="$JAVA_HOME/bin:$PATH"
fi

failed=0
fail() { echo "FAIL: $*"; failed=1; }
pass() { echo "ok:   $*"; }

badging="$("$tools/aapt2" dump badging "$apk" | sed -n '1p')"
package="$(echo "$badging" | sed -n "s/^package: name='\([^']*\)'.*/\1/p")"
version_code="$(echo "$badging" | sed -n "s/.* versionCode='\([^']*\)'.*/\1/p")"
version_name="$(echo "$badging" | sed -n "s/.* versionName='\([^']*\)'.*/\1/p")"
echo "$apk: $package $version_name (versionCode $version_code)"
if [ "$package" = "com.chicory" ]; then
  pass "application id com.chicory"
else
  fail "application id is '$package', not com.chicory"
fi

permissions="$("$tools/aapt2" dump permissions "$apk")"
for permission in READ_EXTERNAL_STORAGE WRITE_EXTERNAL_STORAGE; do
  if printf '%s\n' "$permissions" | grep -Fq "name='android.permission.$permission'"; then
    fail "declares android.permission.$permission"
  else
    pass "no android.permission.$permission"
  fi
done

if ! signing="$("$tools/apksigner" verify --verbose --print-certs "$apk" 2>&1)"; then
  echo "$signing"
  fail "apksigner does not verify the APK"
  exit 1
fi

scheme() {
  echo "$signing" | sed -n "s/^Verified using $1 scheme ([^)]*): \(.*\)$/\1/p"
}
for expected in "v1 false" "v2 true" "v3 true"; do
  set -- $expected
  actual="$(scheme "$1")"
  if [ "$actual" = "$2" ]; then
    pass "$1 signature $2"
  else
    fail "$1 signature is '$actual', expected $2"
  fi
done

signers="$(echo "$signing" | sed -n 's/^Number of signers: //p')"
if [ "$signers" = "1" ]; then
  pass "one signer"
else
  fail "$signers signers, expected 1"
fi

# Every certificate apksigner prints, whatever the scheme, must be the release key.
digests="$(echo "$signing" | sed -n 's/.*certificate SHA-256 digest: //p' | sort -u)"
if [ "$digests" = "$release_cert" ]; then
  pass "signed by the release key ($release_cert)"
elif [ "$digests" = "$test_cert" ]; then
  fail "signed by the public test key ($test_cert); build with the release key"
else
  fail "signed by $(echo "$digests" | tr '\n' ' '), expected $release_cert"
fi

# The APK signing block sits just before the ZIP central directory. List the id
# and length of every entry in it: apksigner checks the signatures but says
# nothing about other entries, such as the encrypted dependency list the
# Android Gradle Plugin adds unless dependenciesInfo turns it off.
entries="$(node - "$apk" <<'EOF'
const fs = require('fs');
const apk = fs.readFileSync(process.argv[2]);
let eocd = -1;
for (let i = apk.length - 22; i >= Math.max(0, apk.length - 65557); i--) {
  if (apk.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
if (eocd < 0) { console.log('error no-end-of-central-directory'); process.exit(); }
const centralDirectory = apk.readUInt32LE(eocd + 16);
if (apk.toString('latin1', centralDirectory - 16, centralDirectory) !== 'APK Sig Block 42') {
  console.log('error no-signing-block');
  process.exit();
}
const size = Number(apk.readBigUInt64LE(centralDirectory - 24));
const end = centralDirectory - 24;
for (let at = centralDirectory - size; at < end; ) {
  const length = Number(apk.readBigUInt64LE(at));
  const id = apk.readUInt32LE(at + 8);
  console.log(`0x${id.toString(16).padStart(8, '0')} ${length - 4}`);
  at += 8 + length;
}
EOF
)"
unexpected=0
while read -r id length; do
  case "$id" in
    0x7109871a|0xf05368c0|0x1b93ad61|0x42726577) ;; # v2, v3, v3.1, padding
    0x504b4453) fail "signing block holds the encrypted dependency list ($length bytes)"; unexpected=1 ;;
    error) fail "cannot read the signing block: $length"; unexpected=1 ;;
    *) fail "signing block holds an unknown entry $id ($length bytes)"; unexpected=1 ;;
  esac
done <<EOF
$entries
EOF
if [ "$unexpected" -eq 0 ]; then
  pass "signing block holds only signatures and padding"
fi

# No Google Play services, ML Kit, Firebase or Google data transport classes in
# any dex (#162), counted from each dex's class definitions, and no ML Kit
# decoder library.
google='com/google/android/gms com/google/mlkit com/google/android/datatransport com/google/firebase'
classes=""
for dex in $(unzip -Z1 "$apk" | grep -E '^classes[0-9]*\.dex$'); do
  classes="$classes$(unzip -p "$apk" "$dex" | node -e '
const dex = require("fs").readFileSync(0);
const u32 = (at) => dex.readUInt32LE(at);
const descriptor = (type) => {
  let at = u32(u32(0x3c) + 4 * u32(u32(0x44) + 4 * type));
  while (dex[at++] & 0x80);
  return dex.toString("latin1", at, dex.indexOf(0, at));
};
for (let i = 0, defs = u32(0x64); i < u32(0x60); i++) console.log(descriptor(u32(defs + 32 * i)));
')
"
done
for prefix in $google; do
  count="$(echo "$classes" | grep -c "^L$prefix/" || true)"
  if [ "$count" -eq 0 ]; then
    pass "no $prefix classes"
  else
    fail "$count $prefix classes in the dex"
  fi
done
if unzip -Z1 "$apk" | grep -q 'libbarhopper'; then
  fail "ML Kit's decoder library ($(unzip -Z1 "$apk" | grep libbarhopper | tr '\n' ' '))"
else
  pass "no ML Kit decoder library"
fi

if [ "$failed" -ne 0 ]; then
  echo "Not fit to publish."
  exit 1
fi
echo "Fit to publish."
