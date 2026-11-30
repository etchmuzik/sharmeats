#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/ios-restaurant"
mkdir -p "$out" "$HOME/.expo"
export CI=1 EXPO_OFFLINE=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 SENTRY_DISABLE_AUTO_UPLOAD=true COCOAPODS_DISABLE_STATS=true
export EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54325 EXPO_PUBLIC_SUPABASE_ANON_KEY=ios-fixture-public EXPO_PUBLIC_SENTRY_DSN=''
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"
restaurant_config="$root/apps/restaurant/app.json"
trap 'if [[ -f "$out/original-app-config.json" ]]; then cp "$out/original-app-config.json" "$restaurant_config"; fi' EXIT
# Build the actual bundle ID with the repository's embedded JS and plugins.
# This temporary build configuration makes the loopback fixture reachable and
# disables OTA checks so a shipped bundle cannot replace the one under test.
cp "$restaurant_config" "$out/original-app-config.json"
jq '.expo.updates = {enabled: false} | .expo.ios.infoPlist.NSAppTransportSecurity = {
  NSAllowsLocalNetworking: true, NSExceptionDomains: {"127.0.0.1": {NSExceptionAllowsInsecureHTTPLoads: true}}
}' "$out/original-app-config.json" >"$restaurant_config"
cd "$root/apps/restaurant"
node node_modules/expo/bin/cli prebuild --platform ios --no-install --template ./node_modules/expo/template.tgz
echo 'Installing native dependencies'
(cd ios && pod install) 2>&1 | tee "$out/pod-install.log"
echo 'Building standalone Release for the generic iOS Simulator destination'
node node_modules/expo/bin/cli run:ios --configuration Release --device generic --no-bundler --no-install --output "$out/compiled" 2>&1 | tee "$out/native-build.log"
apps=("$out"/compiled/*.app)
[[ ${#apps[@]} == 1 && -d "${apps[0]}" ]]
/usr/libexec/PlistBuddy -c 'Print :CFBundleSupportedPlatforms:0' "${apps[0]}/Info.plist" | grep -Fx iPhoneSimulator
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${apps[0]}/Info.plist" | grep -Fx eg.sharmeats.restaurant
ditto -c -k --keepParent "${apps[0]}" "$out/restaurant-simulator.zip"
