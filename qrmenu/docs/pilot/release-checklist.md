# Release checklist (spec Section 15), pilot sign-off

Spec: "Release se pehle har box tick ho. Version A aur B dono par alag alag chalayein."

"Automatic" column batata hai ke repo ka kaun sa test yeh cheez pehle se check karta hai (har commit par CI mein).
Pilot ke dauran **asal devices** par dono versions ke box khud tick karein, tareekh aur naam ke saath.

| # | Item | Automatic (repo) | Version B (PC) | Version A (Android) |
|---|---|---|---|---|
| **Ordering** |||||
| 1 | Android aur iPhone ke browser se QR scan, menu 3 second mein | Playwright (Pixel 7 / iPhone 13 emulation), menu ETag; asal phone nahi | ☐ | ☐ |
| 2 | Variant + 2 add-ons, price sahi | `04-ordering`, `shared/bill.test.ts` | ☐ | ☐ |
| 3 | Order kitchen par 1 second mein, beep ke saath | `07-websocket` (waqt naapta hai); beep ke liye browser pehle ek tap maangta hai | ☐ | ☐ |
| 4 | 10 phones ek saath, koi miss ya double nahi | `04-ordering`, `15-load` | ☐ | ☐ |
| 5 | Out-of-stock foran menu se hate, cart wala item reject | `04-ordering`, `07-websocket` | ☐ | ☐ |
| 6 | Ghalat qr_token / band session se order nahi | `04-ordering` | ☐ | ☐ |
| 7 | Approval mode: pehla order waiter approve kare | `05-staff-orders` | ☐ | ☐ |
| **Kitchen aur waiter** |||||
| 8 | Preparing / Ready / Served customer phone par live | `07-websocket` | ☐ | ☐ |
| 9 | Waiter / paani / bill call 1 second mein, vibrate ke saath | `07-websocket`; vibrate sirf Android browser par | ☐ | ☐ |
| 10 | WiFi 30 second band, phir khud reconnect aur beech ke orders | reconnect code + test; asal WiFi band kar ke **pilot mein** | ☐ | ☐ |
| 11 | Staff app 8 ghante screen on | sirf asal phone | ☐ | ☐ |
| **Bill aur paisa** |||||
| 12 | Ek session ke 3 orders, ek bill | `09-billing` | ☐ | ☐ |
| 13 | 10 mukhtalif bills haath ke hisaab se match | `10-hand-bills` | ☐ | ☐ |
| 14 | Split payment (cash + card) | `09-billing` | ☐ | ☐ |
| 15 | Cashier limit se zyada discount nahi | `09-billing` | ☐ | ☐ |
| 16 | Cancel ka reason aur audit log | `05-staff-orders`, `17-phase5` | ☐ | ☐ |
| 17 | Day close report = us din ke bills ka jor | `12-days-reports`, `13-full-day` | ☐ | ☐ |
| **Printing** |||||
| 18 | KOT sahi printer par (drinks bar, khana kitchen) | `11-printing` (nakli LAN printer) | ☐ | ☐ |
| 19 | Urdu note aur Urdu naam saaf chhapen | raster render test; asal printer **pilot mein** | ☐ | ☐ |
| 20 | Printer band: job queue mein, alert, on hone par chhap jaye | `11-printing`; ab Support page ke error log mein bhi | ☐ | ☐ |
| 21 | 58mm aur 80mm dono | `11-printing` | ☐ | ☐ |
| **System** |||||
| 22 | Bijli jaane jaisa test: restart par data poora | `server-node` unit test (server zabardasti band) | ☐ | ☐ |
| 23 | Backup aur doosre device par restore | `14-setup-backup` | ☐ | ☐ |
| 24 | Version B: PC restart ke baad server khud chale, firewall theek | installer CI build; asal Windows PC **pilot mein** | ☐ | n/a |
| 25 | Version A: 4 ghante screen off, server chalta rahe; restart par khud start | Android 14 emulator 4h35m (Doze) | n/a | ☐ |
| 26 | Version A: Xiaomi / Oppo / Vivo phone par test | sirf asal phone | n/a | ☐ |
| 27 | Urdu RTL sahi, saare fonts internet ke baghair | Playwright e2e (bahar ki koi request nahi) | ☐ | ☐ |
| 28 | 50 orders/ghanta, 4 ghante load test (B: 200 phones, A: 30) | `scripts/load-test.mjs` (B), emulator run (A) | ☐ | ☐ |
| **Phase 6 (pilot)** |||||
| 29 | Support page: version, license, device code, server IP, aakhri errors | `18-phase6` | ☐ | ☐ |
| 30 | "Export logs" zip WhatsApp par bheji ja sake, koi secret nahi | `18-phase6` | ☐ | ☐ |
| 31 | "Naya version available" (internet ho to), update backup ke baad | `18-phase6`; asal update **pilot ke din 3** | ☐ | ☐ |
| 32 | Version B remote support AnyDesk se | sirf asal PC | ☐ | n/a |

**Sign-off**

| | Version B | Version A |
|---|---|---|
| Restaurant | | |
| Pilot ke din | | |
| Tick kiye | __ / 30 | __ / 29 |
| Naam aur tareekh | | |
