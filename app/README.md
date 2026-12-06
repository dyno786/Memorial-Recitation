# Khatam — iPhone app (App Store)

This folder turns the Khatam website into a real iPhone app using
[Capacitor](https://capacitorjs.com). The app shows the same pages as the website,
plus native Bluetooth (for the ring counter) and native vibration feedback.

**You don't need a Mac.** GitHub builds the app on its own Mac computers and sends
it to App Store Connect, using the App Store Connect API key from your
CC Hair N Beauty LTD developer account.

## One-time setup

1. **Secrets in this repo.** GitHub → this repo → Settings → Secrets and variables →
   Actions → New repository secret. Add these four, the same values as in your CC apps:
   `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the whole .p8 file text), `APPLE_TEAM_ID`.
   The key needs the **Admin** role so Apple can sign the app in the cloud.
2. **Supabase.** Run `delete_account.sql` once in Supabase → SQL Editor. This powers
   Account → Delete my account, which Apple requires.
3. **First build.** Actions → **iPhone app: build and send to TestFlight** → Run workflow.
   This registers the app ID `uk.khatam.app` with Apple.
4. **Create the app** in App Store Connect → Apps → + → New App: iOS, name from
   `store/listing.md`, bundle ID `uk.khatam.app`, SKU `khatam`.
5. **Run the workflow again.** This time it uploads. After 10–30 minutes the build
   appears under TestFlight. Add yourself as a tester and install it with the TestFlight app.
6. **Submit.** Fill in the listing from `store/listing.md`, upload the screenshots in
   `store/screenshots/`, choose the build, and click **Add for Review**.

## Every update after that

Change the website as normal, then run the workflow. Raise the "Version" box
(1.0.1, 1.1.0, …) when you want a new App Store version. The build number goes up by itself.

## What's in here

| File | What it does |
|---|---|
| `capacitor.config.json` | App name, app ID, colours |
| `package.json` | Capacitor and plugins (Bluetooth, haptics) |
| `scripts/build-www.js` | Copies the website into the app (leaves out SQL and this folder) |
| `scripts/asc.py` | Registers the app ID and finds the app in App Store Connect |
| `ble-native.src.js` | Native Bluetooth and vibration bridge, bundled into `../ble-native.js` with `npm run build:ble` |
| `resources/` | App icon (1024px, no transparency) and launch screen |
| `store/` | App Store listing text and screenshots |
| `../.github/workflows/ios-testflight.yml` | The build-and-upload workflow |

## Building on a Mac instead (optional)

Needs Node.js 24+ and Xcode.

```bash
cd app && npm install && npm run build:www
npx cap add ios && npx cap open ios
```

Then add `NSBluetoothAlwaysUsageDescription` to `ios/App/App/Info.plist`, set your team
under Signing & Capabilities, and use Product → Archive.
