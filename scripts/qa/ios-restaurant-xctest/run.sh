#!/usr/bin/env bash
# Invoke on a disposable hosted simulator after installing the cached Release app
# and starting the existing ios-restaurant-fixture.mjs.
set -euo pipefail
umask 077
sim=${1:?iOS simulator UDID}
out=${2:?evidence directory}
: "${IOS_SMOKE_PASSWORD:?fixture password must already be exported}"
root=$(cd "$(dirname "$0")" && pwd)
private=$(mktemp -d "${RUNNER_TEMP:?}/restaurant-xcui.XXXXXX")
trap 'rm -rf -- "$private"' EXIT
mkdir -p "$out"
fixture=http://127.0.0.1:54325
xcrun simctl get_app_container "$sim" eg.sharmeats.restaurant app >/dev/null
curl -sS "$fixture/fixture/evidence" | jq -e '.passwordSignIns == 0' >/dev/null
if ! xcodebuild -quiet build-for-testing -project "$root/RestaurantAudit.xcodeproj" \
  -scheme RestaurantAudit -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$private/build" >"$private/build.log" 2>&1; then
  echo 'Failed to compile the independent XCTest driver.' >&2
  exit 1
fi
runners=("$private"/build/Build/Products/*.xctestrun)
[[ ${#runners[@]} == 1 && -f "${runners[0]}" ]]

run_test() {
  local method=$1 screenshot=$2 result="$private/$1.xcresult" attachments="$private/$1-attachments"
  # XCUI typing events, system captures, and private XCTest diagnostics stay on the worker.
  if ! TEST_RUNNER_IOS_SMOKE_PASSWORD="$IOS_SMOKE_PASSWORD" xcodebuild -quiet test-without-building \
    -xctestrun "${runners[0]}" -destination "platform=iOS Simulator,id=$sim" \
    -parallel-testing-enabled NO -only-testing:"RestaurantAudit/RestaurantAudit/$method" \
    -resultBundlePath "$result" >"$private/$method.log" 2>&1; then
    echo "Apple UI test failed at $method." >&2
    return 1
  fi
  xcrun xcresulttool get test-results summary --path "$result" | jq -e \
    '.result == "Passed" and .passedTests == 1 and .failedTests == 0' >/dev/null
  xcrun xcresulttool export attachments --path "$result" --output-path "$attachments" > /dev/null
  python3 "$root/export-screen.py" "$attachments" "$screenshot" "$out"
}
run_test testFixtureSignIn signed-in-kitchen
curl --retry 3 --retry-all-errors -fsS -X POST "$fixture/fixture/cold-start" >/dev/null
run_test testColdOrder restored-cold-order
curl -fsS "$fixture/fixture/evidence" | jq -e --arg sim "$sim" \
  'select(.passwordSignIns == 1 and .coldOrderReads > 0) + {simulator: $sim, uiDriver: "XCTest"}' >"$out/evidence.json"
