#!/usr/bin/env bash
# Uses only the synthetic cook and completed order from the job's disposable stack.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
private="${RUNNER_TEMP:?}/native-staff-private"
evidence="$RUNNER_TEMP/native-staff-evidence"
mkdir -p "$private" "$evidence"
accounts="$RUNNER_TEMP/native-accounts.json"
orders="$RUNNER_TEMP/native-orders.json"
order_id=$(jq -er '.results[] | select(.locale == "en") | .orderId' "$orders")
jq -e '.url == "http://127.0.0.1:54321/" or .url == "http://localhost:54321/"' "$accounts" >/dev/null
psql -XAtq postgres://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -v target="$order_id" > "$private/expected.json" <<'SQL'
select json_build_object('shortCode',short_code,'totalEgp',total_egp,'orderId',id,'status',status)
  from public.orders where id=:'target'::uuid and status='delivered';
SQL
code=$(jq -er .shortCode "$private/expected.json")
total=$(jq -er '.totalEgp | tonumber | tostring' "$private/expected.json")
adb reverse tcp:54321 tcp:54321
adb install -r -g "$RUNNER_TEMP/native-restaurant.apk"
export MAESTRO_CLI_NO_ANALYTICS=1
# Maestro's command log may render substituted input. Only the post-login receipt
# and order screenshot are copied to the public evidence directory.
cd "$private"
maestro test --test-output-dir "$private/login" --debug-output "$private/login-debug" \
  -e COOK_EMAIL="$(jq -er .users.cook.email "$accounts")" -e COOK_PASSWORD="$(jq -er .users.cook.password "$accounts")" \
  "$root/.maestro/native/restaurant-signin.yaml" >"$private/signin.log" 2>&1 || { echo 'Restaurant native sign-in did not reach the order queue.' >&2; exit 1; }
maestro test --test-output-dir "$private/order" --debug-output "$private/order-debug" \
  -e ORDER_ID="$order_id" -e ORDER_CODE="$code" -e ORDER_TOTAL="$total EGP" \
  "$root/.maestro/native/restaurant-order.yaml"
adb exec-out screencap -p > "$evidence/restaurant-delivered-order.png"
cp "$private/expected.json" "$evidence/verified-order.json"
