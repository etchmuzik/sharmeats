#!/usr/bin/env bash
set -euo pipefail
app_id=${1:?app id}
url=${2:?screen URL}
ready=${3:?visible control}
output=${4:?Maestro output folder}
root="$(cd "$(dirname "$0")/../.." && pwd)"

open_screen() {
  maestro test --test-output-dir="$output/open" -e APP_ID="$app_id" -e SCREEN_URL="$url" \
    -e READY="$ready" "$root/.maestro/native/open-test-screen.yaml"
}

if open_screen; then exit 0; fi
# Recover only the emulator's unresponsive launcher before any test action.
# Product ANRs and unreachable app screens keep their original failing result.
adb shell uiautomator dump /sdcard/launcher-state.xml >/dev/null
launcher_state=$(adb shell cat /sdcard/launcher-state.xml)
if [[ "$launcher_state" != *"Pixel Launcher isn't responding"* ]]; then exit 1; fi
maestro test --test-output-dir="$output/launcher" -e APP_ID="$app_id" \
  "$root/.maestro/native/dismiss-launcher-anr.yaml"
open_screen
