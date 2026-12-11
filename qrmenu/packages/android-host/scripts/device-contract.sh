#!/usr/bin/env bash
# Runs every test in tests/api-contract against the Android host APK on an emulator (CI)
# or on a phone connected with USB debugging. Needs adb, curl and node (npm ci done in qrmenu/).
#
#   packages/android-host/scripts/device-contract.sh app-debug.apk
#
# PRINTER_SINK_HOST: the address under which the phone reaches this computer, for the fake
# LAN printers of the print tests (emulator: 10.0.2.2, default; real phone: this PC's LAN IP).
set -euo pipefail

APK="${1:?usage: device-contract.sh path/to/app-debug.apk}"
HERE="$(cd "$(dirname "$0")" && pwd)"
QRMENU="$(cd "$HERE/../../.." && pwd)"
PKG=com.ironicxsoft.qrmenu.host
PORT="${LOCAL_PORT:-8097}"
OUT="${OUT_DIR:-$QRMENU/packages/android-host/build/device-test}"
mkdir -p "$OUT"

dump_logs() {
  adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true
  adb shell dumpsys activity services "$PKG" > "$OUT/services.txt" 2>/dev/null || true
  echo "logcat saved to $OUT/logcat.txt"
  grep -E "QRMenuHost|AndroidRuntime|FATAL" "$OUT/logcat.txt" | tail -80 || true
}
trap dump_logs EXIT

adb wait-for-device
adb shell getprop ro.build.version.release
adb logcat -c || true
# -g: grant the runtime permissions (notifications, Bluetooth) so no dialog blocks the test
adb install -r -g "$APK"
# debug builds only: the /api/v1/__test__ endpoints the tests need
# a server already running (opened from the app) would ignore the flag: start fresh
adb shell am force-stop "$PKG"
adb shell am start-foreground-service -n "$PKG/.ServerService" --ez test_api true
adb forward "tcp:$PORT" tcp:8080

echo "waiting for the server on the device..."
for i in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$PORT/ping" > /dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS "http://127.0.0.1:$PORT/ping"
echo
# the web UI is served from the APK assets
curl -fsS "http://127.0.0.1:$PORT/kitchen" | grep -q '<div id="root">' && echo "web UI: OK"

cd "$QRMENU/tests/api-contract"
API_BASE_URL="http://127.0.0.1:$PORT" PRINTER_SINK_HOST="${PRINTER_SINK_HOST:-10.0.2.2}" npx vitest run --reporter=default --reporter=junit --outputFile.junit="$OUT/junit.xml"

# a backup made on the phone restores on the PC server (Version B)
cd "$QRMENU"
HOST_URL="http://127.0.0.1:$PORT" npx tsx packages/android-host/scripts/cross-backup-check.ts

# the service is still alive after the whole suite
adb shell dumpsys activity services "$PKG" | grep -q "ServerService" && echo "service: still running"

# Section 15 load test for Version A: 30 phones on 15 tables, 50 orders/hour for 4 hours.
# LOAD_SPEED=60 plays the 4 hours in 4 minutes; LOAD_SPEED=1 is the real 4 hours. 0 = skip.
if [ "${LOAD_SPEED:-0}" != "0" ]; then
  # a phone may order once per 20 s: a faster run shrinks that wait by the same factor
  interval=$((20000 / LOAD_SPEED))
  curl -fsS -X POST -H 'content-type: application/json' -d "{\"seed\":\"demo\",\"limits\":{\"order_interval_ms\":$interval}}" "http://127.0.0.1:$PORT/api/v1/__test__/reset" > /dev/null
  adb shell dumpsys meminfo "$PKG" | grep -E "TOTAL PSS|TOTAL:" | head -2 > "$OUT/memory-before.txt" || true
  # Section 15: the server keeps going with the screen off. Like a real phone on battery: unplugged,
  # screen off, deep Doze, with the app on the battery-optimization whitelist (the user taps Allow).
  if [ "${SCREEN_OFF:-1}" = "1" ]; then
    adb shell dumpsys battery unplug || true
    adb shell dumpsys deviceidle whitelist +"$PKG" || true
    adb shell input keyevent KEYCODE_SLEEP || true
    sleep 2
    adb shell dumpsys deviceidle force-idle deep || true
    { echo "screen: $(adb shell dumpsys power | grep -m1 -E 'mWakefulness=' | tr -d '\r')";
      echo "doze: $(adb shell dumpsys deviceidle get deep | tr -d '\r')"; } | tee "$OUT/screen-off.txt"
  fi
  # keep going after a failed load test: the memory / Doze / service checks below still matter
  load_rc=0
  node scripts/load-test.mjs --url "http://127.0.0.1:$PORT" --pin 1234 --hours 4 --rate 50 --phones 30 --per-table 2 \
    --speed "$LOAD_SPEED" --out "$OUT/load-test-result.json" || load_rc=$?
  adb shell dumpsys meminfo "$PKG" | grep -E "TOTAL PSS|TOTAL:" | head -2 > "$OUT/memory-after.txt" || true
  if [ "${SCREEN_OFF:-1}" = "1" ]; then
    echo "doze at the end: $(adb shell dumpsys deviceidle get deep | tr -d '\r')" | tee -a "$OUT/screen-off.txt"
    adb shell dumpsys deviceidle unforce || true
    adb shell dumpsys battery reset || true
    adb shell input keyevent KEYCODE_WAKEUP || true
  fi
  cat "$OUT/memory-before.txt" "$OUT/memory-after.txt" || true
  if adb shell dumpsys activity services "$PKG" | grep -q "ServerService"; then
    echo "service: still running after the load test"
  else
    echo "service: NOT running after the load test"
    load_rc=1
  fi
  [ "$load_rc" = "0" ] || exit "$load_rc"
fi
