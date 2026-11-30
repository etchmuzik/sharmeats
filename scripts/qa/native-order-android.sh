#!/usr/bin/env bash
# Native renderer and taps use the app's local fixture catalog on an emulator.
# The separate handoff workflow uses the authenticated database and real fees.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/native-order"
mkdir -p "$out"
export CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 EXPO_PUBLIC_USE_SUPABASE=false
export MAESTRO_CLI_NO_ANALYTICS=1 NEXT_TELEMETRY_DISABLED=1
# Expo binds --localhost to Node's first resolved address. adb reverse
# connects to the runner's IPv4 loopback, including on dual-stack hosts.
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"
cd "$root/apps/customer"
adb reverse tcp:8081 tcp:8081
node node_modules/expo/bin/cli start --go --android --localhost --no-dev --port 8081 --max-workers 2 >"$out/metro.log" 2>&1 &
metro_pid=$!
finish() {
  local status=$?
  if ((status != 0)); then
    tail -35 "$out/metro.log"
    adb exec-out screencap -p >"$out/final-screen.png" || true
    adb shell uiautomator dump /sdcard/failure.xml >/dev/null && adb pull /sdcard/failure.xml "$out/failure.xml" >/dev/null || true
  fi
  kill "$metro_pid" 2>/dev/null || true
}
trap finish EXIT
ready=false
for ((i=0;i<120;i++)); do
  if ! kill -0 "$metro_pid" 2>/dev/null; then exit 1; fi
  if adb shell pm path host.exp.exponent | grep -q '^package:' && curl -fs --max-time 2 http://127.0.0.1:8081/status | grep -q 'packager-status:running'; then
    ready=true
    break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then echo 'Expo Go and Metro did not become ready on IPv4 loopback.' >&2; exit 1; fi
# A listening Metro does not prove it can resolve the app's native modules.
# Compile the same bundle Expo Go receives before measuring any UI timeout.
bundle=$(curl -fsS -H 'Expo-Platform: android' -H 'Accept: application/expo+json' http://127.0.0.1:8081/ | jq -er '.launchAsset.url')
case "$bundle" in http://localhost:8081/*|http://127.0.0.1:8081/*) ;; *) echo 'Unexpected Android bundle origin.' >&2; exit 1 ;; esac
curl --ipv4 -fsS --max-time 240 "$bundle" -o /dev/null
cd "$out"
maestro test --test-output-dir="$out/en" --debug-output "$out/maestro-en" -e LANGUAGE=English -e CART_TITLE='Your order' -e QUOTED_BUTTON='Add to cart.*225.*' \
  -e SCREEN=english-cart "$root/.maestro/native/customize-pizza.yaml"
maestro test --test-output-dir="$out/ar" --debug-output "$out/maestro-ar" -e LANGUAGE=العربية -e CART_TITLE=طلبك -e QUOTED_BUTTON='أضف إلى السلة.*(٢٢٥|225).*' \
  -e SCREEN=arabic-cart "$root/.maestro/native/customize-pizza.yaml"
