#!/usr/bin/env bash
set -euo pipefail
role=${1:?}
case "$role" in customer) scheme=sharmeats;; driver) scheme=sharmeatsdriver;; *) exit 2;; esac
app_id="eg.sharmeats.$role"
root=$(pwd)
out="$RUNNER_TEMP/native-notification-evidence"
mkdir -p "$out"
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$RUNNER_TEMP/native-notification-private" >/dev/null 2>&1 &
fixture_pid=$!
finish() {
  local status=$?
  kill "$fixture_pid" 2>/dev/null || true
  if ((status)); then
    adb exec-out screencap -p > "$out/failure.png" || true
    # Extract native exception classes and known map startup errors without recording session data.
    adb logcat -d -b crash | sed -nE 's/.*(FATAL EXCEPTION: [a-zA-Z0-9._-]+).*/\1/p; s/.*(java\.[a-zA-Z0-9.]+Exception):.*/\1/p; /API key not found/s/.*/Google Maps API key not found/p' | tail -20 || true
    if adb shell pidof -s "$app_id" >/dev/null; then echo 'App process present at failure'; else echo 'App process stopped at failure'; fi
    adb shell uiautomator dump /sdcard/notification-failure.xml >/dev/null && adb pull /sdcard/notification-failure.xml "$out/failure.xml" >/dev/null || true
  fi
}
trap finish EXIT
restore_fixture_connections() {
  # Maestro may reconnect the emulator transport between flows; adb reverse is connection-scoped.
  timeout 30 adb wait-for-device
  adb reverse tcp:54321 tcp:54321
  adb reverse tcp:8765 tcp:8765
}
restore_fixture_connections
adb install -r "apps/$role/android/app/build/outputs/apk/release/app-release.apk"
adb shell pm grant "$app_id" android.permission.POST_NOTIFICATIONS
export MAESTRO_CLI_NO_ANALYTICS=1
cd "$out"
for mode in cold background; do
  restore_fixture_connections
  open_fixture() {
    maestro test --test-output-dir="$RUNNER_TEMP/maestro-open-$mode" -e APP_ID="$app_id" \
      -e FIXTURE_URL="$scheme://native-notification-fixture" -e POST="Post $mode" "$root/.maestro/native/open-notification.yaml"
  }
  if ! open_fixture; then
    # The emulator launcher may stop responding during boot. Recover only that
    # Android system dialog before posting anything; app failures still fail.
    adb shell uiautomator dump /sdcard/launcher-state.xml >/dev/null
    launcher_state=$(adb shell cat /sdcard/launcher-state.xml)
    if [[ "$launcher_state" != *"Pixel Launcher isn't responding"* ]]; then exit 1; fi
    maestro test --test-output-dir="$RUNNER_TEMP/maestro-launcher-$mode" -e APP_ID="$app_id" \
      "$root/.maestro/native/dismiss-launcher-anr.yaml"
    restore_fixture_connections
    open_fixture
  fi
  maestro test --test-output-dir="$RUNNER_TEMP/maestro-post-$mode" -e APP_ID="$app_id" \
    -e POST="Post $mode" -e POSTED="Posted $mode" "$root/.maestro/native/post-notification.yaml"
  app_pid=$(adb shell pidof -s "$app_id" | tr -d '\r')
  test -n "$app_pid"
  adb shell input keyevent KEYCODE_HOME
  if [[ "$mode" == cold ]]; then
    for retry in {1..15}; do
      adb shell am kill "$app_id"
      if ! adb shell pidof -s "$app_id" >/dev/null; then break; fi
      sleep 1
    done
    if adb shell pidof -s "$app_id" >/dev/null; then echo 'App process remained alive before cold tap' >&2; exit 1; fi
  fi
  # Home animation may finish after input keyevent returns, collapsing a shade opened too early.
  for retry in {1..12}; do
    if adb shell dumpsys window | grep -E "mCurrentFocus=.*(launcher|Launcher)" >/dev/null; then break; fi
    sleep 1
  done
  restore_fixture_connections
  adb shell cmd statusbar expand-notifications
  expected=$(python3 -c 'import json,re,sys; print(".*"+re.escape(json.load(open(sys.argv[1]))[sys.argv[2]])+".*")' "$RUNNER_TEMP/native-notification-expected.json" "$mode")
  maestro test --test-output-dir="$out/$mode" -e APP_ID="$app_id" -e TITLE="Sharm Eats $mode" -e MODE="$mode" \
    -e EXPECTED="$expected" "$root/.maestro/native/tap-notification.yaml"
  if [[ "$role" == driver && "$mode" == background ]]; then
    adb shell uiautomator dump /sdcard/driver-paid-receipt.xml >/dev/null
    adb pull /sdcard/driver-paid-receipt.xml "$out/driver-paid-receipt.xml" >/dev/null
    python3 - "$out/driver-paid-receipt.xml" "$RUNNER_TEMP/native-notification-expected.json" <<'PYCODE'
import json, sys, xml.etree.ElementTree as ET
with open(sys.argv[2]) as handle:
    expected = json.load(handle)["paidCash"]
labels = {node.get("text", "") for node in ET.parse(sys.argv[1]).iter("node")}
assert expected in labels and not any(label.startswith("Collect ") for label in labels), "The assigned paid job must show its recorded cash amount"
PYCODE
  fi
  new_pid=$(adb shell pidof -s "$app_id" | tr -d '\r')
  test -n "$new_pid"
  if [[ "$mode" == cold ]]; then test "$app_pid" != "$new_pid"; else test "$app_pid" = "$new_pid"; fi
  jq --arg mode "$mode" '{role, orderId, lifecycle: $mode, verifiedContent: .[$mode]}' \
    "$RUNNER_TEMP/native-notification-expected.json" > "$out/$mode-accepted.json"
  echo "PASS $role $mode OS notification tap, verified destination and app process identity"
done
cp "$RUNNER_TEMP/native-notification-expected.json" "$out/accepted-destinations.json"
