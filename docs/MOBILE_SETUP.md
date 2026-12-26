# Karma on Android

Capacitor bundles the shared mobile dashboard with Today, Tasks, Focus, Fam and Assistant tabs. Task lists paginate to fit the space between the header and tab bar. Android reserves space for system bars, display cutouts and the keyboard around the WebView. Its native bridge sends API requests to the HTTPS origin configured at build time. The backend uses its database session, and the bridge keeps the session cookie out of JavaScript. The local IndexedDB snapshot and mutation queue are scoped to the account. Signing out clears the native session and preserves the account queue for its next sign-in.

Use Node 24, JDK 21, Android SDK 37 and the repository Gradle wrapper. Set `JAVA_HOME` and `ANDROID_HOME` for your installation. Deploy the API and apply Prisma migrations in the target environment first.

```sh
npm ci
KARMA_API_ORIGIN=https://your-karma-host.example npm run mobile:build
android/gradlew -p android assembleDebug
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

For a smaller APK targeting one device architecture, check the device with `adb shell getprop ro.product.cpu.abi` and run `KARMA_ANDROID_ABI=arm64-v8a android/gradlew -p android assembleDebug` for ARM64 devices. The default build includes all supported architectures. Both builds include the same offline audio.

Use an existing Karma username and password or tap Continue with Google. Google opens the system browser and uses the existing web OAuth configuration. Tap Open Karma to finish signing in to the app. New username and password setup uses the website. First sign-in needs connectivity and the build's backend must return `{"status":"ready"}` from `/api/mobile/health`. Fam operations and provider-backed chat require connectivity. Android speech input depends on the installed recognition service and the microphone permission. Speech replies use the installed Android text-to-speech engine. The app ID is `com.karma.app`.

Focus audio uses an Android media session for continued playback when switching apps. The Android player supports the bundled playlist and one ambience at a time. Track import and simultaneous ambience mixing remain available through the web player.

## Disposable emulator acceptance test

Run Next.js on `127.0.0.1:3387` against a disposable PostgreSQL database with migrations applied. Start a disposable emulator. The test clears Karma data only on the explicitly selected emulator.

```sh
export KARMA_ANDROID_FIXTURE="$(mktemp -d)"
export KARMA_TEST_ORIGIN=http://127.0.0.1:3387
export KARMA_TEST_EMULATOR=emulator-5570
export KARMA_TEST_TLS_KEY="$KARMA_ANDROID_FIXTURE/key.pem"
export KARMA_TEST_TLS_CERT="$KARMA_ANDROID_FIXTURE/cert.pem"
export KARMA_TEST_LOSS_TRACE="$KARMA_ANDROID_FIXTURE/loss.ndjson"

bash tests/helpers/build-android-test-apk.sh
adb -s "$KARMA_TEST_EMULATOR" reverse tcp:3443 tcp:3443
adb -s "$KARMA_TEST_EMULATOR" install -r "$KARMA_ANDROID_FIXTURE/emulator-debug.apk"
node tests/helpers/android-test-relay.mjs &
relay_pid=$!
KARMA_TEST_MIC_PERMISSION=1 node tests/android-sync.integration.mjs
kill "$relay_pid"
```

The temporary Gradle overlay limits the QA certificate to loopback in the fixture APK. Use the normal build above for a deployment APK. The relay forwards the first sync push to Next.js and drops its response after PostgreSQL commits. Restart the relay with a fresh trace path for each test run.
