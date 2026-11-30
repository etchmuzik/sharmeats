#!/usr/bin/env bash
# Native renderer and taps use the app's local fixture catalog on an emulator.
# The separate handoff workflow uses the authenticated database and real fees.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/native-order"
mkdir -p "$out"
export CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 EXPO_PUBLIC_USE_SUPABASE=false
export MAESTRO_CLI_NO_ANALYTICS=1 NEXT_TELEMETRY_DISABLED=1
cd "$root/apps/customer"
adb reverse tcp:8081 tcp:8081
node node_modules/expo/bin/cli start --go --android --localhost --port 8081 --max-workers 2 >"$out/metro.log" 2>&1 &
metro_pid=$!
trap 'kill "$metro_pid" 2>/dev/null || true' EXIT
for ((i=0;i<120;i++)); do
  if ! kill -0 "$metro_pid" 2>/dev/null; then tail -25 "$out/metro.log"; exit 1; fi
  if adb shell pm path host.exp.exponent | grep -q '^package:' && curl -fsS http://127.0.0.1:8081/status | grep -q 'packager-status:running'; then break; fi
  sleep 2
done
adb shell pm path host.exp.exponent | grep -q '^package:'
cd "$out"
maestro test -e LANGUAGE=English -e CART_TITLE='Your order' -e QUOTED_BUTTON='Add to cart.*225.*' \
  -e SCREEN=english-cart "$root/.maestro/native/customize-pizza.yaml"
maestro test -e LANGUAGE=العربية -e CART_TITLE=طلبك -e QUOTED_BUTTON='أضف إلى السلة.*(٢٢٥|225).*' \
  -e SCREEN=arabic-cart "$root/.maestro/native/customize-pizza.yaml"
