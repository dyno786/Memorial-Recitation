# Khatam — App Store & Google Play build

This folder turns the Khatam website into a real iPhone and Android app using
[Capacitor](https://capacitorjs.com). The app shows the same pages as the website,
plus native Bluetooth (for the ring counter) and native haptics.

You only need this folder when building the store apps. The website on GitHub Pages
works on its own.

## What you need

| | iPhone (App Store) | Android (Google Play) |
|---|---|---|
| Account | Apple Developer Program — £79/year | Google Play Console — $25 once |
| Computer | A Mac with **Xcode** (free, from the Mac App Store) | Any computer with **Android Studio** |
| Also | Node.js 22+ | Node.js 22+ |

## First-time setup (on your Mac)

```bash
git clone https://github.com/dyno786/Memorial-Recitation.git
cd Memorial-Recitation/app
npm install
npm run build:www
npx cap add ios
npx cap add android
```

### iPhone: add the Bluetooth permission text (required, or Apple rejects the app)

Open `app/ios/App/App/Info.plist` and add, inside the main `<dict>`:

```xml
<key>NSBluetoothAlwaysUsageDescription</key>
<string>Khatam uses Bluetooth to connect your tasbih ring so each press is counted.</string>
```

### Android: nothing extra — the Bluetooth plugin adds its own permissions.

## Every time you update the website

```bash
cd app
npm run ios        # copies the site in, then opens Xcode
npm run android    # copies the site in, then opens Android Studio
```

In Xcode: choose your team under *Signing & Capabilities*, pick
*Any iOS Device*, then **Product → Archive → Distribute App → App Store Connect**.

## App Store listing checklist

- App name: **Khatam**  ·  Bundle ID: `uk.khatam.app`
- Category: Lifestyle (secondary: Reference)
- Privacy Policy URL — **required**; publish `privacy.html` first
- Screenshots: 6.9" iPhone (1320×2868) and 13" iPad if you support iPad
- Sign-in for Apple's reviewer: create a test account and put the email/password in
  *App Review Information*
- Age rating: 4+
- Describe the native features in the review notes (ring counter over Bluetooth,
  haptics, offline counting). Apple rejects apps that are "just a website", so this matters.

## Bluetooth bridge

`ble-native.src.js` is bundled into `../ble-native.js` with `npm run build:ble`.
It only activates inside the native app; on the website, `ring.html` uses Web
Bluetooth (Chrome/Edge) or keyboard-style rings instead.
