# Oriole phone app (Android and iPhone)

The student site inside a native app. It opens **https://oriole.jevislab.com** (see `capacitor.config.json`), so every change to the website
reaches the app straight away with no store review. The app adds the word `OrioleMobile` to its browser identity, so the site and the
server know it is the phone app.

**Students only, and no exams on phones.** Exams are taken on a computer: the check-in page shows "Take this exam on a computer", and the
server refuses `/api/registrations/:id/checkin` and `/api/attempts` from any phone or tablet (`shared/mobileDevice.ts`). Everything else a
student does (schedule, results, messages, practice, profile) works in the app.

| What | Where |
| --- | --- |
| App settings (address, name, colours, id) | `capacitor.config.json` |
| Android project | `android/` |
| iPhone project | `ios/` |
| Icon and launch-screen sources | `assets/` (run `npm run assets` after changing them) |
| Page shown with no internet (Android) | `www/offline.html` |
| Test build on GitHub | `.github/workflows/oriole-mobile-android.yml` |

The app id is **`com.jevislab.oriole`**. Check it now: once an app is on a store, its id can never be changed.

## Getting a test app on a phone

**Android (no computer setup).** On GitHub, open Actions, then "Oriole phone app (Android)", then "Run workflow". When it finishes, download
`oriole-android-test-app` from the run's page, unzip it, copy `app-debug.apk` to the phone and open it (the phone will ask to allow
installing from that source).

**Android (on this PC).** Install Android Studio, then from this folder run `npm install`, `npx cap sync android`, `npx cap open android`
and press Run.

**iPhone.** Apple only allows iPhone apps to be built on a Mac. On a Mac with Xcode: `npm install`, `npx cap sync ios`, `npx cap open ios`,
pick your team under Signing, press Run. (Without a Mac, a cloud build service such as Codemagic can build it.)

## Putting it on the stores

You need to supply (I cannot create these for you):

1. **Google Play:** a Play Console account (one-off fee, about US$25). New personal accounts must first run a closed test with about 20
   testers for 14 days before they can publish. The app needs a signed release bundle (`.aab`): create an upload key (a `.jks` file),
   keep it and its passwords safe (never commit them: `.gitignore` already blocks `*.jks`), and tell me when you have it so I can wire the
   signing into the build.
2. **Apple:** an Apple Developer Program membership (about US$99 a year), a Mac for the final build and upload, and the app created in
   App Store Connect with the bundle id above.
3. **Both stores:** a public privacy-policy web address, a short and a full description, screenshots (phone sizes), the age rating, and a
   data-safety / privacy questionnaire. The app collects what the site collects (account, exam and result data).

**Apple review warning.** Apple rejects apps that are only a website in a frame (guideline 4.2, "minimum functionality"). This app is the
site in a native shell, so the review may push back. What helps: push notifications for exam reminders and results, working offline
screens, and anything else that is clearly more than a bookmark. Push notifications need server work (Apple and Google push services) and
are the recommended next step.

## What was left out on purpose

- Camera, microphone and location are not requested: nothing in the phone app needs them (exams are not taken on phones).
- No plug-ins yet. Because the app opens the live site, a native plug-in would have to be called from the website's own code.
