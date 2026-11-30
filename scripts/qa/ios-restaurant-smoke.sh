#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/ios-restaurant"
mkdir -p "$out"
export MAESTRO_CLI_NO_ANALYTICS=1
export IOS_SMOKE_PASSWORD="Kitchen$(openssl rand -hex 12)"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then printf '::add-mask::%s\n' "$IOS_SMOKE_PASSWORD"; fi
node "$root/scripts/qa/ios-restaurant-fixture.mjs" >"$out/fixture.log" 2>&1 &
fixture_pid=$!
sim=''
finish() {
  local status=$?
  if ((status != 0)); then
    curl -sS --max-time 4 http://127.0.0.1:54325/fixture/evidence >"$out/transport-evidence.json" || true
    cat "$out/fixture.log"
  fi
  kill "$fixture_pid" 2>/dev/null || true
}
trap finish EXIT
curl -fsS --retry-connrefused --retry 5 http://127.0.0.1:54325/fixture/health >/dev/null

# The hosted runner is fresh. Select one of its existing iPhones so we only
# use an installed runtime. Prefer the newest compatible iOS runtime.
sim=$(xcrun simctl list -j devices available | jq -er '
  [.devices | to_entries[] | select(.key | contains("SimRuntime.iOS-"))
   | {version: (.key | split("iOS-")[1] | split("-") | map(tonumber)), devices: .value}]
  | sort_by(.version) | reverse | [.[].devices[] | select(.isAvailable and (.name | startswith("iPhone")))] | first.udid')
xcrun simctl bootstatus "$sim" -b
mkdir -p "$out/install"
ditto -x -k "$out/restaurant-simulator.zip" "$out/install"
apps=("$out"/install/*.app)
[[ ${#apps[@]} == 1 && -d "${apps[0]}" ]]
echo 'Installing the standalone restaurant app on the booted iPhone'
xcrun simctl install "$sim" "${apps[0]}"
xcrun simctl launch "$sim" eg.sharmeats.restaurant
cd "$out"
if ! maestro --device "$sim" test --test-output-dir="$out/signin" -e IOS_SMOKE_PASSWORD="$IOS_SMOKE_PASSWORD" "$root/.maestro/native/ios-restaurant/signin.yaml"; then
  # Never submit another login after the fixture has accepted one. A single
  # alternate native keyboard path runs only after an unsubmitted form.
  curl -sS http://127.0.0.1:54325/fixture/evidence | jq -e '.passwordSignIns == 0' >/dev/null
  echo 'No authorized login reached the fixture. Trying keyboard submission once from a fresh form.'
  xcrun simctl terminate "$sim" eg.sharmeats.restaurant
  xcrun simctl launch "$sim" eg.sharmeats.restaurant
  maestro --device "$sim" test --test-output-dir="$out/keyboard-signin" -e IOS_SMOKE_PASSWORD="$IOS_SMOKE_PASSWORD" "$root/.maestro/native/ios-restaurant/signin-email-first.yaml"
fi
# Save only the known authenticated screen. Do not publish credential-entry debug captures.
xcrun simctl io "$sim" screenshot "$out/signed-in-kitchen.png"
xcrun simctl terminate "$sim" eg.sharmeats.restaurant
curl -fsS -X POST http://127.0.0.1:54325/fixture/cold-start >/dev/null
xcrun simctl openurl "$sim" 'sharmeatsrestaurant://order/1c5b3856-5b76-4224-8c01-5ed4a0c3ec9a'
maestro --device "$sim" test --test-output-dir="$out/detail" "$root/.maestro/native/ios-restaurant/cold-order.yaml"
curl -fsS http://127.0.0.1:54325/fixture/evidence | jq --arg simulator "$sim" '. + {simulator: $sim}' >"$out/evidence.json"
xcrun simctl io "$sim" screenshot "$out/restored-cold-order.png"
cat "$out/evidence.json"
