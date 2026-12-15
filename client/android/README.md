# Greenhouse IIMS Field (Android)

Field app for workers in the greenhouses. It works without a network and syncs with the Greenhouse IIMS server when one is reachable (sync protocol v1, `server/src/routes/sync.js`).

## What it does

| Tab | Use |
|---|---|
| Tasks | Open work orders (pending, in progress, delayed). Start or complete a task, add labour hours and notes. |
| Scouting | Record a pest or disease observation: greenhouse, pest, severity 0–4, % plants affected, trap count, notes. |
| Harvest | Record a harvest: batch, kg, grade, last harvest. A local warning shows when a pre-harvest interval is still running; the server makes the binding check. |
| Sync | Server, user, device, data version, last sync; every change made on the phone with its result (sent, waiting, refused with the server's reason, or "for review" when it conflicts). Reload all data, sign out. |

Every change is stored on the phone first (SQLite, private app storage) and sent when the server can be reached: on opening the app, every 5 minutes while it is open, after each change, or by tapping the status bar. A change is never applied twice, even if the connection drops mid-send. An update to a record that someone changed on the server in the meantime is not applied: it goes to **Settings → Network & Sync → Conflicts** on the server, where an administrator keeps one of the two versions.

The app cannot operate equipment: the server refuses device commands from sync, so a phone that was offline can never replay an old command.

## First start

1. On the server PC, open **Settings → Network & Sync** and note an `https://` address and the **CA fingerprint**.
2. In the app enter that address, your username and password, and tap **Sign in**.
3. The app shows the fingerprint of the certificate it received. Tap **They match** only if it is identical to the one on the server. From then on the app trusts this server only through that certificate; the phone's own certificate store is not used. (No separate CA installation on the phone is needed.)
4. The first sync downloads the data your role may read (pay rates, phone numbers and unit costs are never sent to devices).

An `http://` address also works, for sites that have not set up HTTPS; the Sync tab then shows "NOT encrypted".

If the sign-in expires (after 12 hours) or the password changes, the app asks you to sign in again; changes waiting on the phone are kept. A different user can only sign in once the previous user's changes are sent or discarded. An administrator can revoke a lost phone in **Settings → Network & Sync → Devices**.

## Build

Builds offline on the project PC: `npm run build:android` (from the repository root) builds `release/Greenhouse IIMS-Field-<version>-debug.apk` and runs the PC unit tests.

- Android Gradle Plugin 3.4.0, Gradle 5.4.1 (from the local Gradle cache, `--offline`), compileSdk/targetSdk 28, minSdk 21 (Android 5.0).
- JDK 11: Android Studio's bundled `jre` is used automatically. The system JDK 8u20 cannot run this plugin (a bytecode-verifier bug in that old JDK).
- Libraries: AndroidX AppCompat 1.0.2, Material Components 1.0.0, Gson 2.8.0, JUnit 4.12. Newer versions are not in the offline cache; keep the repositories in `build.gradle` as `google()` then `mavenCentral()` (the cache is keyed by repository).

The APK is signed with the debug key: install it with `adb install` or by copying it to the phone (allow installs from unknown sources). For distribution beyond the site, create a release key and sign a release build.

## Tests

- `SyncEngineTest` (9 tests): the sync engine against an in-memory server that follows protocol v1: paged snapshot, upserts and deletes, offline updates, conflicts, retries applied once, refused operations, re-snapshot after log pruning or a server restore, and that the app only ever calls `/sync/*`.
- `LiveServerTest` (2 tests): the app's own HTTP, certificate pinning and sync code against a running server. Skipped unless a server is given:
  `GHN_TEST_PASSWORD=... node server/tools/build-android.js --live https://127.0.0.1:<https port>`
  It checks that the pinned CA is accepted and a different real CA is refused, and does a full round trip (snapshot, task update, batch event, conflict).

Not tested here: the screens on a real phone or emulator (this PC has no emulator image).

## Code

| File | Role |
|---|---|
| `core/SyncEngine.java` | Protocol v1 client: push the outbox, then pull or snapshot; queue updates and inserts. Plain Java, tested on the PC. |
| `core/ApiClient.java` | HTTP(S) client; pins the server's CA; fingerprint in the same format as the server. |
| `core/Store.java`, `core/OutboxOp.java`, `core/Transport.java` | Local store contract, outbox entry, transport. |
| `SqliteStore.java` | Store on the phone (tables `rows`, `meta`, `outbox`). |
| `App.java` | Settings, API client, one sync at a time off the UI thread. |
| `ConnectActivity.java`, `MainActivity.java`, `Ui.java` | Screens (built in code), English and Chinese by phone language. |
