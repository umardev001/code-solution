# IronicXsoft QR Menu

Offline restaurant QR ordering system: customer table par lagi QR scan karta hai, restaurant ke
WiFi par menu khulta hai, order seedha kitchen screen par jata hai. **Internet ki zaroorat nahi.**

Is repo mein abhi **Version B (Desktop + Mobile): Phase 0, 1 aur 2** (spec Section 14) hai:
Phase 1 = QR ordering, kitchen, waiter, admin. Phase 2 = bill, discount, tax, service charge, payments,
printing (KOT + bill, ESC/POS raster, Urdu), print queue, day open/close (Z-report), reports.

| Hissa | Kya hai |
|---|---|
| `packages/shared` | TypeScript types, zod schemas, **API contract** (Section 7) → `openapi.json`, **bill calculation** (Section 5) + unit tests, roles/permissions (Section 4) |
| `packages/server-node` | Fastify + ws + better-sqlite3 server: migrations (Section 6), staff PIN login, menu, tables, QR cards, customer ordering, kitchen board, WebSocket events, photo upload, bills, payments, business day, reports, printing (`src/print/`) |
| `packages/web` | React + Vite + TypeScript + Tailwind UI: `/t/:table` (customer), `/kitchen`, `/waiter`, `/cashier`, `/admin`, `/login`. English/Urdu (RTL). Saare fonts bundle mein (koi CDN nahi) |
| `tests/api-contract` | Har endpoint ke HTTP tests. Yahi tests Phase 4 mein Android (Ktor) host par bhi chalenge |
| `scripts/e2e-screenshots.mjs` | Browser (Playwright) se Phase 1 flow + screenshots + offline check |
| `scripts/e2e-cashier.mjs` | Browser se Phase 2 flow: bill, discount, payment, printers (2 nakli printer + 1 band), day close |
| `docs/screenshots` | Customer, kitchen, waiter, cashier, admin ke screenshots, slip previews (`slip-*.png`), QR cards ka PDF |
| `docs/phase2-full-day` | Phase 2 gate ka hisaab: poore din ke bills aur order lines CSV mein, Excel se match karne ke liye |

![Kitchen board](docs/screenshots/kitchen-board.png)

![Cashier: bill aur payment](docs/screenshots/cashier-payment-change.png)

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

Aakhri run: **193 tests pass**: shared 53, server 16, API contract 124 (81 endpoints). Contract tests apna server khud chalate hain. Kisi chalte server par chalane ke liye `API_BASE_URL=http://host:port` dein (us server par `QRMENU_TEST_API=1` hona chahiye).

- `tests/api-contract/specs/zz-coverage.test.ts` check karta hai ke contract ka **har endpoint** kam az kam ek test mein hit hua.
- `08-roles.test.ts`: har staff endpoint par har ghalat role ko `FORBIDDEN`, aur bina token `UNAUTHORIZED`.
- `07-websocket.test.ts` mein **Phase 1 gate**: 5 phones ek saath order karein, sab kitchen par 1 second ke andar.
- `09-billing.test.ts`: bill, discount limits, approval PIN, void, split payment, table free.
- `10-hand-bills.test.ts`: 10 bills jin ka har number haath se nikala gaya (comments mein hisaab).
- `11-printing.test.ts`: KOT routing (drinks bar printer par), printer band ho to queue + retry, 58/80 mm.
- `12-days-reports.test.ts`: day open/close, Z-report, summary/items report + CSV.
- `13-full-day.test.ts`: **Phase 2 gate**, neeche dekhein.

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
8. **Reports (Phase 2)**: summary aur items, dono CSV ke saath (UTF-8 BOM, Excel mein Urdu theek). Cashier sirf aaj ka din dekh sakta hai. Hourly, staff, cancellations reports, CANCEL KOT, `GET /public/bill` aur audit log screen spec mein v1 hain: Phase 5.
9. **Takeaway bill** Phase 5 mein. Backup / restore Phase 3 mein.
10. **Bluetooth printer** sirf Android host (Phase 4) par. PC server par Bluetooth printer save to hota hai magar uski slip "permanent error" deti hai.
11. **Slip language** setting (`slip_lang`: both / en / ur). KOT par kabhi qeemat nahi hoti.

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
| Staff app 8 ghante, backup, installer, load test | ⏭ Phase 3 / 4 ka kaam |
| **Phase 0 Android spike** (Ktor 8 ghante, Bluetooth Urdu slip) | ⏭ Asli Android phone aur printer chahiye. Phase 4 mein |

## Folder layout

```
packages/shared        types, contract (ENDPOINTS), bill.ts, money.ts, permissions.ts, events.ts
packages/shared        ... slip.ts (KOT / bill / Z-report slip layout)
packages/server-node   src/app.ts (server), routes/, repo/, migrations.ts, hub.ts (WebSocket), seed.ts
                       src/print/ (render.ts image, escpos.ts, transport.ts LAN/USB, queue.ts, jobs.ts)
packages/web           src/pages/{customer,kitchen,waiter,cashier,admin,staff}, src/lib (api, live, i18n, auth)
tests/api-contract     specs/*.test.ts
```
