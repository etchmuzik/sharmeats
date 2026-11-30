#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/ios-restaurant"
mkdir -p "$out"
export CI=1 EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 MAESTRO_CLI_NO_ANALYTICS=1
export EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54325 EXPO_PUBLIC_SUPABASE_ANON_KEY=ios-fixture-public
export EXPO_PUBLIC_SENTRY_DSN='' NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"
export IOS_SMOKE_PASSWORD="Kitchen$(openssl rand -hex 12)"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then printf '::add-mask::%s\n' "$IOS_SMOKE_PASSWORD"; fi
node "$root/scripts/qa/ios-restaurant-fixture.mjs" >"$out/fixture.log" 2>&1 &
fixture_pid=$!
metro_pid=''
sim=''
finish() {
  local status=$?
  if ((status != 0)); then
    if [[ -n "$sim" ]]; then xcrun simctl io "$sim" screenshot "$out/failure.png" || true; fi
    if [[ -e "$out/metro.log" ]]; then tail -35 "$out/metro.log"; fi
    cat "$out/fixture.log"
  fi
  if [[ -n "$metro_pid" ]]; then kill "$metro_pid" 2>/dev/null || true; fi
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
xcrun simctl install "$sim" "${IOS_EXPO_GO_APP:?}"
cd "$root/apps/restaurant"
node node_modules/expo/bin/cli start --go --localhost --no-dev --port 8465 --max-workers 2 >"$out/metro.log" 2>&1 &
metro_pid=$!
for ((i=0; i<90; i++)); do
  kill -0 "$metro_pid"
  if curl -fs --max-time 2 http://127.0.0.1:8465/status | grep -q 'packager-status:running'; then break; fi
  sleep 2
done
bundle=$(curl -fsS -H 'Expo-Platform: ios' -H 'Accept: application/expo+json' http://127.0.0.1:8465/ | jq -er '.launchAsset.url')
case "$bundle" in http://127.0.0.1:8465/*|http://localhost:8465/*) ;; *) echo 'Unexpected iOS bundle origin' >&2; exit 1;; esac
curl --ipv4 -fsS --max-time 300 "$bundle" -o /dev/null
cd "$out"
xcrun simctl openurl "$sim" 'exp://127.0.0.1:8465/--/signin'
maestro --device "$sim" test --test-output-dir="$out/signin" -e IOS_SMOKE_PASSWORD="$IOS_SMOKE_PASSWORD" "$root/.maestro/native/ios-restaurant/signin.yaml"
xcrun simctl terminate "$sim" host.exp.Exponent
curl -fsS -X POST http://127.0.0.1:54325/fixture/cold-start >/dev/null
xcrun simctl openurl "$sim" 'exp://127.0.0.1:8465/--/order/1c5b3856-5b76-4224-8c01-5ed4a0c3ec9a'
maestro --device "$sim" test --test-output-dir="$out/detail" "$root/.maestro/native/ios-restaurant/cold-order.yaml"
curl -fsS http://127.0.0.1:54325/fixture/evidence | jq --arg simulator "$sim" '. + {simulator: $sim}' >"$out/evidence.json"
cat "$out/evidence.json"
