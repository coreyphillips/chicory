#!/bin/sh
# Captures the store listing's phone screenshots from the Store entry
# (native-tests/Store.tsx) on a connected Android emulator or phone, into
# fastlane/metadata/android/en-US/images/phoneScreenshots as 01.png, 02.png
# and so on, in the entry's order. Build and install the entry first, as the
# gallery is built (docs/DEVELOPMENT.md, State gallery). It replaces com.chicory, so use an
# emulator:
#
#   cd android && ENTRY_FILE=native-tests/Store.tsx ./gradlew :app:assembleRelease \
#     -PchicoryTestKey -PreactNativeArchitectures=arm64-v8a
#   adb install -r app/build/outputs/apk/release/app-release.apk
#
# While it runs, the status bar is in demo mode: 12:00, a full battery, full
# Wi-Fi, no mobile signal and no notifications.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/fastlane/metadata/android/en-US/images/phoneScreenshots"
adb="${ADB:-adb}"

demo() {
  "$adb" shell am broadcast -a com.android.systemui.demo -e command "$@" >/dev/null
}
"$adb" shell settings put global sysui_demo_allowed 1
demo enter
trap 'demo exit' EXIT
demo clock -e hhmm 1200
demo battery -e level 100 -e plugged false
demo network -e wifi show -e level 4
demo network -e mobile hide
demo notifications -e visible false

mkdir -p "$out"
rm -f "$out"/*.png
"$adb" logcat -c
"$adb" shell am force-stop com.chicory
"$adb" shell monkey -p com.chicory -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1

# Each STORE line is logged once, as its state holds still for a few seconds.
handled=0
shots=0
deadline=$(( $(date +%s) + 300 ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  lines="$("$adb" logcat -d -v raw -s ReactNativeJS:I | grep -E '^STORE ' || true)"
  seen=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    seen=$((seen + 1))
    [ "$seen" -gt "$handled" ] || continue
    handled=$seen
    case "$line" in
      'STORE COMPLETE')
        echo "$shots screenshots in $out"
        exit 0
        ;;
      'STORE MISSING '*) echo "$line" >&2 ;;
      *)
        shots=$((shots + 1))
        file="$(printf '%02d' "$shots").png"
        "$adb" exec-out screencap -p > "$out/$file"
        echo "$file: $(echo "$line" | cut -d' ' -f3-)"
        ;;
    esac
  done <<LINES
$lines
LINES
  sleep 0.5
done
echo "No STORE COMPLETE within five minutes." >&2
exit 1
