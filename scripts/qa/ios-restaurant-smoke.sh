#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/ios-restaurant"
# Expo 57 caches its devicectl probe before creating this directory on a
# fresh runner. Create the CLI's default settings directory without logging in.
mkdir -p "$out" "$HOME/.expo"
export CI=1 EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 MAESTRO_CLI_NO_ANALYTICS=1
export EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54325 EXPO_PUBLIC_SUPABASE_ANON_KEY=ios-fixture-public
export SENTRY_DISABLE_AUTO_UPLOAD=true COCOAPODS_DISABLE_STATS=true
export EXPO_PUBLIC_SENTRY_DSN='' NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"
export IOS_SMOKE_PASSWORD="Kitchen$(openssl rand -hex 12)"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then printf '::add-mask::%s\n' "$IOS_SMOKE_PASSWORD"; fi
node "$root/scripts/qa/ios-restaurant-fixture.mjs" >"$out/fixture.log" 2>&1 &
fixture_pid=$!
restaurant_config="$root/apps/restaurant/app.json"
sim=''
finish() {
  local status=$?
  if ((status != 0)); then
    if [[ -n "$sim" ]]; then xcrun simctl io "$sim" screenshot "$out/failure.png" || true; fi
    if [[ -f "$out/native-build.log" ]]; then tail -70 "$out/native-build.log"; fi
    cat "$out/fixture.log"
  fi
  if [[ -e "$out/original-app-config.json" ]]; then cp "$out/original-app-config.json" "$restaurant_config"; fi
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
# Build the actual bundle ID with the repository's embedded JS and plugins.
# This temporary build configuration makes the loopback fixture reachable and
# disables OTA checks so a shipped bundle cannot replace the one under test.
cp "$restaurant_config" "$out/original-app-config.json"
jq '.expo.updates = {enabled: false} | .expo.ios.infoPlist.NSAppTransportSecurity = {
  NSAllowsLocalNetworking: true, NSExceptionDomains: {"127.0.0.1": {NSExceptionAllowsInsecureHTTPLoads: true}}
}' "$out/original-app-config.json" >"$restaurant_config"
cd "$root/apps/restaurant"
node node_modules/expo/bin/cli prebuild --platform ios --no-install --template ./node_modules/expo/template.tgz
(cd ios && pod install) >"$out/native-build.log" 2>&1
node node_modules/expo/bin/cli run:ios --configuration Release --device "$sim" --no-bundler --no-install >>"$out/native-build.log" 2>&1
cd "$out"
maestro --device "$sim" test --test-output-dir="$out/signin" -e IOS_SMOKE_PASSWORD="$IOS_SMOKE_PASSWORD" "$root/.maestro/native/ios-restaurant/signin.yaml"
xcrun simctl terminate "$sim" eg.sharmeats.restaurant
curl -fsS -X POST http://127.0.0.1:54325/fixture/cold-start >/dev/null
xcrun simctl openurl "$sim" 'sharmeatsrestaurant://order/1c5b3856-5b76-4224-8c01-5ed4a0c3ec9a'
maestro --device "$sim" test --test-output-dir="$out/detail" "$root/.maestro/native/ios-restaurant/cold-order.yaml"
curl -fsS http://127.0.0.1:54325/fixture/evidence | jq --arg simulator "$sim" '. + {simulator: $sim}' >"$out/evidence.json"
cat "$out/evidence.json"
