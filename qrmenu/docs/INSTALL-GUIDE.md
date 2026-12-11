# IronicXsoft QR Menu: Install aur istemaal ki guide (step by step)

Yeh guide restaurant mein system lagane wale ke liye hai (aap ya aap ka technician), aur Owner, Waiter,
Kitchen aur Cashier ke rozana kaam ke liye bhi. Internet ki zaroorat **nahi**: sab kuch restaurant ke WiFi par chalta hai.

> **Pehle yeh parhein: license.** Yeh build abhi sirf **14 din ka free trial** chalati hai. Is mein license ki
> public key abhi nahi daali gayi. 14 din ke baad naye orders ruk jate hain (bill, payment, reports aur
> backup chalte rehte hain, data nahi mitta). Kisi restaurant mein asal kaam se pehle **Hissa 11** ke mutabiq
> license key banayein aur naya installer / APK banayein.

---

## Hissa 1: Kaunsa version?

| | **Version B (Pro)** | **Version A (Lite)** |
|---|---|---|
| Server kya hai | Counter ka **Windows PC** (Windows 10 ya 11, 64-bit) | Ek **Android phone / tablet** (Android 9 ya naya) |
| Kis ke liye | 12 se 30+ tables, kitchen + bill printer | 6 se 12 tables, 1 Bluetooth printer |
| Install file | `IronicXsoft-QRMenu-Setup-0.1.0.exe` | `IronicXsoft-QRMenu-Server-0.1.0.apk` |
| Phones kya kholte hain | `http://<PC ka IP>` (jaise `http://192.168.1.50`) | `http://<phone ka IP>:8080` (jaise `http://192.168.1.60:8080`) |

**Dono ke liye zaroori:**

- Ek **WiFi router**. Internet laga ho ya na ho, farq nahi parta.
- Staff ke phone / tablet: Android par **Staff app** (`IronicXsoft-QRMenu-Staff-0.1.0.apk`, Android 8 ya naya),
  ya koi bhi phone / tablet ka browser (Chrome, Safari).
- Printer (marzi par): 58mm ya 80mm thermal printer. PC ke saath LAN/WiFi ya USB; Android ke saath Bluetooth.
  Printer na ho to bhi orders kitchen screen par aate hain.

---

## Hissa 2: Files kahan se lein

| File | Kya hai | Kahan install |
|---|---|---|
| `IronicXsoft-QRMenu-Setup-0.1.0.exe` | Windows server (Version B) | Counter ka PC |
| `IronicXsoft-QRMenu-Server-0.1.0.apk` | Android server (Version A) | Server wala phone |
| `IronicXsoft-QRMenu-Staff-0.1.0.apk` | Staff app (dono versions) | Waiter, kitchen, cashier ke Android phones |
| `ironicxsoft-qrmenu-*.zip` | Poora source code | Sirf developer ke liye |

Installer aur APK **GitHub Actions** par bante hain:

1. Browser mein GitHub par login karein aur repo `code-solution` kholein → upar **Actions** tab.
2. Left side par workflow chunein:
   - **QR Menu - Windows installer** (PC ka installer),
   - **QR Menu - Android host app** (server APK),
   - **QR Menu - Staff app APK** (staff app).
3. Sab se upar wala **hara (✓)** run kholein → page ke neeche **Artifacts** → naam par click. Ek zip download hogi.
4. Zip kholein (right click → Extract All). Andar `.exe` ya `.apk` file hai.

Artifacts 30 din baad GitHub se mit jate hain. Phir naya banane ke liye: wahi workflow → **Run workflow** →
branch chunein → **Run workflow**. Installer ~15 minute, APK ~8 minute, server APK tests ke saath ~30 minute.

---

## Hissa 3: Version B install (Windows PC)

**Step 1: Router aur PC tayyar karein**
- PC ko router se LAN cable (behtar) ya WiFi se jorein.
- Router ki settings mein is PC ko **fixed IP** dein (DHCP reservation / "Address reservation"). Is ka faida:
  QR cards par PC ka address chhapta hai, IP badla to cards kaam nahi karenge.
- Agar customers ke liye **Guest WiFi** hai to router mein "client isolation / AP isolation" **OFF** karein,
  warna phones PC tak nahi pohanch sakenge.

**Step 2: Installer chalayein**
1. `IronicXsoft-QRMenu-Setup-0.1.0.exe` par double click.
2. Agar neela "Windows protected your PC" aaye: **More info** → **Run anyway**. (Installer par abhi code-signing
   certificate nahi hai, is liye Windows yeh dikhata hai.)
3. Windows ijazat maange ("Do you want to allow this app…?") → **Yes**.
4. Install folder wahi rehne dein → **Install** → **Finish**.

Installer khud yeh karta hai: firewall mein port 80 aur 8080 kholta hai (sirf Private network par), Desktop aur
Start menu par shortcut banata hai, aur app ko **Windows ke saath start** par laga deta hai.

**Step 3: Setup wizard (pehli dafa, ~5 minute)**

App khulte hi setup wizard aata hai (sirf isi PC par chalta hai, phone se nahi). **Start setup** dabayein:

1. **Your restaurant:** naam (English, aur chahein to Urdu), address aur phone (bill par chhapte hain).
2. **Tables:** kitni tables par QR card hoga (number 1, 2, 3… milte hain). **Start with a sample menu** on rakhein
   to 13 namoone ke items milte hain (baad mein badal lein); off karein to khaali menu.
3. **Owner login:** apna naam aur naya PIN (4 se 6 digit, **1234 nahi**). Yeh PIN sirf aap jaanein.
4. **Customer WiFi:** WiFi ka naam aur password. Har table card par WiFi ka QR bhi chhapta hai.
5. **Printers (optional):** LAN printer ka IP (printer ka self-test page chhap kar dekhein). Baad mein bhi add ho sakta hai.
6. **Check and finish** → **Finish setup**.
7. **Ready!** screen par **Print QR cards** (Hissa 6.3 dekhein).

**Step 4: Network "Private" karein**

Agar app bataye ke WiFi **Public** hai, to wahi button dabayein (Windows ijazat maangega → **Yes**). Public network
par phones PC tak nahi pohanchte.

**Step 5: Check karein**
1. Ek phone isi WiFi par jorein, kisi table card ka menu QR scan karein. Menu khulna chahiye.
2. PC **restart** karein. Login ke baad server khud chalna chahiye (tray mein icon), aur phone par menu dobara khule.

**Step 6: Backup ki doosri jagah**

Admin → **System** → **Backups** → "Copy every backup to" mein USB drive ka folder likhein (jaise `E:\QRMenuBackups`)
→ **Save folder**. Hissa 8 dekhein.

**Tray icon (ghari ke paas)**
- Window band karne se app band **nahi** hoti; server chalta rehta hai.
- Tray icon par right click: phones ka address (click = copy), Admin / Cashier / Kitchen kholna, backups folder,
  server restart. Asal mein band karna ho to **Quit QR Menu**. Restaurant khula ho to band na karein.
- PC sleep mein nahi jata jab tak app chal rahi hai. UPS lagayein.

Data yahan hai: `C:\ProgramData\IronicXsoft\QRMenu` (uninstall ya update par mitta nahi).

---

## Hissa 4: Version A install (Android phone server)

**Step 1: APK install karein**
1. `IronicXsoft-QRMenu-Server-0.1.0.apk` phone par bhejein (WhatsApp, USB ya Google Drive) aur file par tap karein.
2. "Install unknown apps" ka sawal aaye to us app ko ijazat dein jis se file khol rahe hain → **Install**.

**Step 2: Pehli dafa app kholein (QR Menu Server)**
- **Notifications** ki ijazat → **Allow**.
- **Battery optimization** se bahar rehne ka sawal → **Allow**. Yeh zaroori hai, warna screen band hone par server ruk sakta hai.

**Step 3: Setup wizard**

App ke **Admin** tab mein wahi setup wizard khulta hai jo Hissa 3, Step 3 mein hai. Same tarah poora karein.

**Step 4: Phone setup checklist (bohat zaroori)**

**Server** tab par **Phone setup** list ka har kaam karein:

| Kaam | Kaise |
|---|---|
| Battery optimization band | **Allow** |
| Autostart ON (Xiaomi, Oppo, Vivo, Realme, Infinix) | **Open** → list mein QR Menu Server on karein |
| Battery saver: No restrictions | **Open** → App info → Battery → **No restrictions / Unrestricted** |
| Recent apps mein lock | Recent apps kholein, QR Menu Server ke card ko daba kar **Lock** |

Phone ko **charger par** aur router ke qareeb rakhein. Router mein is phone ko **fixed IP** dein (Hissa 3, Step 1 jaisa).

**Step 5: Bluetooth printer**
1. Printer on karein. Phone ki **Settings → Bluetooth** mein printer pair karein (PIN aksar `0000` ya `1234`).
2. App → Admin → **Printers** → **+ Printer** → Connection: **Bluetooth (Android app)** → list mein printer par tap.
3. Paper width (58 ya 80mm) chunein, **Prints** mein bill aur kitchen dono → Save → **Test print**.

**Step 6: QR cards chhapna**

App ke andar se print **nahi** hota. Isi WiFi par kisi laptop ke browser mein, ya isi phone ke **Chrome** mein
`http://<phone ka IP>:8080/admin` kholein (IP **Server** tab par likha hai), Owner PIN se login → **Tables & QR** →
**Print QR cards** → **Print** → printer chunein ya "Save as PDF" (PDF kisi bhi shop se A4 par chhapwa lein).

**Step 7: Check karein**
1. Kisi doosre phone se table card scan karein: menu khule.
2. Server phone **restart** karein, screen **ek dafa unlock** karein (Android pehle unlock ke baad hi apps chalne deta hai).
   Server khud chalna chahiye ("QR Menu server chal raha hai" notification).

**Server tab** par: phone ka address aur QR, kitne phone jure hain, battery, WiFi ki warning, backups aur printers.

---

## Hissa 5: Staff ke phones aur kitchen screen

**Tareeqa 1: Staff app (Android, behtar)**
1. `IronicXsoft-QRMenu-Staff-0.1.0.apk` install karein (Hissa 4, Step 1 jaisa).
2. App kholein. Phone **usi WiFi** par ho. App ~10 second mein server khud dhoond leti hai. Na mile to address
   type karein (PC ke tray menu mein ya Android server ke Server tab par likha hai).
3. Faida: screen on rehti hai, naye order / call par awaz aur vibrate, app peeche ho to notification.

**Tareeqa 2: Browser (iPhone ya koi bhi phone / tablet)**
1. Usi WiFi par browser mein server ka address kholein (jaise `http://192.168.1.50` ya `http://192.168.1.60:8080`).
2. **Staff login** → apna naam → PIN.
3. Browser menu → **Add to Home screen**, taake agli dafa ek tap se khule.
4. Kitchen tablet par ek dafa **"Tap to turn on sound"** dabayein, warna awaz nahi aayegi.

**Login aur roles:** login par apna naam chunein, phir PIN. Har role apni screen par khud jata hai:

| Role | Screen | Kya kar sakta hai |
|---|---|---|
| **Owner** | Admin (aur baaqi saari screens) | Sab kuch: sales, settings, staff, printers, license, backups, support |
| **Manager** | Admin (aur Waiter, Kitchen, Cashier screens bhi) | Menu, tables aur QR, saare dinon ki reports, audit log, order cancel, bade discount ki manzoori. Staff, settings, printers, backup aur license sirf Owner ke paas |
| **Cashier** | Cashier | Bills, payment, discount (apni had tak), order cancel, takeaway / delivery, din band, out of stock |
| **Waiter** | Waiter | Tables, orders ki manzoori, calls, order lena |
| **Kitchen** | Kitchen | Orders pakana, "Ready", out of stock |

5 dafa ghalat PIN par woh naam 5 minute ke liye lock ho jata hai.

---

## Hissa 6: Restaurant tayyar karna (Owner, pehle din se pehle)

Owner PIN se login → **Admin**. Upar **اردو / English** button se zabaan badlein.

**6.1 Staff aur PIN:** Admin → **Staff** → **+ Staff member** → naam, role, PIN → Save. Har banda apna PIN alag rakhe.
PIN bhool jaye to Owner yahin naya PIN daal de. (Owner apna PIN yaad rakhein ya doosra Owner bana lein.)

**6.2 Menu:** Admin → **Menu**.
- **+ Category** (jaise Karahi, BBQ, Drinks). Category ke ⚙ mein **Kitchen station** (jaise "BBQ", "Drinks") likh sakte hain.
- **+ Item**: naam (English / Urdu), qeemat (Rs), category, photo (koi bhi phone photo), **Sizes** (Half / Full),
  **Add-ons** (extra cheese, raita). Save.
- Koi cheez khatam ho jaye: item ka **In stock** off. Customer ko "Out of stock" dikhega.

**6.3 Tables aur QR cards:** Admin → **Tables & QR**.
- **+ Table**: number / naam (jaise 5 ya F2), area, seats.
- **Print QR cards**: har table ka card (WiFi QR + menu QR). PC par browser ka print → A4. Lamination karwa kar har
  table par rakhein.
- Card gum ho jaye ya chori ka shak ho: us table par **New QR** → naya card chhapein (purana kaam nahi karega).
- Agar "QR codes point to" mein `localhost` likha ho to cards ghalat hain. Admin ko LAN address se kholein
  (jaise `http://192.168.1.50/admin`) ya Settings mein server address theek karein, phir chhapein.

**6.4 Settings:** Admin → **Settings**.
- Restaurant: naam, logo, address, phone, bill ke neeche ka text.
- **Tax & service charge**: sales tax %, service charge % (sirf dine-in), rounding, "prices already include tax".
- **QR orders need staff approval?**: No (seedha kitchen), sirf pehla order, ya har order.
- **Menu languages** aur default zabaan; out-of-stock items dikhane hain ya nahi.
- **Max discount** cashier aur manager ke liye. Is se zyada par Manager / Owner ka PIN lagta hai.
- **WiFi & server**: WiFi naam / password (QR cards par).

**6.5 Printers:** Admin → **Printers** → **+ Printer**.
- **LAN / WiFi**: printer ka IP (self-test page par). **USB**: Windows mein install printer ka naam. **Bluetooth**: sirf Android server.
- **Prints**: bill, kitchen, ya dono. Bar ka alag printer ho to **Categories that print here** mein Drinks chunein.
- **Open the cash drawer after a cash payment** (drawer printer se jura ho to).
- **Test print** zaroor karein. Urdu bhi theek chhapna chahiye.

**6.6 License:** Admin → **License** (sirf Owner). **Device code** → **Copy** → IronicXsoft ko WhatsApp karein.
Jo license key aaye, paste → **Activate**. Internet ki zaroorat nahi. (Hissa 11 ke baad hi yeh kaam karega.)

**6.7 Test run:** khulne se pehle 2-3 table cards se test order dein: kitchen par aaye, Ready ho, bill chhape,
payment ho, table free ho. Phir Admin → **Dashboard** par sales dekhein.

---

## Hissa 7: Rozana ka kaam

**7.1 Din shuru (Cashier)**
- Cashier → **Day & report** → drawer mein jitne paise hain likhein → **Open day**. (Bhool jayein to pehle order par
  din khud khul jata hai; baad mein "Save opening cash".)
- Kitchen tablet aur waiter phones kholein, login karein. Printers on, paper check.

**7.2 Customer (apne phone se)**
1. Table card ka **WiFi QR** scan → WiFi se jure. Phir **menu QR** scan → menu khulta hai (koi app nahi chahiye).
2. Upar **اردو / English** se zabaan. Item par **Add** → size / add-ons / kitchen ke liye note → **Add to order**.
3. **View order** → **Place order**. Order ki halat live dikhti hai: Accepted / Received → Cooking → Ready → Served.
4. **Call staff**: Call waiter / Water please / Bring the bill.
5. **My orders** → **See bill**: chalta hua bill, aur **Ask for the bill**.

**7.3 Waiter**
- **Tables** tab: har table ka rang (Free / Occupied / Attention). Table par tap = us ke orders aur running total.
- **Alerts** tab: naye orders ki **Approve / Reject** (agar approval on hai), customer ki calls → **Done**,
  "Ready to serve" → khana de kar **Mark served**.
- **New order**: jis customer ke paas phone nahi, us ka order khud lein → table chunein → items → **Send to kitchen**.
- Table badalni ho: **Move to table**. Do tables ek bill: **Join tables**.
- Order cancel sirf Cashier, Manager ya Owner kar sakte hain: wahi table khol kar **Cancel order** + wajah.

**7.4 Kitchen**
- Naya order awaz ke saath **New** mein aata hai → **Start cooking** → tayyar ho to **Ready** (waiter ko foran pata chalta hai).
- Ek item tayyar ho to sirf us item par tap (✓). Ghalti ho to **Back to cooking**.
- Upar **All stations** se sirf apna station (jaise BBQ) dekhein.
- Koi cheez khatam: **Out of stock** → item chunein. Customers ke menu par foran "Out of stock" ho jata hai.

**7.5 Cashier: dine-in bill aur payment**
1. **Billing** tab → table chunein. Running bill dikhta hai. Jis table ne bill manga, us par "Bill asked" likha hota hai.
2. Discount ho to: Rs ya %, aur wajah. Apni had se zyada ho to Manager / Owner apna PIN daale.
3. **Print bill** (printer na ho to **Make bill without printing**).
4. Payment: **Cash / Card / JazzCash / Easypaisa / Bank transfer** chunein.
   Cash mein **Cash received** likhein; wapas dene wali raqam khud dikhti hai → **Receive**.
   Aadha cash aadha card ho to pehle ek method se, phir baaqi doosre se.
5. Poori payment par table khud free ho jati hai (khana serve na hua ho to serve hone par).
- Bill dobara chhapna: **Print again (COPY)**. Ghalat bill: **Void bill** + wajah (payment lene se pehle).
- **Bills** tab: aaj ke saare bills. **Print queue** tab: kaunsi slip printer par atki hai.

**7.6 Takeaway aur delivery (Cashier)**
- **Takeaway** tab → **New takeaway** ya **New delivery** → khana chunein → naam / phone (delivery mein pata bhi) → Send.
- Ticket ka bill daayein taraf. Mazeed khana: **Add food**. Khana diya to **Mark served**, payment ke baad **Close ticket**.

**7.7 Din band (raat ko, Cashier / Owner)**
1. Saari tables ke bill paid hon (warna list dikhati hai kaunsi table baaqi hai).
2. **Day & report** → **Close day** → drawer ke paise gin kar **Cash counted in the drawer** likhein.
3. Farq (short / extra) dikhta hai, note likhein → band karein → **Print the day report** (Z-report).
4. Din band hote hi backup khud banta hai.

**7.8 Owner**
- **Dashboard**: aaj ki sales, kitchen mein orders, bhari tables.
- **Reports**: din / mahine ki sales, ghante ke hisaab se, staff, cancel hue orders. Har report ka **CSV** (Excel)
  aur **Print / PDF** (PC browser ya Chrome se; app ke andar se print nahi hota).
- **Audit log**: kis ne kab kya kiya (bill void, discount, menu ki tabdeeli). Koi line badli ya mitayi nahi ja sakti.
- Har staff screen par **"Report a problem"** button: staff masla likh de, Owner **Support** page par dekhe.

---

## Hissa 8: Backup aur restore

- Backup **khud** banta hai: har 2 ghante (agar kuch badla ho) aur har din band hone par. Aakhri 30 rakhe jate hain.
- Admin → **System** → **Backups**: **Backup now**, **Download backup** (ek `.qrbackup` file), list se **Restore**,
  ya **Restore from file…**.
- Restore se pehle mojooda data ka bhi backup banta hai, is liye ghalti ho to wapas ja sakte hain.
- Hafte mein ek dafa **Download backup** kar ke file WhatsApp ya Google Drive par apne paas rakhein.

**Naya PC ya phone:** naye device par install karein → setup wizard → Admin → System → Backups →
**Restore from file…** → purani `.qrbackup` file. Android (Lite) ka backup PC (Pro) par bhi restore hota hai.

---

## Hissa 9: Update

- **Windows**: naya `Setup.exe` purane ke upar chalayein. Data rehta hai; server pehle khud backup banata hai.
- **Android server**: nayi APK purani ke upar install karein (uninstall **na** karein, warna data mit jayega).
- **Staff app**: nayi APK purani ke upar install.
- Admin → **Support** → **Updates**: internet ho to batata hai ke naya version aaya hai (yeh Hissa 11 ke baad chalega).
  Khud kuch install nahi karta. Update se pehle **Make a backup now** dabayein.
- Update busy waqt par na karein. Restaurant band hone ke baad karein.

---

## Hissa 10: Masle aur un ka hal

| Masla | Hal |
|---|---|
| Phone par menu nahi khulta | Phone usi WiFi par hai? Guest WiFi mein "client isolation" off? PC par network Private? Server chal raha hai (tray icon / notification)? |
| Kal tak chal raha tha, aaj QR kaam nahi karta | Server ka IP badal gaya. Router mein fixed IP dein, ya Admin → Tables & QR se naye cards chhapein. Android server batata hai: "IP changed". |
| Printer nahi chhap raha | Bijli, paper, cable / WiFi / Bluetooth check karein. Slips line mein rehti hain aur printer wapas aate hi khud chhapti hain. Cashier → **Print queue** dekhein, Admin → Printers → **Test print**. |
| Kitchen mein awaz nahi | Browser mein **Tap to turn on sound** dabayein, ya Staff app istemaal karein. Volume check. |
| Android server ruk jata hai | Hissa 4, Step 4 ki poori checklist dobara. Phone charger par. Restart ke baad ek dafa unlock. |
| Battery kam ki warning | Server phone foran charger par lagayein. |
| PIN bhool gaya | Owner Admin → Staff mein naya PIN de. 5 ghalat PIN = 5 minute lock. |
| "Trial over" / naye orders ruk gaye | Admin → License → device code bhejein → license key → **Activate**. |
| Customer ko "Please wait … seconds before ordering again" | Ek phone se bohat jaldi jaldi orders rokne ka hifazati intezam. Itne second baad dobara bhejein. |
| Kuch aur ajeeb | Admin → **Support** → **Export logs** → zip IronicXsoft ko WhatsApp karein. Is mein PIN, password ya customers ke number nahi hote. PC ho to AnyDesk ID sirf IronicXsoft ko dein. |

---

## Hissa 11: IronicXsoft (aap) ke kaam: license aur update

Yeh sirf aap ke apne PC par. **Private key kabhi repo, app ya customer ke PC par na jaye.** (Node 18+ chahiye.)

1. **Ek dafa: key banayein.** Repo ke `qrmenu` folder mein:

   ```bash
   node packages/license-tool/license-tool.mjs keygen
   ```

   Private key `~/.qrmenu-license/` mein jati hai (USB par ek copy rakhein; gum hui to purane customers ke license
   nahi ban sakenge). Public key khud `packages/shared/src/license-key.ts` mein likhi jati hai.
2. Android ke resources update karein, phir commit aur push karein. GitHub Actions naya installer aur APK bana dega:

   ```bash
   npx tsx packages/android-host/scripts/export-resources.ts
   ```

3. **Har customer ka license:** customer device code bhejta hai (Admin → License). Pro = PC, Lite = Android:

   ```bash
   node packages/license-tool/license-tool.mjs issue --key ~/.qrmenu-license/qrmenu-license-private.pem --device QRM-ABCD-EFGH-IJKL --edition pro --tables 20 --days 365 --customer "City Cafe"
   ```

   Jo `QRM1.…` key chhapti hai, customer ko bhejein. Hamesha ke liye: `--days 365` ki jagah `--lifetime`.
4. **Update ki khabar (marzi par):** apni website par `docs/pilot/latest.json` jaisi file rakhein aur us ka pata
   `packages/shared/src/release.ts` mein `UPDATE_FEED_URL` mein likhein. Naya version nikaalein to is file mein version badlein.

Pilot ka poora plan: `docs/pilot/README.md`. Release se pehle ki checklist: `docs/pilot/release-checklist.md`.

---

## Hissa 12: Developer: source code se chalana (marzi par)

Node 22 chahiye. Repo ke `qrmenu` folder mein, ek ek kar ke:

```bash
npm install
```

```bash
npm run build
```

```bash
npm run seed:demo
```

```bash
npm start
```

Phir `http://localhost:8080/admin` kholein. Demo PINs: Owner 1234, Manager 2222, Cashier 3333, Waiter 4444,
Kitchen 5555. Asal restaurant mein demo data na chalayein; installer wala setup wizard istemaal karein.
Tests aur baaqi tafseel: `README.md`.
