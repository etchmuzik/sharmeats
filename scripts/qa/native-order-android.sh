#!/usr/bin/env bash
# Native renderer and taps use the app's local fixture catalog on an emulator.
# The separate handoff workflow uses the authenticated database and real fees.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="${RUNNER_TEMP:?}/native-order"
mkdir -p "$out"
export MAESTRO_CLI_NO_ANALYTICS=1 NEXT_TELEMETRY_DISABLED=1
# The release APK includes the app's own native modules and embedded bundle.
# No Metro server, Expo Go account, update server or managed backend is needed.
capture_failure() {
  local status=$?
  if ((status != 0)); then
    adb exec-out screencap -p >"$out/final-screen.png" || true
    adb shell uiautomator dump /sdcard/failure.xml >/dev/null && adb pull /sdcard/failure.xml "$out/failure.xml" >/dev/null || true
    adb logcat -d -t 2500 -s ReactNativeJS ReactNative ExpoUpdates AndroidRuntime >"$out/device.log" || true
  fi
}
trap capture_failure EXIT
adb install -r "${RUNNER_TEMP}/native-customer.apk"
cd "$out"
maestro test --test-output-dir="$out/en" --debug-output "$out/maestro-en" -e LANGUAGE=English -e CART_TITLE='Your order' -e QUOTED_BUTTON='Add to cart.*225.*' \
  -e CHECKOUT_PRICE='Checkout.*225.*' -e CLEAR_CART=Clear -e EMPTY_CART='Your cart is empty' \
  -e LEFT_TAB=Home -e SECOND_TAB=Browse -e FOURTH_TAB=Orders -e RIGHT_TAB=Profile \
  -e SCREEN=english-cart "$root/.maestro/native/customize-pizza.yaml"
maestro test --test-output-dir="$out/ar" --debug-output "$out/maestro-ar" -e LANGUAGE=العربية -e CART_TITLE=طلبك -e QUOTED_BUTTON='أضف إلى السلة.*(٢٢٥|225).*' \
  -e CHECKOUT_PRICE='إتمام الطلب.*(٢٢٥|225).*' -e CLEAR_CART=مسح -e EMPTY_CART='سلتك فاضية' \
  -e LEFT_TAB=الحساب -e SECOND_TAB=الطلبات -e FOURTH_TAB=تصفّح -e RIGHT_TAB=الرئيسية \
  -e SCREEN=arabic-cart "$root/.maestro/native/customize-pizza.yaml"
