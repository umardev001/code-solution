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
