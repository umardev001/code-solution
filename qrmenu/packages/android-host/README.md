# QR Menu Server: Android host app (Version A, Phase 4)

Ek Android phone ya tablet hi restaurant ka server ban jata hai. Is mein koi PC nahi lagta.
Customer aur staff ke phone isi phone ke WiFi address par menu, kitchen aur cashier kholte hain.

- Server **Kotlin + Ktor (CIO)** mein hai. Yeh `packages/server-node` ka port hai aur wahi API contract chalata hai (spec Section 7).
- `tests/api-contract` ke saare tests is par pass hote hain: PC ke JVM par bhi, aur Android emulator par APK chala kar bhi.
- `packages/web` ka build APK ke andar `assets/web/` mein hai. Phone ka server use port **8080** par deta hai.
- Bill printing ke fonts APK mein hain: Poppins aur Noto Nastaliq Urdu.

## Hisse

| Folder | Kya hai |
|---|---|
| `server/` | Poora server, sirf Kotlin/JVM: routes, SQLite, WebSocket hub, bill calculation, printing (ESC/POS raster), backups |
| `jvm/` | Wahi server PC par chalane ke liye (tests aur CI). `JvmPlatform`: Java2D se slips |
| `app/` | Android app: `ServerService` (foreground service), `MainActivity` (Server screen aur web tabs), `AndroidPlatform` (photos, Urdu slips, Bluetooth), `HostMonitor` (battery, IP), `BootReceiver`, `ShareProvider` |
| `appcheck/` | Sirf local check: Android SDK ke baghair app ka Kotlin code compile karta hai |
| `scripts/` | `export-resources.ts` (contract, migrations aur fonts ko TypeScript se Kotlin mein copy karta hai), `cross-backup-check.ts`, `device-contract.sh` |

## APK kaise milega (GitHub Actions)

APK GitHub Actions par banti hai, kyunke is cloud container mein Android SDK nahi hai. Workflow ki file `.github/workflows/qrmenu-android-host.yml` hai. Is mein teen jobs hain:

1. **jvm**: Kotlin unit tests chalte hain. Phir server PC par chalta hai aur `tests/api-contract` ke saare tests us par chalte hain. Aakhir mein check hota hai ke Android ka backup PC server par restore ho jata hai.
2. **apk**: web UI build hoti hai, phir signed debug APK banti hai. Saath mein check hota hai ke APK ke andar web files, fonts aur 4 ABIs ki SQLite libraries maujood hain.
3. **emulator**: APK Android 14 ke emulator (3 GB RAM, 2 cores, sasti phone jaisa) par install hoti hai aur server test mode mein start hota hai. Phir:
   - `tests/api-contract` ke saare tests phone ke server par chalte hain;
   - load test chalta hai: 30 phones, 15 tables, 50 orders/ghanta, 4 ghante ka kaam. Aam taur par yeh `--speed 60` par 4 minute mein hota hai.
   - Natije artifact `emulator-test-results` mein milte hain: `junit.xml`, `load-test-result.json`, `memory-before.txt` / `memory-after.txt`, `screen-off.txt` aur `logcat.txt`.
   - Load test ke dauran screen band hoti hai aur phone Doze (deep idle) mein hota hai, charger ke baghair. App battery optimization se bahar hai, jaise asli phone par **Allow** dabane ke baad.

Workflow chalane ka tareeqa:

1. GitHub par repo kholein aur **Actions** tab par jayein.
2. `qrmenu/packages/android-host`, `shared`, `web`, `server-node` ya `tests/api-contract` mein koi bhi tabdeeli push karein, workflow khud chal jayega.
   - Haath se chalana ho to: left side par **"QR Menu - Android host app"** → **Run workflow** → apni branch chunein → **Run workflow**.
3. Run khatam hone par (lagbhag 20 se 30 minute) us run ko kholein. Neeche **Artifacts** mein `IronicXsoft-QRMenu-Server-APK` hoga. Is zip ke andar `IronicXsoft-QRMenu-Server-0.1.0.apk` hai.

**Asli 4 ghante ka test** (Phase 4 gate) do tareeqon se chal sakta hai:
- **Run workflow** ke form mein `load_speed` ki jagah `1` likhein;
- ya commit message mein `[soak]` likh kar push karein.

Is run mein emulator job lagbhag 4.5 ghante chalta hai. GitHub ki had 6 ghante hai.

APK fixed debug key (`app/debug.keystore`) se signed hai. Is liye nayi APK purani ke upar install ho jati hai aur restaurant ka data mehfooz rehta hai.

## Phone par install

1. APK phone par copy karein (WhatsApp, USB ya Google Drive se) aur file par tap karein.
   - Android poochega "Install unknown apps": us app ko ijazat dein jis se file khol rahe hain.
2. **QR Menu Server** kholein. Pehli dafa yeh do ijazatein maangega:
   - notifications ki;
   - battery optimization se bahar rehne ki. Is par **Allow** dabayein.
3. Phir **Admin** tab mein setup wizard khulega. Is mein restaurant ka naam, Owner PIN, tables aur printers bharein.
4. **Server** tab par phone ka address dikhega, jaise `http://192.168.1.50:8080`, aur saath QR code. Staff ke phone isi WiFi par hon. Wo yeh QR scan karein ya Staff app mein yahi address daalein.

## Phone ki tayyari (spec Section 8, rule 4)

Server tab par **"Phone setup"** checklist hai. Xiaomi, Oppo, Vivo, Realme aur Infinix jaise phones background apps band kar dete hain. Is liye yeh sab ek dafa zaroor karein:

| Kaam | Kaise |
|---|---|
| Battery optimization band | Checklist mein **Allow** dabayein (system dialog) |
| Autostart ON | Checklist mein **Open** dabayein. Brand ki autostart screen khulegi |
| Battery saver: "No restrictions" | Checklist mein **Open** → App info → Battery → No restrictions / Unrestricted |
| Recent apps mein lock | Recent apps kholein, QR Menu Server ke card ko dabaa kar rakhein aur lock dabayein |
| Restart ke baad ek dafa unlock | Android apps ko pehle unlock ke baad hi chalne deta hai. Phone restart ho to screen ek dafa unlock karein |
| Charger aur router | Phone ko charger par aur router ke qareeb rakhein |
| Router mein IP fix | Router ki settings mein DHCP reservation se is phone ka IP fix karein. Is se QR cards hamesha chalte rahenge |

## Android host ke rules (spec Section 8) code mein kahan hain

| Rule | Code |
|---|---|
| 1. Foreground service aur notification "QR Menu server chal raha hai"; Android 14+ par `foregroundServiceType` | `ServerService.goForeground`. Type `specialUse` hai: `dataSync` Android 15 par 6 ghante baad ruk jata hai, aur boot par start bhi nahi ho sakta |
| 2. PARTIAL_WAKE_LOCK aur high-performance WifiLock | `ServerService.acquireLocks`: `WIFI_MODE_FULL_HIGH_PERF`, aur Android 10+ par `LOW_LATENCY` bhi |
| 3. Pehli dafa battery optimization exemption | `MainActivity.firstRun` → `PhoneSetup.askBatteryExemption` |
| 4. OEM checklist | `PhoneSetup` (autostart screens ke intents) aur Server tab ki checklist |
| 5. BOOT_COMPLETED par khud start | `BootReceiver`. App update ke baad bhi (`MY_PACKAGE_REPLACED`) |
| 6. Port 8080 | `ServerService.PORT` |
| 7. IP badle to warning | `HostMonitor`: QR cards wale IP (settings ka `server_url`, warna setup ke waqt wala IP) se mawazna. Har staff screen par `host.status` banner, Server tab par warning, aur notification |
| 8. Battery 20% se kam to sab staff screens par warning | `HostMonitor` → `host.status` event → web ka `HostWarning` banner |
| Backups: day close par, har 2 ghante, aakhri 30 | `server/Backup.kt` (Node wala hi format) |
| "Share backup" (WhatsApp / Drive) aur file se restore | Server tab. Owner PIN maangta hai. Pehle naya backup banta hai, phir Android ki share sheet khulti hai |
| Bluetooth Classic SPP ESC/POS (Section 12) | `AndroidPlatform.sendBluetooth`: SPP UUID, connect timeout, insecure RFCOMM fallback, 512-byte chunks. Android 12+ par `BLUETOOTH_CONNECT` |
| LAN printer (TCP 9100) | `server/print` (PC jaisa) |

## License (Phase 5)

- Device code = `"android:" + ANDROID_ID` ka SHA-256 hash (`QRM-XXXX-XXXX-XXXX`), Admin → License par.
- Yeh server **Lite** aur **Pro** dono license leta hai (PC server sirf Pro).
- Signature check plain Kotlin Ed25519 se (`server/.../core/Ed25519.kt`, RFC 8032 ke test vectors `jvm` tests mein), is liye purane Android par bhi chalta hai.
- Public key `contract.json` ke `license` hisse se aati hai: `license-tool keygen` ke baad `npx tsx packages/android-host/scripts/export-resources.ts` chalayein aur APK dobara banayein.

## Support aur updates (Phase 6)

- Admin → Support Android server par bhi wahi hai (`Support.kt`): device code, server IP, aakhri errors, staff ke pegham, "Export logs" zip. Errors phone ke data folder mein `logs/errors.jsonl` mein bhi rehte hain.
- Update check `contract.json` ke `release.updateUrl` se (shared `release.ts` ka `UPDATE_FEED_URL`, export script ke zariye). Android server feed ka `url_android` dikhata hai. Network ka kaam IO thread par hota hai, database thread orders chalata rehta hai.
- "Download" link app ke WebView se phone ke browser mein khulta hai; naya APK purane ke upar install hota hai (data safe, pehle backup).

## Single-device mode

Ek hi tablet par **Server**, **Admin**, **Kitchen** aur **Cashier** tabs hain. Har tab apni WebView mein chalta hai, is liye Cashier khula ho tab bhi Kitchen ko naye order milte rehte hain.

Admin tab mein downloads, jaise CSV report ya backup, Downloads folder mein save hote hain aur share sheet khulti hai.

Admin → Printers mein Bluetooth chunein to is phone ke paired printers ki list aa jati hai.

## Local development (PC par, Android SDK ke baghair)

```bash
cd qrmenu && npm ci && npm run build -w @qrmenu/shared
```

```bash
npx tsx packages/android-host/scripts/export-resources.ts
```

```bash
cd packages/android-host && ./gradlew -PjvmOnly=true :jvm:test :jvm:installDist
```

```bash
QRMENU_DATA_DIR=/tmp/qr QRMENU_PORT=8097 QRMENU_TEST_API=1 packages/android-host/jvm/build/install/qrmenu-host/bin/qrmenu-host
```

```bash
cd qrmenu/tests/api-contract && API_BASE_URL=http://127.0.0.1:8097 npx vitest run
```

App ke Kotlin code ka compile check bhi Android SDK ke baghair ho sakta hai. Iske liye koi bhi `android.jar` (API 35 ya 36) dein:

```bash
./gradlew -PjvmOnly=true -PappCheck=true -PandroidJar=/path/to/android.jar :appcheck:compileKotlin
```

Android Studio ya Android SDK wale PC par APK aise banti hai (pehle `npm run build -w @qrmenu/web`):

```bash
cd qrmenu/packages/android-host && ./gradlew :app:assembleDebug
```

## Asli phone par saare API tests

Phone par USB debugging ON karein, APK install karein, aur PC aur phone ek hi WiFi par hon. `PRINTER_SINK_HOST` mein PC ka LAN IP dein:

```bash
PRINTER_SINK_HOST=192.168.1.20 qrmenu/packages/android-host/scripts/device-contract.sh IronicXsoft-QRMenu-Server-0.1.0.apk
```

Test mode (`/api/v1/__test__`) sirf debug build mein hai, aur sirf `adb` se `--ez test_api true` ke saath start karne par on hota hai. Test mode on ho to Server tab par laal warning dikhti hai.

**Dhyan rahe:** test saara data mita dete hain. Restaurant wale phone par test na chalayein.
