# Lightning McQueen driver app (Android)

A native Android app (Java + XML layouts) for drivers. It uses the same
accounts and the same API as the website, so points, catalogs and orders are
shared. The website is not changed by anything in this folder, and the AWS
deploy doesn't package it.

The app is for drivers only; sponsors and admins keep using the website.
New drivers sign up on the website first.

Screens (the bottom bar switches between the first five):
- **Home:** point balance, sponsor catalogs, recent point updates.
- **Sponsors:** every sponsor with its point value and the driver's
  application status; apply, apply again, withdraw a pending application, or
  open the catalog once approved.
- **Orders:** order history with status badges and estimated delivery dates;
  cancel a pending order (points are refunded).
- **Alerts:** unread updates from sponsors (approved, rejected, dropped,
  suspended, order placed), with an unread count on the tab; dismiss marks
  one read.
- **Account:** edit name, email, and phone; shipping address; change
  password; notification settings; log out.
- **Catalog** (from Home or Sponsors): browse a sponsor's rewards and check
  out, with a confirm step, not-enough-points and out-of-stock handling, and
  a live price check.
- **Login:** "Keep me signed in on this phone" keeps the session for 30 days.

## Run it

1. In Android Studio: **File → Open** and pick this `android/` folder.
2. Let Gradle sync, choose an emulator (e.g. Pixel 8) or a phone, and press **Run**.

The app talks to the live API by default. To try it against a local backend
(`npm run server` on port 4000) from the emulator instead:

```bash
./gradlew installDebug -PapiBaseUrl=http://10.0.2.2:4000
```

`10.0.2.2` is the emulator's address for your computer; plain `http` is only
allowed when the URL itself is `http`.

## Tests

```bash
./gradlew testDebugUnitTest
```
