# Phase 6: Pilot plan (2 hafte, 1 Lite + 1 Pro restaurant)

Spec Section 14, Phase 6: "Pilot: 1 Lite aur 1 Pro restaurant mein 2 hafte chalayein, masle theek karein, phir release."

Software mein pilot ke liye yeh cheezein ab maujood hain:

| Cheez | Kahan | Kaam |
|---|---|---|
| **Support page** | Admin → Support (sirf Owner) | Version, license, device code, server IP, database size, aakhri backup, aakhri 50 errors, staff ke pegham, update ki halat |
| **Export logs** | Support page ka button | Ek chhoti zip (support.json, errors.jsonl, feedback.json, settings, printers, aakhri 100 print jobs) jo WhatsApp par bheji ja sake. Is mein PIN, token, license key, secret.key, WiFi password ya customer ke phone number **nahi** hote. |
| **"Masla batayein" button** | Har staff screen ke upar (waiter, kitchen, cashier, admin) | Staff wahin se problem / idea / sawal likh de; screen ka naam aur waqt saath save hota hai. Owner Support page par dekhta hai. |
| **Error log** | Server ke data folder mein `logs/errors.jsonl` | Har 500 error, printer ka band hona, backup fail, crash. 1 MB par purani file `errors.1.jsonl` ban jaati hai. |
| **Update check** | Admin → Support → Updates, aur Owner ko Admin mein hari patti | Internet ho to website ki ek JSON file padhta hai (6 ghante mein ek dafa). Khud kuch download ya install nahi karta. |
| **AnyDesk** | Sirf Version B | Support page par likha hai: AnyDesk number sirf IronicXsoft ko dein. |

---

## 1. Restaurant chunna

| | Lite (Version A) | Pro (Version B) |
|---|---|---|
| Server | Ek Android phone (charger par, counter ke paas) | Counter ka Windows PC |
| Size | 6 se 12 tables | 12 se 30 tables |
| Printer | 1 Bluetooth 58mm ya 80mm | Kitchen LAN/USB + bill printer (bar printer ho to behtar) |
| Zaroori | Owner har shaam 5 minute de sake | UPS lagi ho, PC raat ko band ho sakta hai (subah khud start ka test) |

Dono jagah: ek din mein kam az kam 40 orders, aur owner WhatsApp par jaldi jawab de.
Kam az kam ek restaurant Urdu UI istemaal kare. Version A ke liye **Xiaomi, Oppo ya Vivo** phone ho (spec Section 15).

## 2. Install se pehle (ghar par, 1 ghanta)

- [ ] Naya installer / APK GitHub Actions se banayein (Windows: "QR Menu - Windows installer", Android: "QR Menu - Android host app"), aur apne PC par ek dafa chala kar dekhein.
- [ ] License: trial 14 din ka hai, pilot 2 hafte. Margin ke liye 30 din ka pilot license dein:
  ```bash
  node packages/license-tool/license-tool.mjs issue --key ~/.qrmenu-license/qrmenu-license-private.pem --device QRM-XXXX-XXXX-XXXX --edition lite --tables 12 --days 30 --customer "Pilot: <restaurant>"
  ```
  (Device code restaurant mein install ke baad Admin → License se milega. Private key sirf aap ke PC par.)
- [ ] Menu ki list (Urdu naam ke saath), tables ki tadaad, staff ke naam, printer ke model pehle se le lein.
- [ ] Ek USB drive saath le jayein (Version B ka doosra backup folder).

## 3. Install ka din (Day 0)

**Version B (PC):**
1. Installer chalayein, setup wizard poora karein (restaurant ka naam, Owner PIN, tables, printers).
2. Router mein PC ko **fixed IP** dein (DHCP reservation). Phir Admin → Tables & QR se QR cards chhapein.
3. Admin → System → Backups: doosra folder USB drive par set karein.
4. PC restart kar ke dekhein: server khud chale, phone se menu khule (firewall).
5. AnyDesk install karein aur ID apne paas likh lein.

**Version A (Android):**
1. APK install karein, app kholein, setup wizard poora karein.
2. Battery optimization band, app ko "Autostart" ki ijazat (Xiaomi/Oppo/Vivo settings), phone charger par.
3. Router mein phone ko fixed IP dein, phir QR cards chhapein.
4. Bluetooth printer pair karein, Admin → Printers → Test print.
5. Phone restart kar ke dekhein: server khud chale.

**Dono:** har role ke liye 20-30 minute training (waiter, kitchen, cashier, owner). Har staff ko "Masla batayein" button dikhayein: "jo bhi ajeeb lage, yahan likh dein".
Pehle din 2-3 ghante restaurant mein rahein.

## 4. Rozana check (aap, 5 minute, WhatsApp ya AnyDesk par)

Owner se shaam ko Support page ki screenshot ya "Export logs" zip mangwayein. Phir [daily-log.md](daily-log.md) mein likhein:

- [ ] **Aakhri errors:** koi naya `error` (laal) hai? `warn` (peela) printer ke band hone ka ho to dekhein ke job baad mein chhapi ya nahi.
- [ ] **Staff ke pegham:** har pegham ka jawab owner ko agle din tak.
- [ ] **Aakhri backup:** aaj ki tareekh ka ho. "Kabhi nahi" ya purana ho to foran dekhein.
- [ ] **Day close:** kal ka din band hua aur report ka jor sahi tha?
- [ ] **Orders:** aaj kitne orders, koi miss ya double ki shikayat?
- [ ] **License / trial** ke din baaqi.

## 5. Masle ki darja bandi

| Darja | Misaal | Jawab | Fix |
|---|---|---|---|
| **P1** | Orders kitchen tak nahi ja rahe, server band, data gum, bill ghalat | 30 minute mein call/AnyDesk | Usi din. Zaroorat ho to purana version wapas + backup restore. |
| **P2** | Printer baar baar ruk jata hai, ek screen reconnect nahi hoti, Urdu ghalat chhapti hai | Usi din | 2-3 din mein naya build |
| **P3** | Label ka lafz, rang, button ki jagah, chhoti khwahish | Hafte mein | Release se pehle ya v1.1 |

Har masla [daily-log.md](daily-log.md) ke "Masle" table mein: kab, kya hua, kis screen par, logs zip ka naam, darja, kya fix kiya, kis version mein.

## 6. Do hafte ka plan

| Din | Kaam |
|---|---|
| 0 | Install + training (upar) |
| 1-2 | Rozana visit ya call. Har P1/P2 foran. |
| 3 | Pehla fix build (agar zaroori) aur update ka asal test: Support page par "Naya version" → backup → install → data wahi. |
| 7 | Hafte ka review owner ke saath: kya acha, kya bura, staff ke pegham. Section 15 checklist ke real-device items yahan tick karein ([release-checklist.md](release-checklist.md)). |
| 8-13 | Sirf zaroori fixes. Naye features nahi. |
| 14 | Aakhri review + sign-off. |

## 7. Release ki shartein (sab "haan" hon)

- [ ] 14 din mein koi order gum ya double nahi hua (dono restaurants).
- [ ] Koi data loss nahi; kam az kam ek dafa asal backup **doosre device par restore** kar ke dekha.
- [ ] Koi P1 khula nahi, koi P2 7 din se purana nahi.
- [ ] [release-checklist.md](release-checklist.md) ke saare box dono versions par tick.
- [ ] Ek update pilot ke dauran install hua aur data safe raha.
- [ ] Dono owners pilot ke baad bhi chalana chahte hain.

## 8. Release karna

1. Version barhayein: `packages/server-node/src/config.ts` (`SERVER_VERSION`), `packages/desktop/package.json`, `packages/android-host/gradle.properties` (`appVersionName`, aur `appVersionCode` ek barhayein), web `package.json`.
2. GitHub Actions se installer aur APK banayein (signed). APK ke liye apni release keystore istemaal karein, debug key nahi.
3. Dono files apni website par upload karein.
4. Website par `latest.json` update karein ([latest.json](latest.json) jaisa). Restaurants ke Support page par "Naya version available" aa jayega.
5. Pehli release se pehle `packages/shared/src/release.ts` mein `UPDATE_FEED_URL` mein `latest.json` ka pata likh kar build karein (PC par `QRMENU_UPDATE_URL` environment variable bhi chal jata hai).

### Update feed (`latest.json`)

```json
{
  "version": "1.0.1",
  "released": "2027-02-01",
  "notes_en": "Fixes from the pilot",
  "notes_ur": "پائلٹ کے مسائل ٹھیک",
  "url_pc": "https://<aap ki website>/IronicXsoft-QRMenu-Setup-1.0.1.exe",
  "url_android": "https://<aap ki website>/IronicXsoft-QRMenu-Server-1.0.1.apk"
}
```

- `version` semver ho (`1.0.1`, `1.1.0-rc.1`). Sirf bara version "available" dikhta hai.
- Links sirf `https://` ya `http://` hon; ghalat file par app "update file theek nahi" dikhati hai aur kuch nahi karti.
- Server is file ke ilawa kuch nahi bhejta (na device code, na license, na data).
- Internet na ho to Support page par sukoon se likha aata hai: "Check nahi ho saka: internet nahi hai."

## 9. Pilot mein kya **nahi** hota

- App khud update download ya install nahi karti. Owner "Download" dabata hai, aur naya installer / APK purane ke upar lagta hai; woh data badalne se pehle khud backup banata hai (Phase 3/4).
- Logs khud kahin nahi jaate. Owner "Export logs" se zip bana kar khud bhejta hai.
