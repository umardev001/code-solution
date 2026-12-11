# IronicXsoft QR Menu

Offline restaurant QR ordering system: customer table par lagi QR scan karta hai, restaurant ke
WiFi par menu khulta hai, order seedha kitchen screen par jata hai. **Internet ki zaroorat nahi.**

**Restaurant mein install aur rozana istemaal ka tareeqa (step by step):** [docs/INSTALL-GUIDE.md](docs/INSTALL-GUIDE.md)
(print ke liye PDF: [docs/INSTALL-GUIDE.pdf](docs/INSTALL-GUIDE.pdf)).

Is repo mein **Version B (Desktop + Mobile): Phase 0, 1, 2 aur 3**, **Version A (Mobile Only): Phase 4**
dono versions ke **v1 features: Phase 5**, aur **Pilot ki tayyari: Phase 6** (spec Section 14) hain. Version A mein poora server ek Android phone ke andar chalta hai: [packages/android-host](packages/android-host/README.md).

Version B ke phases:
Phase 1 = QR ordering, kitchen, waiter, admin. Phase 2 = bill, discount, tax, service charge, payments,
printing (KOT + bill, ESC/POS raster, Urdu), print queue, day open/close (Z-report), reports.
Phase 3 = Windows tray app + installer (firewall rule), pehli dafa ka setup wizard, backups + restore,
Staff app (Android APK), load test (200 phones).
Phase 5 = table transfer/merge, takeaway/delivery, har item ka alag tick (KDS) + stations, CANCEL KOT,
customer ka running bill, ghanta/staff/cancellation reports + CSV/PDF, audit log screen, licensing + 14 din ka trial.
Phase 6 = pilot: Admin → Support page (version, license, device code, server IP, aakhri errors), "Export logs" zip,
har staff screen par "Masla batayein", "Naya version available" (update feed), aur 2 hafte ka pilot plan ([docs/pilot](docs/pilot/README.md)).

| Hissa | Kya hai |
|---|---|
| `packages/shared` | TypeScript types, zod schemas, **API contract** (Section 7) → `openapi.json`, **bill calculation** (Section 5) + unit tests, roles/permissions (Section 4) |
| `packages/server-node` | Fastify + ws + better-sqlite3 server: migrations (Section 6), staff PIN login, menu, tables, QR cards, customer ordering, kitchen board, WebSocket events, photo upload, bills, payments, business day, reports, printing (`src/print/`) |
| `packages/web` | React + Vite + TypeScript + Tailwind UI: `/t/:table` (customer), `/kitchen`, `/waiter`, `/cashier`, `/admin`, `/login`. English/Urdu (RTL). Saare fonts bundle mein (koi CDN nahi) |
| `packages/desktop` | **Windows app** "IronicXsoft QR Menu": tray icon, server apne process mein (crash par khud restart), Windows ke saath start, installer (NSIS) + firewall rule. [README](packages/desktop/README.md) |
| `packages/android-host` | **Version A: Android server app (Kotlin + Ktor CIO)**: wahi API contract, foreground service, web UI APK ke andar, Bluetooth printing, backups share/restore, phone setup checklist. [README](packages/android-host/README.md) |
| `packages/staff-app` | **Staff app (Android APK)**, Capacitor: server khud dhoondti hai, screen on, vibrate, notification. [README](packages/staff-app/README.md) |
| `packages/license-tool` | **Sirf aap ke PC ke liye**: license banane ka tool (Ed25519). Private key repo se bahar rehti hai. Neeche "Phase 5" dekhein |
| `tests/api-contract` | Har endpoint ke HTTP tests. Yahi tests Node server aur Android (Kotlin/Ktor) host dono par chalte hain |
| `scripts/load-test.mjs` | Load test: 200 phones, 50 orders/ghanta, 4 ghante (ya `--speed 60` se 4 minute mein) |
| `scripts/e2e-setup.mjs` | Browser se Phase 3 flow: naya install → setup wizard → QR cards → pehla order → backup |
| `.github/workflows/` (repo root) | `qrmenu-windows.yml` (installer .exe), `qrmenu-staff-apk.yml` (Staff APK), `qrmenu-android-host.yml` (Version A server APK + emulator par saare tests) |
| `scripts/e2e-screenshots.mjs` | Browser (Playwright) se Phase 1 flow + screenshots + offline check |
| `scripts/e2e-cashier.mjs` | Browser se Phase 2 flow: bill, discount, payment, printers (2 nakli printer + 1 band), day close |
| `scripts/e2e-phase5.mjs` | Browser se Phase 5 flow: item ticks, station filter, transfer, merge, customer ka bill, takeaway + delivery, reports, audit log, license (English + Urdu) |
| `scripts/e2e-phase6.mjs` | Browser se Phase 6 flow: waiter ka "Masla batayein", owner ka update banner, Support page (English + Urdu), "Export logs" download, internet ke baghair update check |
| `docs/pilot` | **Pilot plan** (Roman Urdu): install checklist, rozana check, masle ki darja bandi, 2 hafte ka plan, release ki shartein, [release checklist](docs/pilot/release-checklist.md) (Section 15, dono versions), `latest.json` (update feed ka namuna) |
| `docs/screenshots` | Customer, kitchen, waiter, cashier, admin ke screenshots, slip previews (`slip-*.png`), QR cards ka PDF |
| `docs/phase2-full-day` | Phase 2 gate ka hisaab: poore din ke bills aur order lines CSV mein, Excel se match karne ke liye |
| `docs/phase3-load` | Load test ke natije (JSON) |
| `docs/phase4-load` | Version A (Kotlin server) ke load test ke natije |

![Kitchen board](docs/screenshots/kitchen-board.png)

![Cashier: bill aur payment](docs/screenshots/cashier-payment-change.png)

![Setup wizard: tables](docs/screenshots/setup-tables.png)

## Zaroori cheezein

- Node.js 20 ya 22 (LTS). Windows, Linux aur macOS teeno par chalta hai.
- Pehli dafa `npm install` ke liye internet chahiye (packages download). Uske baad sab kuch offline chalta hai.

## Chalana (quick start)

```bash
npm install
npm run build          # shared -> server -> web (web/dist banta hai)
npm run seed:demo      # demo restaurant: 6 categories, 13 items, 8 tables, 5 staff
npm start              # server: port 80, agar busy ho to 8080
```

Server terminal mein LAN address dikhata hai, jaise `http://192.168.1.10:8080`.

- Counter PC par: `http://localhost:8080/admin`
- Phones (usi WiFi par): **Admin → Tables & QR → Print QR cards** se cards print karein aur table par lagayein.
- Network check: phone ke browser mein `http://<PC-IP>:8080/ping` kholen.

Demo staff PINs (`seed:demo` ke baad):

| Naam | Role | PIN | Screen |
|---|---|---|---|
| Owner | owner | 1234 | /admin |
| Ahmed (Manager) | manager | 2222 | /admin |
| Sana (Cashier) | cashier | 3333 | /cashier |
| Bilal (Waiter) | waiter | 4444 | /waiter |
| Kitchen | kitchen | 5555 | /kitchen |

Bina demo ke pehli dafa chalane par sirf **Owner, PIN 1234** banta hai. Dashboard par warning aati hai jab tak PIN badla na jaye.

### Settings (environment variables)

| Variable | Default | Matlab |
|---|---|---|
| `PORT` | 80, warna 8080 | Server port |
| `QRMENU_DATA_DIR` | Windows: `C:\ProgramData\IronicXsoft\QRMenu\data`, baaqi: `./data` | Database, photos, secret key |
| `QRMENU_WEB_DIR` | `packages/web/dist` | Built web UI |
| `QRMENU_TEST_API` | off | `1` = test-only endpoints (`/api/v1/__test__/*`). Production mein kabhi on na karein |
| `QRMENU_FONTS_DIR` | `packages/server-node/assets/fonts` | Slip fonts (desktop app khud deti hai) |
| `QRMENU_APP_VERSION` | server version | Desktop app apna version deti hai, taake update pehchana jaye |
| `QRMENU_UPDATE_URL` | `packages/shared/src/release.ts` (`UPDATE_FEED_URL`, abhi khaali) | Update feed (`latest.json`) ka pata. Khaali = update check band |

### Development

```bash
npm run dev:server     # port 8080, ./data, auto-reload
npm run dev:web        # http://localhost:5173 (API ko 8080 par proxy karta hai)
```

## Tests

```bash
npm test               # unit (shared + server) + API contract tests
npm run typecheck      # saare packages
```

Aakhri run (Phase 6): **257 tests pass**: shared 55, server 25, API contract 177 (112 endpoints). Wahi 177 contract tests Kotlin (Android) host par bhi pass, aur Kotlin ke apne unit tests 14/14 (Ed25519 RFC 8032 vectors samet). Contract tests apna server khud chalate hain. Kisi chalte server par chalane ke liye `API_BASE_URL=http://host:port` dein (us server par `QRMENU_TEST_API=1` hona chahiye).

- `tests/api-contract/specs/zz-coverage.test.ts` check karta hai ke contract ka **har endpoint** kam az kam ek test mein hit hua.
- `08-roles.test.ts`: har staff endpoint par har ghalat role ko `FORBIDDEN`, aur bina token `UNAUTHORIZED`.
- `07-websocket.test.ts` mein **Phase 1 gate**: 5 phones ek saath order karein, sab kitchen par 1 second ke andar.
- `09-billing.test.ts`: bill, discount limits, approval PIN, void, split payment, table free.
- `10-hand-bills.test.ts`: 10 bills jin ka har number haath se nikala gaya (comments mein hisaab).
- `11-printing.test.ts`: KOT routing (drinks bar printer par), printer band ho to queue + retry, 58/80 mm.
- `12-days-reports.test.ts`: day open/close, Z-report, summary/items report + CSV.
- `13-full-day.test.ts`: **Phase 2 gate**, neeche dekhein.
- `14-setup-backup.test.ts`: setup wizard, backup banana / download, din band hone par backup, doosri jagah copy, restore (aur undo), naye server par restore, kharab files.
- `15-load.test.ts`: 200 phones join + live connection, 40 orders 10-10 ek saath: har order 3 kitchen screens par theek ek baar, 1 second ke andar.
- `18-phase6.test.ts`: Support page (errors, counts, sirf Owner), "Export logs" zip (andar kya hai, WiFi password / PIN / token **nahi**), staff feedback (har role, flood ki had), update check (naya / wahi / purana version, internet nahi, 6 ghante / 30 minute ka cache, ghalat ya `javascript:` link wali feed).
- `17-phase5.test.ts`: transfer (customer phone naye table par chala jata hai), merge (ek bill), takeaway/delivery tickets, item ticks + stations, item cancel + CANCEL KOT, `/public/bill`, naye reports, audit log, licensing (trial ka khatam hona, ghalat/doosre device/expired keys, tables ki limit, `license-tool` se bani key ka activate hona).

Browser check (Playwright + Chromium chahiye):

```bash
QRMENU_DATA_DIR=/tmp/qr npm run seed:demo
QRMENU_DATA_DIR=/tmp/qr PORT=8080 npm start
node scripts/e2e-screenshots.mjs docs/screenshots 2
```

Yeh script customer order, kitchen (live update), waiter, admin aur Urdu menu chalata hai. Har console error aur **server ke ilawa kisi bhi host ki request** report karta hai (offline check).

Phase 2 browser check (naye demo data par):

```bash
node scripts/e2e-cashier.mjs docs/screenshots 2
```

Yeh script khud do nakli LAN printer chalata hai (port 9101 kitchen, 9102 counter). "Bar" printer
ek band port par hai, taake queue aur laal alert dikhe. Phir cashier (PIN 3333) ban kar bill, 10%
discount, cash mein change, 30% discount owner PIN ke saath, cash + card split, print queue, slip
preview, day close (pehle khuli table ki wajah se ruk jata hai) aur Z-report chalata hai.
Akhir mein owner ban kar Printers, Reports aur Dashboard. Ek console error (409) jaan boojh kar hai:
khuli table ke saath day close.

## Rules jo code mein lagay hain

- **Paisa integer paisa mein**: Rs 550 = `55000`. Tax aur service charge **basis points** mein: 16% = `1600`. Kahin float nahi. Rounding BigInt se half-up.
- **Qeemat hamesha database se**: order mein sirf `item_id`, `variant_id`, add-on ids aur qty jati hain. Phone se `price` bhejein to `VALIDATION_ERROR` (schemas `.strict()`). Order lines par naam aur qeemat ka snapshot save hota hai.
- **Offline**: fonts (Poppins, Noto Nastaliq Urdu) `@fontsource` se `dist/assets` mein bundle. Icons inline SVG. Beep Web Audio se bana hai, koi sound file nahi. QR codes server par bante hain.
- **Security**: PIN scrypt hash; tokens HMAC-SHA256 se signed. PIN/role badalne par purane tokens band. 5 ghalat PIN par 5 minute lock. Customer token sirf apni table aur session ke liye. Rate limits: ek session se 20 second mein ek order, ek order mein max 30 items, ek phone se ek ghante mein 10 calls.
- **Bijli jaye to data mehfooz**: SQLite WAL + `synchronous=FULL`. Test: server zabardasti band, phir data check.
- **WiFi gaya to**: screens 2–5 second mein khud reconnect karti hain. Phir `GET /orders?since=` se beech ke orders le leti hain.
- **Bill ek dafa paid ho to badalta nahi** (`BILL_PAID`). Discount ya order badalna ho to pehle Manager void kare. Bill number kabhi reset nahi hota.
- **Discount ki had**: cashier 10%, manager 25% (Settings mein badal sakte hain), owner ki koi had nahi. Had se zyada par manager/owner ka PIN (`approval`) chahiye. Discount, void, cancel sab ka reason aur audit log.
- **Printing**: slip pehle image banti hai (sharp + bundled Poppins / Noto Nastaliq Urdu), phir 1-bit raster ESC/POS `GS v 0` mein printer ko jati hai. Isliye Urdu har sasta printer bhi chhaap leta hai, printer mein Urdu font hona zaroori nahi. Har printer ki apni queue: printer band ho to slip intezar karti hai, har kuch second baad dobara koshish, aur wapas aate hi khud print.

## Spec se farq / izafe (Phase 4 Android host ko bhi yahi karna hai)

1. **Rate fields basis points mein**: `tax_rate_bp`, `service_charge_bp`, `discount_limits.cashier_bp/manager_bp`. Spec mein `tax_rate` / `service_charge_rate` hain. Integer rakhne ke liye naam badla.
2. **Naya endpoint `GET /api/v1/items`** (kitchen, cashier+): saare items, out-of-stock samet, kitchen ke "Out of stock" panel ke liye. Section 7 mein aisa staff endpoint nahi tha, aur `/public/menu` khatam shuda items chhupa leta hai.
3. **Business day khud khulta hai** pehle order par (`opened_by` khaali). `day_no` us din ka order number hai. Cashier baad mein "opening cash" daal deta hai (`POST /days/open` us din ko poora karta hai). Day close tab tak nahi hota jab tak koi table khuli ho (`OPEN_TABLES`).
4. **Table free karna**: koi order active na ho (`ACTIVE_ORDERS`) aur agar bill bana hai to paid ho (`BILL_UNPAID`). Payment poori hote hi table khud free ho jati hai, agar koi order kitchen mein na ho.
5. **Test-only API**: `POST /api/v1/__test__/reset` aur `POST /api/v1/__test__/clock`, sirf `QRMENU_TEST_API=1` par.
6. **Browser rules**: browser pehle tap ke baghair awaz nahi chalne deta, isliye kitchen/waiter par "Tap to turn on sound" button hai. Screen on (Wake Lock) aur vibration sirf HTTPS / Android par chalte hain. Spec ke mutabiq iska hal Phase 3 ka Staff APK hai.
7. Dashboard par "Sales today" = khule business day ke paid bills (discount ke baad, tax aur service charge ke saath).
8. **Reports**: summary, items (Phase 2) aur hourly, staff, cancellations (Phase 5), sab CSV ke saath (UTF-8 BOM, Excel mein Urdu theek). PDF ke liye Reports page par "Print / PDF" (browser ka "Save as PDF"). Cashier sirf aaj ka din dekh sakta hai.
9. **Takeaway / delivery (Phase 5)**: table ke baghair session ("ticket"). Service charge sirf dine-in par. Delivery ke liye phone aur pata zaroori. Ticket ka bill bilkul table jaisa; paid ticket aakhri order "served" hote hi khud band.
10. **Bluetooth printer** sirf Android host (Phase 4) par. PC server par Bluetooth printer save to hota hai magar uski slip "permanent error" deti hai.
11. **Slip language** setting (`slip_lang`: both / en / ur). KOT par kabhi qeemat nahi hoti.
12. **Phase 3 ke naye endpoints** (Android host ko bhi chahiye): `GET/POST /setup` (wizard, sirf server wale device se, ek hi dafa), `GET /admin/backup` (download), `POST /admin/restore` (file body), `GET/POST /admin/backups`, `PUT /admin/backups/folder`, `GET /admin/backups/:name`, `POST /admin/backups/:name/restore`. Owner only.
13. **Backup file `.qrbackup`** = zip: `manifest.json` + `qrmenu.db` (SQLite snapshot) + `uploads/` (photos). `secret.key` backup mein **nahi** hoti: doosre device par restore ke baad sab dobara PIN se login karte hain (PINs wahi). Isi format se Version A aur B ek doosre ka backup restore kar sakte hain.
14. **Update se pehle backup** do soorton mein: database version purana ho (migration se pehle), ya app version badla ho (`app-version.txt`). Naye version ka database purana app nahi kholta (no downgrade).
15. **Port yaad rakhna**: `PORT` na diya ho to server pichla port (`port.txt`) pehle try karta hai, phir 80, phir 8080. Isliye printed QR cards restart ke baad bhi chalte hain.
16. `/ping` par `Access-Control-Allow-Origin: *`: Staff app ka connect page network par server dhoondta hai.
17. **`host.status` event (Phase 4)**: Android server phone apni battery aur IP har staff screen ko bhejta hai. Battery 20% se kam ho (aur charger na laga ho), IP QR cards wale IP se alag ho, ya WiFi na ho to sab staff screens par laal banner aata hai. Staff screen connect ho to hello ke foran baad current status milta hai. `GET /system/info` mein `host`. PC server yeh event nahi bhejta. Test ke liye `POST /api/v1/__test__/host-status`.
18. **Bluetooth printer chunna**: Android server app mein Admin → Printers → Bluetooth par is phone ke paired printers ki list aati hai (`QRMenuNative.bluetoothPrinters()`). Browser mein MAC address haath se likhna parta hai.
19. **Phase 5 ke naye endpoints** (dono servers par): `GET /public/bill`, `PATCH /orders/:id/items/:item_id` (item ready tick), `POST /orders/:id/items/:item_id/cancel`, `GET /stations`, `POST /tables/:id/transfer`, `POST /tables/:id/merge`, `GET /sessions` (takeaway/delivery tickets), `GET /reports/hourly|staff|cancellations`, `GET /admin/audit`, `GET /license`, `GET/POST /admin/license`. Test ke liye `POST /api/v1/__test__/license-key`.
20. **Transfer / merge**: transfer sirf khaali table par; session wahi rehta hai, is liye customer ke phone ka token naye table par chalta rehta hai (live socket bhi saath jata hai). Merge sirf doosri bethi hui table mein, aur bill banne se pehle (`BILL_EXISTS`). Merge hui table ka token bhi chalta rehta hai (naye session ki taraf jata hai).
21. **Item-level KDS**: pehla tick = order "Preparing", saare items tick = "Ready", Ready order ka tick hataya to wapas "Preparing". Station category par set hota hai (Admin → Menu → category), aur order line par uski copy save hoti hai. Kitchen screen ek station chun sakti hai (us screen par yaad rehta hai).
22. **Item cancel**: wahi rules jo order cancel ke (Cashier+, cooking ke baad Manager+), reason zaroori, audit log. KOT ja chuka ho to us printer par **CANCEL** KOT chhapta hai. Aakhri item cancel hua to poora order cancel.
23. **Licensing**: key = `QRM1.` + payload (JSON) + Ed25519 signature. Device code = Windows MachineGuid / Linux machine-id / Android ID ka SHA-256 hash (`QRM-XXXX-XXXX-XXXX`). Trial 14 din, `settings.license_json` mein. Ghadi peeche karne se trial nahi barhta (server sab se aage wala waqt yaad rakhta hai). License apni aakhri tareekh ke UTC din ke aakhir tak chalta hai. PC server sirf **Pro** license leta hai; Android server **Lite** aur **Pro** dono. Trial/license khatam: naye order (customer aur staff) `LICENSE_EXPIRED` (402); bill, payment, reports, backup, day close chalte rehte hain. Tables ki limit se zyada table banana `LICENSE_LIMIT`.
24. **Public key abhi khaali hai**: `packages/shared/src/license-key.ts` mein `LICENSE_PUBLIC_KEY = ''` jab tak aap apne PC par `license-tool keygen` na chalayein. Tab tak sirf trial chalta hai (License page par peela note). Tests apni nakli key khud banate hain.
25. **Maaloom kami**: trial ki tareekh database mein hai. Koi data folder mita kar naya install kare to trial dobara 14 din ka ho jata hai (purana data bhi chala jata hai). Isay mazboot karna ho (Windows registry / Android keystore mein bhi likhna) to Pilot ke baad.
26. **Phase 6 ke naye endpoints** (dono servers par): `GET /admin/support`, `GET /admin/support/logs` (zip), `POST /feedback` (har staff), `GET /admin/update[?force=1]`. Test ke liye `POST /api/v1/__test__/error` aur `POST /api/v1/__test__/update-feed`. Database migration 5: `feedback` table (aakhri 1000 pegham; ek shakhs ghante mein 30).
27. **Error log**: server ke 500 errors, printer ka band hona (sirf pehli dafa, har retry nahi), permanent print error, backup fail, call expiry aur crash `<data>/logs/errors.jsonl` mein (1 MB par `errors.1.jsonl`). Sirf message aur code ki jagah (`src/routes/x.ts:12`); request body, PIN ya token kabhi nahi. 400/404 jaise aam jawab error nahi gine jaate.
28. **Update check**: sirf GET, sirf feed ki file; restaurant ka koi data, device code ya license nahi bheja jata. 4 second timeout, achha jawab 6 ghante, nakaam check 30 minute yaad rehta hai; "Check now" (`?force=1`) foran. Links sirf http(s). PC server `url_pc`, Android server `url_android` dikhata hai. App kuch download/install nahi karti.

## Phase 2: Cashier aur printing kaise chalayein

**Printers lagana (Admin → Printers):**
1. **+ Printer** → naam, connection (LAN/WiFi IP, USB, Bluetooth), paper (58 ya 80 mm), "Prints": kitchen slips, bar slips (sirf apni categories), bills.
2. LAN printer ka IP uske self-test page par hota hai (printer band karke feed button dabaye rakhein aur on karein). Port 9100 khud lag jata hai.
3. USB: Windows par printer ka naam jaise Control Panel mein hai, Linux par `/dev/usb/lp0`.
4. "Categories that print here" se drinks bar printer par bhejein. Jin categories ka printer nahi, woh pehle kitchen printer par.
5. **Test print** dabayein. Slip na nikle to card par laal error aur hint dikhega.

**Cashier screen (`/cashier`):**
- **Billing**: table chunein → items, discount (% ya Rs, reason), service charge, tax, rounding live → **Print bill**. Had se zyada discount par manager/owner chunein aur unka PIN.
- Payment: Cash (diye gaye paise → change), Card, JazzCash, Easypaisa, Bank. Ek bill par kai payments (split). Poori payment par **PAID** slip aur table free.
- **Bills**: aaj ke bill, reprint (COPY), void (Manager, reason ke saath).
- **Print queue**: har printer ka haal, intezar karti slips, preview, dobara print, hatayein. Printer band ho to har screen par laal patti aur "Try now".
- **Day & report**: din kholna (opening cash), aaj ki report, **Close day**: gina hua cash daalein → farq, Z-report print.

**Admin → Reports**: aaj / koi purana din / date range, summary + items, CSV (Excel).

### Phase 2 gate: ek poore din ki mock service, hisaab Excel se match

`tests/api-contract/specs/13-full-day.test.ts` ek din chalata hai: 8 tables par 5 rounds, phone aur waiter
dono se orders, variants + add-ons, cancel, discounts (cashier, manager, owner PIN ke saath), bill revise,
void, cash/card/wallet/split payments, aur aakhir mein day close. Test har bill **apne alag hisaab** se
(app ka bill code use kiye baghair) banata hai aur app ke har bill, Z-report, summary/items report aur
CSV se match karta hai. Natija: 34 paid bills, 1 void, 8 cancelled orders, net sales Rs 362,475.00.

Excel mein khud check: `docs/phase2-full-day/` kholein. `ledger-bills.csv` mein paid bills ke "Total" ka SUM
= `server-summary.csv` ka "Net sales". `README.txt` mein poora tareeqa.

## Phase 3: Windows installer, setup wizard, backups, Staff app

### Installer aur APK kaise milenge (GitHub Actions)

Yahan (cloud container) se Windows installer aur Android APK nahi ban sakte (Windows aur Android SDK
nahi). Isliye dono **GitHub Actions** par bante hain. Workflows repo ke root mein hain:
`.github/workflows/qrmenu-windows.yml` aur `.github/workflows/qrmenu-staff-apk.yml`.

1. GitHub par repo kholein → **Actions** tab. Agar pehli dafa hai to "I understand my workflows, go ahead and enable them" dabayein.
2. `qrmenu/` mein koi bhi tabdeeli push karne par dono workflows khud chalte hain. Haath se: left side par
   **"QR Menu - Windows installer"** (ya **"QR Menu - Staff app APK"**) → **Run workflow** → branch chunein → **Run workflow**.
   ("Run workflow" button tab dikhta hai jab workflow file default branch par bhi ho; warna push wala tareeqa.)
3. Run poora hone par (installer ~15 min, APK ~8 min) run kholein → neeche **Artifacts**:
   - `IronicXsoft-QRMenu-Setup` → zip ke andar `IronicXsoft-QRMenu-Setup-0.1.0.exe`
   - `IronicXsoft-QRMenu-Staff-APK` → zip ke andar `IronicXsoft-QRMenu-Staff-0.1.0.apk`

Windows workflow pehle **Windows par saare tests** chalata hai (alag job), phir installer banata hai, phir
installer ke andar wala server chala kar check karta hai (`/ping`, setup page).

Apne Windows PC par khud banana ho to (Node 22):

```bash
npm ci
```

```bash
npm run build
```

```bash
cd packages/desktop && npm ci && npm run dist:win
```

Installer `packages/desktop/release/` mein banta hai.

### Installer kya karta hai (spec Section 9)

- Program: `C:\Program Files\IronicXsoft\QRMenu`. Data: `C:\ProgramData\IronicXsoft\QRMenu` (`data\`, `data\backups\`, `logs\`). Update aur uninstall par data **kabhi nahi** mitta.
- **Firewall**: port 80 aur 8080, sirf **Private** network. Public network par app khud batati hai aur ek click (Windows permission ke saath) se WiFi ko Private kar deti hai.
- Desktop + Start menu shortcut, install ke baad app khulti hai, aur **Windows ke saath start** hoti hai (tray mein, chupke se).
- Update: naya installer purane ke upar chalayein. Server data kholne se pehle khud backup banata hai.

### Tray app

- Window band karne par app tray mein chali jati hai, server chalta rehta hai. Asal mein band: tray icon → **Quit QR Menu** (tasdeeq ke saath).
- Tray menu: status, phones ka address (click = copy), Admin / Cashier / Kitchen, browser mein kholein, Windows ke saath start (on/off), backups folder, data folder, server log, server restart.
- Server **alag process** mein chalta hai (app ke saath bundled Node.js). Crash ho to 1 second mein khud dobara start (test kiya: 1.3 s). 2 minute mein 5 dafa fail ho to ruk kar error page dikhata hai ("Try again", "Open log").
- PC sleep nahi hota jab tak app chal rahi hai. App ek hi dafa chalti hai (doosri dafa kholne par wahi window aati hai).

### Pehli dafa: setup wizard

Naye install par `http://localhost/` khud **setup wizard** par jata hai (sirf usi PC se, phone se nahi):
restaurant ka naam → tables ki tadaad (+ chahein to sample menu) → Owner ka naya PIN (1234 nahi chalega)
→ WiFi (QR cards par) → printers → review → **Print QR cards**. Script se poora flow 3 second mein
pehle order tak (`scripts/e2e-setup.mjs`); ek insaan ko kuch minute lagte hain.

### Backups

- Khud: **har din band hone par** aur **har 2 ghante** (sirf jab kuch badla ho). Aakhri **30** rakhe jate hain.
- **Admin → System → Backups**: Backup now, Download backup, file se Restore, list se Restore, doosra folder (USB / doosri drive) jahan har backup ki copy bhi jaye.
- Restore se pehle mojooda data ka bhi backup banta hai (ghalti ho to wapas). Restore ke baad saari screens khud reload hoti hain.

### Staff app (Android)

APK install karein (phone par "Install unknown apps" ki ijazat). Pehli dafa app WiFi par server khud
dhoondti hai (phone ke network ke 254 addresses, port 80 aur 8080, ~10 second) ya address type karein
(PC ke tray menu mein likha hai). Server yaad rehta hai; band ho to app har 3 second baad dobara koshish karti hai.
Screen on rehti hai, naye order / call par awaz (pehle tap ke baghair), vibrate, aur app peeche ho to notification.
Upar server icon se doosra server chun sakte hain.

### Load test (Section 15: 50 orders/ghanta, 4 ghante, 200 phones)

```bash
node scripts/load-test.mjs --url http://127.0.0.1:8080 --pin 1234 --speed 60
```

`--speed 60` = 4 ghante ka kaam 4 minute mein (orders utne hi). `--speed 1` = asli 4 ghante. Test install par
chalayein (40 tables "LT-1..40" banata hai). Natija `load-test-result.json` mein.

Aakhri run (desktop app wala bundled server, Linux, `--speed 60`), `docs/phase3-load/`:

| Cheez | Natija |
|---|---|
| Orders | 200 / 200 placed, 200 served, server par sab mojood |
| Bills | 102 paid, 0 baaqi |
| Kitchen screens (3) | 600 / 600 deliveries, 0 missing, 0 double |
| Order → kitchen screen | p50 3 ms, p95 4 ms, max 7 ms |
| Status → har phone (5 per table) | 3000 / 3000, p95 3 ms |
| Order POST | p95 5 ms, menu load p95 3 ms (ETag: 1296 dafa 304) |
| WebSocket drops / errors | 0 / 0 |
| Server memory | ~150 MB |

## Phase 6: Pilot (Support page, feedback, updates)

Poora pilot plan Roman Urdu mein: **[docs/pilot/README.md](docs/pilot/README.md)** (install checklist, rozana 5 minute ka check, masle ki darja bandi P1/P2/P3, 2 hafte ka plan, release ki shartein, release kaise karein). Saath mein [daily-log.md](docs/pilot/daily-log.md) (rozana aur masle ka form) aur [release-checklist.md](docs/pilot/release-checklist.md) (Section 15 ke saare box, Version A aur B alag alag).

- **Admin → Support** (Owner): app, version, license, **device code** (Copy), server ka pata aur IP, kitni der se chal raha hai, database size + version, aakhri backup, tables/items/staff/aaj ke orders/printers, live screens, **aakhri errors** aur **staff ke pegham**.
- **"Export logs"**: `qrmenu-support-YYYYMMDD-HHMM.zip` (README.txt, support.json, errors.jsonl, feedback.json, settings.json, printers.json, print-jobs.json). WhatsApp par bhejein. PIN, token, license key, `secret.key`, WiFi password, database aur customer ke phone number is mein nahi. Kis ne nikali, audit log mein.
- **"Masla batayein"** (💬, har staff screen ke upar): Problem / Idea / Question + text. Screen ka naam (`/kitchen`) aur app version khud saath jata hai.
- **Updates**: Support page par "Updates" card. Feed mein naya version ho to notes (English/Urdu), "Pehle backup banayein" note, **"Make a backup now"** aur **Download** button. Owner ko Admin mein hari patti: "New version 0.2.0 is available". Internet na ho to: "Could not check: no internet. That is fine…".
- **AnyDesk** (Version B): Support page par hidayat. Version A: logs + screenshot WhatsApp par.

Update feed chalu karna (release se pehle, ek dafa): website par `latest.json` rakhein ([namuna](docs/pilot/latest.json)), phir `packages/shared/src/release.ts` mein `UPDATE_FEED_URL` likh kar Android resources export karein aur build karein:

```bash
npx tsx packages/android-host/scripts/export-resources.ts
```

```bash
npm run build
```

PC par bina rebuild ke test karne ke liye `QRMENU_UPDATE_URL=https://…/latest.json npm start`.

![Support page](docs/screenshots/p6-support.png)

![Masla batayein (waiter ka phone)](docs/screenshots/p6-feedback-sheet.png)

## Phase 5: v1 features kaise chalayein

- **Waiter → table kholein → "Move to table"** (⇄): khaali table chunein. **"Join tables"** (⊕): doosri bethi hui table chunein, dono ka ek bill.
- **Cashier → Takeaway**: "New takeaway" / "New delivery" → khana chunein, naam/phone (delivery mein pata) → Send. Ticket ka bill daayein taraf, "Add food" se mazeed khana. Khana tayyar ho to ticket par "Mark served" (haath mein diya).
- **Kitchen**: item par tap = woh item tayyar (✓). Upar "All stations" se ek station chunein. Station: Admin → Menu → category ka ⚙ → "Kitchen station".
- **Customer**: "My orders" → **"See bill"**: running bill (wohi hisaab jo cashier chhapega) aur "Ask for the bill".
- **Admin → Reports**: Sales / By hour / Staff / Cancellations, har ek ka CSV, aur "Print / PDF".
- **Admin → Audit log** (Manager+): tareekh, staff aur kaam (orders, bills, menu, tables…) se filter. Koi line badli ya mitayi nahi ja sakti.
- **Admin → License** (Owner): status, din baaqi, **device code** (Copy), license key paste kar ke "Activate". Internet ki zaroorat nahi.

### License banana (sirf aap ke PC par)

Node 18+ chahiye, koi package nahi. **Private key kabhi repo, app ya kisi customer ke PC par na jaye.**

Pehli dafa (ek hi dafa), key pair banayein. Private key repo se bahar `~/.qrmenu-license/` mein jati hai, aur public key `packages/shared/src/license-key.ts` mein likhi jati hai:

```bash
node packages/license-tool/license-tool.mjs keygen
```

Phir Android ke resources update karein aur naya build banayein (installer aur APK GitHub Actions se):

```bash
npx tsx packages/android-host/scripts/export-resources.ts
```

```bash
npm run build
```

Customer ne WhatsApp par device code bheja, to license banayein (Pro = PC, Lite = Android phone):

```bash
node packages/license-tool/license-tool.mjs issue --key ~/.qrmenu-license/qrmenu-license-private.pem --device QRM-ABCD-EFGH-IJKL --edition pro --tables 20 --days 365 --customer "City Cafe"
```

Lifetime ke liye `--days 365` ki jagah `--lifetime`, ya tareekh ke liye `--expires 2027-12-31`. Jo `QRM1.…` key chhapti hai, woh customer ko bhejein. Check karne ke liye:

```bash
node packages/license-tool/license-tool.mjs verify "QRM1.…"
```

`qrmenu-license-private.pem` ki ek copy USB par rakhein. Yeh gum hui to purane customers ke liye naye license nahi ban sakenge.

## Section 15 checklist: Phase 6 ka status

Phase 6 ka asal kaam restaurant mein hai: 1 Lite aur 1 Pro restaurant, 2 hafte. Yeh session restaurant mein nahi ja sakta, is liye neeche do hisse hain: jo software mein bana aur test hua, aur jo pilot mein aap karenge.

| Item | Status |
|---|---|
| Spec "Support": Admin mein Support page (version, license, device code, server IP, aakhri errors) | ✅ Dono servers (Node + Kotlin) par `18-phase6` tests; browser (`p6-support.png`, Urdu `p6-support-ur.png`) |
| Spec "Support": "Export logs" zip, WhatsApp ke liye | ✅ Test zip kholta hai; WiFi password, PIN hash, token, private key nahi; browser mein asal download |
| Spec "Support": Version B remote support AnyDesk se | ✅ Support page par hidayat (sirf PC). AnyDesk khud install karna pilot ka kaam |
| Spec "Updates": internet ho to "Naya version available" (website ki JSON file) | ✅ Tests (naya/wahi/purana, cache, ghalat file) + browser (`p6-update-banner.png`) ek local "website" se |
| Spec "Updates": update hamesha backup ke baad | ✅ Installer/APK data badalne se pehle khud backup banata hai (Phase 3/4); Support page par "Make a backup now" + note |
| Pilot ke masle pakarna: staff feedback, error log | ✅ "Masla batayein" har role ke liye (test + `p6-feedback-*.png`); errors file mein, restart ke baad bhi |
| Pilot plan, rozana check, release ki shartein | ✅ [docs/pilot](docs/pilot/README.md) |
| Pehle ke saare tests | ✅ 257 pass; Kotlin host par 177/177; Phase 5 browser check dobara OK |
| **1 Lite + 1 Pro restaurant mein 2 hafte** | ⬜ Aap ka kaam: [docs/pilot/README.md](docs/pilot/README.md) |
| **Section 15 ke asal device wale box** (iPhone/Android browser, Xiaomi/Oppo/Vivo, Bluetooth/LAN printer par Urdu, WiFi band, PC restart, 8 ghante staff app) | ⬜ Pilot mein: [release-checklist.md](docs/pilot/release-checklist.md) |
| Masle theek karna, phir release | ⬜ Pilot ke baad |

Phase 6 mein ek purana CI masla bhi theek hua: Android emulator par `11-printing` ka "waiting job cancel" test kabhi kabhi us waqt cancel karta tha jab band printer ko dobara bheja ja raha tha (`409 printing right now`). Ab test us koshish ke khatam hone ka intezar karta hai.

## Section 15 checklist: Phase 5 ka status

Section 15 mein Phase 5 ke liye alag items kam hain. Neeche spec ke v1 features (Section 3) aur Section 15 ke jo items Phase 5 ko chhoote hain, dono hain. Har item dono servers (Node aur Kotlin) par contract tests se check hai.

| Item | Status |
|---|---|
| Table transfer aur merge (Waiter) | ✅ Tests + browser (`p5-waiter-*.png`). Customer ka phone naye table par chalta rehta hai |
| Takeaway aur delivery counter se | ✅ Tests + browser (`p5-cashier-*.png`). Bill, payment, day close mein shamil |
| Kitchen: har item ka alag tick | ✅ Tests + browser (`p5-kitchen-item-ticks.png`) |
| Kitchen: station filter (Grill, Pizza, Drinks) | ✅ Tests + browser (`p5-kitchen-station-grill.png`) |
| Cancel par "CANCEL" KOT | ✅ Order aur item dono cancel par; nakli printer par slip ka text check |
| Customer: table ka running bill | ✅ `GET /public/bill` + "See bill" (`p5-customer-bill.png`) |
| Reports: ghanta wise, waiter/staff wise, cancel aur discount + CSV/PDF | ✅ CSV tests mein; PDF browser print se |
| **Section 15**: "Cancel ka reason aur audit log entry" | ✅ Audit log screen (`p5-audit-log.png`): cancel, item cancel, discount, void, price change, delete, transfer, merge, license |
| License activation (offline, Ed25519) | ✅ `license-tool` se bani key dono servers par activate (test). Ghalat signature, doosra device, kharab key, expired key, ghalat edition reject |
| Trial 14 din; khatam par naye order band, bill/backup/reports chalte rahen | ✅ Test ghadi 14 din aage kar ke check karta hai |
| Tables ki limit, features flags | ✅ `LICENSE_LIMIT`; features key mein hain (abhi `all`) |
| Urdu RTL aur fonts offline | ✅ Saari nayi screens Urdu mein (`p5-license-ur.png`); browser check mein koi bahar ki request nahi |
| Pehle ke saare tests | ✅ 239 pass; Kotlin host par 163/163 |
| Asli restaurant mein v1 features | ⬜ Phase 6 (Pilot) |

![Kitchen: item ticks](docs/screenshots/p5-kitchen-item-ticks.png)

![Cashier: takeaway aur delivery](docs/screenshots/p5-cashier-tickets.png)

## Section 15 checklist: Phase 4 ka status

Version A ka server (Kotlin) aur APK GitHub Actions par bante aur test hote hain (tafseel: [packages/android-host](packages/android-host/README.md)).

| Item | Status |
|---|---|
| `tests/api-contract` ke saare tests Kotlin host par | ✅ PC ke JVM par **140/140** (CI job "Kotlin server on the JVM"); Android 14 emulator (3 GB RAM, 2 cores) par APK ke andar wale server par bhi **140/140** (CI run 48816671886) |
| Bundled web UI (APK ke andar, internet ke baghair) | ✅ `assets/web` + fonts; emulator par `/` aur saare routes chalte hain |
| Bluetooth printing (ESC/POS raster, Urdu) | 🟡 Code mojood: paired printers ki list, SPP socket, wahi raster slips (Urdu image). Emulator mein Bluetooth nahi hota, is liye asli printer par check baaqi |
| Setup checklist (battery, autostart, notifications, lock) | ✅ Server tab par; brand ke hisaab se autostart screen (Xiaomi, Oppo/Realme, Vivo, Infinix, Huawei, OnePlus…) |
| Backup share + restore (Owner PIN) | ✅ Android backup PC server par restore hota hai (CI har run mein check karta hai), aur ulta bhi |
| **Phase 4 gate**: sasti Android phone (3 GB RAM) par 15 tables, 4 ghante | 🟡 Emulator (3 GB RAM) par **asli raftaar, 4 ghante 35 minute**: 198 orders, 198 served, 97 bill paid, 0 missing, 0 double, kitchen p95 51 ms, phone status 1188/1188, 0 WebSocket drop. Us run ko script ne "FAIL" kaha kyun ke 2 dafa saari 15 tables bhari thin aur script ne 10 second se zyada intezar nahi kiya: yeh test script ki ghalti thi (ab woh table khaali hone ka intezar karta hai). Asli sasti phone par baaqi |
| Version A: phone 4 ghante screen off, server chalta rahe | 🟡 Emulator par screen band (`mWakefulness=Asleep`) + Doze `IDLE`, charger nikla hua: 4½ ghante server ne har order liya (upar wala run). Asli phone par 4 ghante baaqi |
| Version A: phone restart par khud start | 🟡 Code mojood (`BootReceiver`, autostart setting). Asli phone par check baaqi |
| Version A: Xiaomi/Oppo/Vivo mein se kam az kam ek phone par test | ⬜ Aap ke paas phone par baaqi (Pilot, Phase 6) |
| 50 orders/ghanta, 4 ghante (Version A: 30 phones) | ✅ Kotlin server (JVM), `--speed 60`: 200/200 orders, 0 errors, kitchen p95 5 ms (`docs/phase4-load/`). Emulator par asli raftaar se 4 ghante: 198 orders, sab served, 0 missing (upar dekhein) |
| Urdu RTL aur fonts offline | ✅ Wahi web UI; slips ke fonts APK ke andar |

## Section 15 checklist: Phase 3 ka status

| Item | Status |
|---|---|
| **Phase 3 gate**: saaf Windows PC par install se pehla order 15 minute mein | 🟡 Software wala hissa ✅: naye install se wizard → QR cards → pehla order script se 3 s, insaan ke liye kuch minute. Installer GitHub Actions par banta hai; saaf Windows PC par install karke ghari se check baaqi |
| Backup aur doosre device par restore | ✅ Contract tests: backup → bilkul naye server par restore → data + photos + PINs wapas; kharab / naye version ki files reject |
| Version B: PC restart ke baad server khud start | 🟡 Code mojood (Windows login item, `--hidden`, tray). Linux build par: crash ke baad 1.3 s mein khud restart ✅. Asli Windows restart par check baaqi |
| Firewall sahi (Private network) | 🟡 Installer rule banata hai (80, 8080, Private only) + Public network ki warning. Asli Windows par check baaqi |
| Staff app 8 ghante screen on | 🟡 `FLAG_KEEP_SCREEN_ON` + reconnect. APK GitHub Actions par banta hai; asli phone par 8 ghante baaqi |
| 50 orders/ghanta, 4 ghante, 200 phones | ✅ `--speed 60` run PASS (upar table) + `15-load` test har run mein. Asli raftaar (`--speed 1`) wala run ~1 ghanta chala (46 orders, 0 errors, memory 100 → 115 MB), phir container restart se ruk gaya. Poore 4 ghante restaurant ke PC par baaqi |
| Update se pehle backup, data mehfooz | ✅ Server tests (database version aur app version dono soorton mein) |

## Section 15 checklist: Phase 2 ka status

| Item | Status |
|---|---|
| **Phase 2 gate**: poore din ki mock service, hisaab match | ✅ `13-full-day` test + CSVs `docs/phase2-full-day` mein |
| 3 orders, ek bill | ✅ Contract test + browser (table 2: 2 orders, ek bill) |
| 10 haath se banaye bills, paisa paisa match | ✅ `10-hand-bills` (10 bills, API se) + shared unit tests + full-day test (35 bills) |
| Split payment: cash + card | ✅ Contract test + browser screenshot |
| Cashier apni had se zyada discount nahi de sakta | ✅ `DISCOUNT_LIMIT` test, PIN ke saath approval test, browser |
| Cancel ka reason zaroori + audit log | ✅ Contract test + server unit test (audit rows: cancel, void, discount, payment, paid) |
| Day close report = us din ke bills ka total | ✅ Contract test + full-day test |
| KOT sahi printer par (drinks → bar) | ✅ Contract test + browser (nakli printers ko slips mili) |
| Urdu note aur Urdu item naam saaf print | ✅ Raster image mein (preview `docs/screenshots/slip-*.png`). 🟡 Asli printer par check baaqi |
| Printer band: slip queue mein, alert, wapas aane par print | ✅ Contract test (printer band → on) + browser alert |
| 58 mm aur 80 mm dono | ✅ Render test (384 / 576 dots) + previews. 🟡 Asli printers par check baaqi |
| Windows USB printer | 🟡 Code mojood (Windows spooler), Windows PC par test baaqi |

## Section 15 checklist: Phase 1 ka status

| Item | Status |
|---|---|
| **Phase 1 gate**: 5 phones se ek saath order, sab kitchen par 1 second mein | ✅ Contract test (WebSocket) |
| Variant + 2 add-ons wala item, price sahi | ✅ Unit + contract test |
| Order kitchen par 1 second mein, beep ke saath | ✅ Live update test. Beep sound button dabane ke baad |
| 10 phones se ek hi waqt order, koi miss ya double nahi | ✅ Contract test (concurrency + `client_order_id`) |
| Out-of-stock karte hi menu se hat jaye, cart wala item reject ho | ✅ `menu.updated` + `ITEM_UNAVAILABLE` test, cart mein laal |
| Ghalat qr_token / band session ke token se order na ho | ✅ Contract tests |
| Approval mode ON: pehla order waiter approve kare | ✅ Contract test (`off` / `first` / `all`) + waiter screen |
| Preparing / Ready / Served customer phone par live | ✅ WebSocket test + order tracker |
| Waiter / paani / bill call 1 second mein, vibrate ke saath | ✅ Delivery test. Vibrate sirf Android browser par |
| Urdu UI RTL sahi, saare fonts internet ke baghair | ✅ Browser check: `dir=rtl`, 0 external requests |
| Bijli jaane jaisa test: restart par data poora | ✅ Server unit test |
| Android aur iPhone se QR scan, menu 3 second mein | 🟡 Emulator (iPhone 13 / Pixel 7) mein theek. Asli phones par check baaqi |
| WiFi 30 second band karke wapas: reconnect + beech ke orders | 🟡 Code + `since` test mojood. Asli WiFi band karke test baaqi |
| Cancel ka reason aur audit log | ✅ Phase 2 mein poora check (upar) |
| Bill / discount / tax hisaab | ✅ Phase 2 mein poora (upar) |
| Staff app 8 ghante, backup, installer, load test | ✅ / 🟡 Phase 3 checklist dekhein (upar) |
| **Phase 0 Android spike** (Ktor 8 ghante, Bluetooth Urdu slip) | ⏭ Asli Android phone aur printer chahiye. Phase 4 mein |

## Folder layout

```
packages/shared        types, contract (ENDPOINTS), bill.ts, money.ts, permissions.ts, events.ts
packages/shared        ... slip.ts (KOT / bill / Z-report slip layout)
packages/server-node   src/app.ts (server), routes/, repo/, migrations.ts, hub.ts (WebSocket), seed.ts
                       src/print/ (render.ts image, escpos.ts, transport.ts LAN/USB, queue.ts, jobs.ts)
                       src/backup.ts (backup / restore), routes/system.ts (setup wizard, backups)
                       src/license.ts (device code, trial, Ed25519 license check)
                       src/errorlog.ts, src/update.ts, routes/support.ts (Phase 6: Support page, feedback, updates)
packages/web           src/pages/{customer,kitchen,waiter,cashier,admin,staff}, src/lib (api, live, i18n, auth)
packages/desktop       src/main.ts (tray app), src/server-entry.ts, build/installer.nsh, scripts/stage.mjs
packages/staff-app     www/index.html (connect page), android/ (Capacitor project, MainActivity.java)
packages/android-host  server/ (Kotlin server), jvm/ (PC runner + tests), app/ (Android app), scripts/
packages/license-tool  license-tool.mjs (keygen / issue / verify / device): sirf aap ke PC par chalayein
tests/api-contract     specs/*.test.ts
docs/INSTALL-GUIDE.md  install aur rozana istemaal ki guide (Roman Urdu), saath PDF
docs/pilot             pilot plan, daily log, release checklist, latest.json (update feed)
```
