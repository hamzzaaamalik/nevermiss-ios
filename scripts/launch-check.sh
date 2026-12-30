#!/usr/bin/env bash
# Codemagic launch check (codemagic.yaml, after the .ipa is built).
#
# Build 52 crashed at launch on iOS 27. This opens the build on the newest
# iOS simulator and stops the release ONLY if the app really crashes there:
# it started and then closed, or a crash report appeared.
#
# Anything else (no simulator on the Mac, a simulator that won't boot, a
# simulator-only build or install problem) is printed as a warning and the
# check is skipped, so it never holds back a good build.
#
#   exit 0  the app stayed open, or the check couldn't run (warning shown)
#   exit 1  the app crashed at launch
#
# Build 55 lesson: build the Release configuration. Debug's base config is
# Capacitor's debug.xcconfig, so CocoaPods' settings weren't applied there.

set -u
BUNDLE_ID="${BUNDLE_ID:?BUNDLE_ID is not set}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${SIMCHECK_DIR:-/tmp/simcheck}"
WAIT="${SIMCHECK_WAIT:-25}"
mkdir -p "$WORK"
touch "$WORK/started"

UDID=""
MADE=0
RT=""
NAME=""

skip() {
  echo "⚠ Launch check skipped: $1"
  echo "  This doesn't block the release. The real-iPad test on iOS 27 is the check for this build."
  exit 0
}

cleanup() {
  [ -n "$UDID" ] || return 0
  xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
  if [ "$MADE" = 1 ]; then
    xcrun simctl delete "$UDID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# 1. A simulator: newest iOS first, ready-made before new, iPad before iPhone.
xcrun simctl list runtimes -j > "$WORK/runtimes.json" 2>/dev/null || skip "simctl isn't available"
xcrun simctl list devices available -j > "$WORK/devices.json" 2>/dev/null || true
xcrun simctl list devicetypes -j > "$WORK/types.json" 2>/dev/null || true
while read -r MODE ID RT NAME; do
  if [ "$MODE" = "use" ]; then
    UDID="$ID"
    break
  fi
  if [ "$MODE" = "make" ] && UDID=$(xcrun simctl create nm-launch-check "$ID" "$RT" 2>/dev/null) && [ -n "$UDID" ]; then
    MADE=1
    break
  fi
  UDID=""
done < <(python3 "$ROOT/scripts/pick-simulator.py" "$WORK/runtimes.json" "$WORK/devices.json" "$WORK/types.json")
[ -n "$UDID" ] || skip "no iOS simulator on this Mac"
echo "→ $NAME, $RT ($([ "$MADE" = 1 ] && echo new || echo ready-made))"

xcrun simctl boot "$UDID" >/dev/null 2>&1 || true
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || skip "the simulator didn't boot"

# 2. The app for the simulator, in the configuration that ships.
echo "→ Building the app for the simulator (Release)"
if ! (cd "$ROOT/ios/App" && xcodebuild -workspace App.xcworkspace -scheme App \
    -configuration Release -sdk iphonesimulator -destination "id=$UDID" \
    -derivedDataPath "$WORK/dd" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    PROVISIONING_PROFILE_SPECIFIER="" \
    build > "$WORK/build.log" 2>&1); then
  grep -E "error:|BUILD FAILED" "$WORK/build.log" | head -30
  skip "the app didn't build for the simulator (lines above; the device build is fine)"
fi
APP="$WORK/dd/Build/Products/Release-iphonesimulator/App.app"
[ -d "$APP" ] || skip "the simulator build made no App.app"
if ! xcrun simctl install "$UDID" "$APP" > "$WORK/install.log" 2>&1; then
  tail -5 "$WORK/install.log"
  skip "the app didn't install on the simulator"
fi

# 3. Open it and see whether it stays open.
LAUNCH=$(xcrun simctl launch "$UDID" "$BUNDLE_ID" 2>&1)
echo "$LAUNCH" | tail -3
PID=$(printf '%s\n' "$LAUNCH" | sed -nE 's/.*: ([0-9]+)[[:space:]]*$/\1/p' | tail -1)
sleep "$WAIT"
xcrun simctl io "$UDID" screenshot "$WORK/launch.png" >/dev/null 2>&1 || true

running() {
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    return 0
  fi
  xcrun simctl spawn "$UDID" launchctl list 2>/dev/null \
    | awk -v id="UIKitApplication:$BUNDLE_ID" 'index($3, id) == 1 { found = 1 } END { exit !found }'
}

if running; then
  echo "✓ Still running after $WAIT s on $NAME, $RT"
  exit 0
fi

REPORT=$(find "$HOME/Library/Logs/DiagnosticReports" -name 'App-*.ips' -newer "$WORK/started" 2>/dev/null | head -1)
if [ -n "$PID" ] || [ -n "$REPORT" ]; then
  echo "✗ The app opened and then closed on $NAME, $RT"
  if [ -n "$REPORT" ]; then
    head -80 "$REPORT"
  fi
  exit 1
fi
skip "the simulator didn't start the app, and there's no crash report"
