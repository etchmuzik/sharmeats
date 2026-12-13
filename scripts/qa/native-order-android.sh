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
adb install -r "${RUNNER_TEMP}/native-customer.apk"
capture_failure() {
  local status=$?
  if ((status != 0)); then
    adb exec-out screencap -p >"$out/final-screen.png" || true
    adb shell uiautomator dump /sdcard/failure.xml >/dev/null && adb pull /sdcard/failure.xml "$out/failure.xml" >/dev/null || true
    adb logcat -d -t 2500 -s ReactNativeJS:E ReactNative:E ExpoUpdates:E AndroidRuntime:E | tail -120 || true
  fi
}
trap capture_failure EXIT
cd "$out"
bash "$root/scripts/qa/open-android-test-screen.sh" eg.sharmeats.customer sharmeats://settings English "$out/open-en"
maestro test --test-output-dir="$out/en" -e LANGUAGE=English -e CART_TITLE='Your order' -e QUOTED_BUTTON='Add to cart.*225.*' \
  -e INCREASE_MOZZARELLA='Increase quantity · Extra mozzarella' -e DECREASE_MOZZARELLA='Decrease quantity · Extra mozzarella' \
  -e DOUBLE_QUOTE='Add to cart.*250.*' -e DOUBLE_LINE_PRICE='.*Margherita DOP.*250.*' -e UPDATE_QUOTE='Update.*225.*' \
  -e LINE_PRICE='.*Margherita DOP.*225.*' -e CLEAR_CART='(?i)clear' -e CLEAR_PROMPT='Clear your cart.*' -e EMPTY_CART='Your cart is empty' \
  -e SCREEN=english-cart "$root/.maestro/native/customize-pizza.yaml"
bash "$root/scripts/qa/open-android-test-screen.sh" eg.sharmeats.customer sharmeats://settings العربية "$out/open-ar"
maestro test --test-output-dir="$out/ar" -e LANGUAGE=العربية -e CART_TITLE=طلبك -e QUOTED_BUTTON='أضف إلى السلة.*(٢٢٥|225).*' \
  -e INCREASE_MOZZARELLA='زيادة الكمية · Extra mozzarella' -e DECREASE_MOZZARELLA='تقليل الكمية · Extra mozzarella' \
  -e DOUBLE_QUOTE='أضف إلى السلة.*(٢٥٠|250).*' -e DOUBLE_LINE_PRICE='.*Margherita DOP.*(٢٥٠|250).*' -e UPDATE_QUOTE='تحديث.*(٢٢٥|225).*' \
  -e LINE_PRICE='.*Margherita DOP.*(٢٢٥|225).*' -e CLEAR_CART=مسح -e CLEAR_PROMPT='تمسح كل اللي في السلة.*' -e EMPTY_CART='سلتك فاضية' \
  -e SCREEN=arabic-cart "$root/.maestro/native/customize-pizza.yaml"
