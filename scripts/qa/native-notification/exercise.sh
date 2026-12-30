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
capture_destination() {
  # A Maestro screenshot can be empty after the UI assertion succeeds.
  # Retry only the evidence capture, never a tap or a lifecycle assertion.
  local dest="$1" attempt
  for attempt in 1 2 3; do
    if timeout 15 adb exec-out screencap -p > "$dest.part" &&
      python3 - "$dest.part" <<'PYCODE'
import pathlib, sys
data = pathlib.Path(sys.argv[1]).read_bytes()
sys.exit(0 if len(data) > 45 and data.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')
         and data.endswith(b'\x00\x00\x00\x00IEND\xaeB\x60\x82') else 1)
PYCODE
    then
      mv "$dest.part" "$dest"
      return 0
    fi
    echo "Incomplete notification screenshot on attempt $attempt" >&2
    sleep 1
  done
  return 1
}
restore_fixture_connections
adb install -r "apps/$role/android/app/build/outputs/apk/release/app-release.apk"
adb shell pm grant "$app_id" android.permission.POST_NOTIFICATIONS
export MAESTRO_CLI_NO_ANALYTICS=1
cd "$out"
for mode in cold background; do
  restore_fixture_connections
  bash "$root/scripts/qa/open-android-test-screen.sh" "$app_id" "$scheme://native-notification-fixture" \
    "Post $mode" "$RUNNER_TEMP/maestro-open-$mode"
  restore_fixture_connections
  maestro test --test-output-dir="$RUNNER_TEMP/maestro-post-$mode" -e APP_ID="$app_id" \
    -e POST="Post $mode" -e POSTED="Posted $mode" "$root/.maestro/native/post-notification.yaml"
  # Maestro may briefly disconnect ADB during teardown, even after a passing flow.
  restore_fixture_connections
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
  restore_fixture_connections
  capture_destination "$out/$mode/$mode-notification-destination.png"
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
