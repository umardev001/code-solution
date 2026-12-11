# IronicXsoft QR Menu: Staff app (Android)

Spec Section 9: "Staff app = Capacitor wrapper of the same web UI". Waiter, kitchen aur cashier ke
phones / tablets ke liye. Web UI wahi hai jo server deta hai; app us mein yeh jorti hai:

- **Server dhoondna** (`www/index.html`): phone ke WiFi network ke 254 addresses par port 80 aur 8080 ka
  `/ping` (64 ek saath, ~10 second), ya address type karein. Server yaad rehta hai. Band ho to har 3 second baad koshish.
- **Screen on** jab tak app khuli hai (`FLAG_KEEP_SCREEN_ON`).
- **Awaz pehle tap ke baghair**, **vibrate**, aur app peeche ho to **notification** ("Orders and calls" channel).
- Status bar / notch ke neeche content nahi jata (insets native padding se).
- Web page Android se `window.QRMenuNative` ke zariye baat karta hai (`packages/web/src/lib/sound.ts`):
  `vibrate`, `notify`, `changeServer`, `appVersion`, `getServer` / `setServer`, `wifiInfo`.

## APK banana

GitHub Actions: repo root ka `.github/workflows/qrmenu-staff-apk.yml` (README ke "Phase 3" hisse mein tareeqa).

Apne PC par (Node 24, JDK 21, Android SDK):

```bash
cd packages/staff-app && npm ci && npx cap sync android
```

```bash
cd packages/staff-app/android && ./gradlew assembleDebug
```

APK: `android/app/build/outputs/apk/debug/app-debug.apk`. Signature `android/app/qrmenu-debug.keystore` se
(password `android`, jaan boojh kar repo mein): har naya APK purane ke upar install hota hai.
Play Store ke liye alag release key banayein aur use repo mein na rakhein.

`scripts/make-icons.mjs` launcher icons aur splash banata hai (favicon.svg se).
