# IronicXsoft QR Menu: Windows app (Version B server)

Spec Section 9. Restaurant ke counter PC par chalne wala server, tray icon ke saath.

## Kya karti hai

- **Server alag process mein**: `app/runtime/qrmenu-node(.exe)` (bundled Node.js 22) `app/server/server.cjs` chalata hai.
  Native modules (better-sqlite3, sharp) apne normal Node builds hain, Electron ke liye rebuild ki zaroorat nahi.
  Server ruk jaye to tray app 1, 2, 5, 10, 30 second baad dobara chalati hai; 2 minute mein 5 dafa fail ho to error page.
- **Tray**: window band = tray mein. Menu: status, phones ka address (click = copy), Admin / Cashier / Kitchen,
  browser mein kholein, Windows ke saath start, backups / data folder, server log, server restart, Quit (tasdeeq ke saath).
- **Windows ke saath start** (pehli dafa khud on, `--hidden` = seedha tray mein).
- **Ek hi copy**: doosri dafa kholne par wahi window.
- PC **sleep nahi** hota jab tak app chal rahi hai.
- **Network check** (Windows): WiFi "Public" ho to batati hai aur ek click se Private kar deti hai; firewall rule gayab ho to dobara bana deti hai (Windows permission ke saath).
- Data: `C:\ProgramData\IronicXsoft\QRMenu` (`data\`, `data\backups\`, `logs\server.log`). `QRMENU_HOME` se badal sakte hain (testing).

## Installer (`build/installer.nsh`, electron-builder NSIS)

- Program `C:\Program Files\IronicXsoft\QRMenu`, data folder Users ke liye likhne layak (icacls, SID se, har zabaan ki Windows par).
- Firewall: `IronicXsoft QR Menu` rule, TCP 80 + 8080, sirf Private; server program ke liye bhi. Public par block (popup nahi aata, app khud batati hai).
- Uninstall: rules aur "Windows ke saath start" hatata hai, **data rakhta hai**. Update par purana uninstaller data aur rules nahi chhedta.

## Banana

Windows par (Node 22), qrmenu folder mein:

```bash
npm ci
```

```bash
npm run build
```

```bash
cd packages/desktop && npm ci && npm run dist:win
```

Natija: `release/IronicXsoft-QRMenu-Setup-<version>.exe`. GitHub Actions par: repo root ka `.github/workflows/qrmenu-windows.yml`.

`npm run dist:dir` = sirf folder (installer ke baghair), jis OS par chalayein usi ke liye. Linux par isi se test kiya:
server start, window mein setup wizard, server process kill → 1.3 s mein wapas, doosri copy band, Quit par server saaf band.

## Files

| File | Kaam |
|---|---|
| `src/main.ts` | Tray app (Electron main process) |
| `src/server-entry.ts` | Server ko chalata hai, tray app se IPC (`ready`, `fatal`, `error`, `stop`, `ips`) |
| `scripts/stage.mjs` | `app/` folder banata hai: esbuild bundles, web, fonts, Node runtime, native modules |
| `scripts/make-icons.mjs` | `build/` ke icons (favicon.svg se) |
| `electron-builder.config.cjs` | Installer settings |
| `static/status.html` | "Server start ho raha hai" / "server band hai" page |
