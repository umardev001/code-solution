# IronicXsoft QR Menu

Offline restaurant QR ordering system: customer table par lagi QR scan karta hai, restaurant ke
WiFi par menu khulta hai, order seedha kitchen screen par jata hai. **Internet ki zaroorat nahi.**

Is repo mein abhi **Version B (Desktop + Mobile): Phase 0 + Phase 1** (spec Section 14) hai:

| Hissa | Kya hai |
|---|---|
| `packages/shared` | TypeScript types, zod schemas, **API contract** (Section 7) → `openapi.json`, **bill calculation** (Section 5) + unit tests, roles/permissions (Section 4) |
| `packages/server-node` | Fastify + ws + better-sqlite3 server: migrations (Section 6), staff PIN login, menu, tables, QR cards, customer ordering, kitchen board, WebSocket events, photo upload |
| `packages/web` | React + Vite + TypeScript + Tailwind UI: `/t/:table` (customer), `/kitchen`, `/waiter`, `/admin`, `/login`. English/Urdu (RTL). Saare fonts bundle mein (koi CDN nahi) |
| `tests/api-contract` | Har endpoint ke HTTP tests. Yahi tests Phase 4 mein Android (Ktor) host par bhi chalenge |
| `scripts/e2e-screenshots.mjs` | Browser (Playwright) se poora flow + screenshots + offline check |
| `docs/screenshots` | Customer menu, kitchen board, waiter, admin ke screenshots + QR cards ka PDF |

![Kitchen board](docs/screenshots/kitchen-board.png)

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
| Sana (Cashier) | cashier | 3333 | /waiter (cashier screen Phase 2 mein) |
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

Aakhri run: **143 tests pass**: shared 42, server 8, API contract 93. Contract tests apna server khud chalate hain. Kisi chalte server par chalane ke liye `API_BASE_URL=http://host:port` dein (us server par `QRMENU_TEST_API=1` hona chahiye).

- `tests/api-contract/specs/zz-coverage.test.ts` check karta hai ke contract ka **har endpoint** kam az kam ek test mein hit hua.
- `08-roles.test.ts`: har staff endpoint par har ghalat role ko `FORBIDDEN`, aur bina token `UNAUTHORIZED`.
- `07-websocket.test.ts` mein **Phase 1 gate**: 5 phones ek saath order karein, sab kitchen par 1 second ke andar.

Browser check (Playwright + Chromium chahiye):

```bash
QRMENU_DATA_DIR=/tmp/qr npm run seed:demo
QRMENU_DATA_DIR=/tmp/qr PORT=8080 npm start
node scripts/e2e-screenshots.mjs docs/screenshots 2
```

Yeh script customer order, kitchen (live update), waiter, admin aur Urdu menu chalata hai. Har console error aur **server ke ilawa kisi bhi host ki request** report karta hai (offline check).

## Rules jo code mein lagay hain

- **Paisa integer paisa mein**: Rs 550 = `55000`. Tax aur service charge **basis points** mein: 16% = `1600`. Kahin float nahi. Rounding BigInt se half-up.
- **Qeemat hamesha database se**: order mein sirf `item_id`, `variant_id`, add-on ids aur qty jati hain. Phone se `price` bhejein to `VALIDATION_ERROR` (schemas `.strict()`). Order lines par naam aur qeemat ka snapshot save hota hai.
- **Offline**: fonts (Poppins, Noto Nastaliq Urdu) `@fontsource` se `dist/assets` mein bundle. Icons inline SVG. Beep Web Audio se bana hai, koi sound file nahi. QR codes server par bante hain.
- **Security**: PIN scrypt hash; tokens HMAC-SHA256 se signed. PIN/role badalne par purane tokens band. 5 ghalat PIN par 5 minute lock. Customer token sirf apni table aur session ke liye. Rate limits: ek session se 20 second mein ek order, ek order mein max 30 items, ek phone se ek ghante mein 10 calls.
- **Bijli jaye to data mehfooz**: SQLite WAL + `synchronous=FULL`. Test: server zabardasti band, phir data check.
- **WiFi gaya to**: screens 2–5 second mein khud reconnect karti hain. Phir `GET /orders?since=` se beech ke orders le leti hain.

## Spec se farq / izafe (Phase 4 Android host ko bhi yahi karna hai)

1. **Rate fields basis points mein**: `tax_rate_bp`, `service_charge_bp`, `discount_limits.cashier_bp/manager_bp`. Spec mein `tax_rate` / `service_charge_rate` hain. Integer rakhne ke liye naam badla.
2. **Naya endpoint `GET /api/v1/items`** (kitchen, cashier+): saare items, out-of-stock samet, kitchen ke "Out of stock" panel ke liye. Section 7 mein aisa staff endpoint nahi tha, aur `/public/menu` khatam shuda items chhupa leta hai.
3. **Business day khud khulta hai** pehle order par. `day_no` us din ka order number hai. `/days/open` aur `/days/close` Phase 2 mein.
4. **Table free karna (Phase 1)**: sirf tab jab koi order active na ho (`ACTIVE_ORDERS`). Bill paid hone ka rule Phase 2 mein.
5. **Test-only API**: `POST /api/v1/__test__/reset` aur `POST /api/v1/__test__/clock`, sirf `QRMENU_TEST_API=1` par.
6. **`/cashier`** abhi placeholder hai (bill, discount, payment, printing Phase 2).
7. **Browser rules**: browser pehle tap ke baghair awaz nahi chalne deta, isliye kitchen/waiter par "Tap to turn on sound" button hai. Screen on (Wake Lock) aur vibration sirf HTTPS / Android par chalte hain. Spec ke mutabiq iska hal Phase 3 ka Staff APK hai.
8. Dashboard par "Sales today" accepted orders ka total hai, tax se pehle. Asal bill aur reports Phase 2 mein.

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
| Cancel ka reason aur audit log | 🟡 Phase 1 mein ban gaya (reason zaroori + audit row). Poora check Phase 2 ke saath |
| Bill / discount / tax hisaab | 🟡 Section 5 ka calculation + 15 haath se check kiye bills (unit tests). Bill screen Phase 2 |
| Staff app 8 ghante, printing, backup, installer, load test | ⏭ Phase 2 / 3 / 4 ka kaam |
| **Phase 0 Android spike** (Ktor 8 ghante, Bluetooth Urdu slip) | ⏭ Asli Android phone aur printer chahiye. Phase 4 mein |

## Folder layout

```
packages/shared        types, contract (ENDPOINTS), bill.ts, money.ts, permissions.ts, events.ts
packages/server-node   src/app.ts (server), routes/, repo/, migrations.ts, hub.ts (WebSocket), seed.ts
packages/web           src/pages/{customer,kitchen,waiter,admin,staff}, src/lib (api, live, i18n, auth)
tests/api-contract     specs/*.test.ts
```
