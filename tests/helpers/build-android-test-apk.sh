#!/usr/bin/env bash
set -euo pipefail

: "${KARMA_ANDROID_FIXTURE:?Set KARMA_ANDROID_FIXTURE to a disposable absolute directory}"
mkdir -p "$KARMA_ANDROID_FIXTURE"/res/{raw,xml}
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 1 \
  -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 \
  -keyout "$KARMA_ANDROID_FIXTURE/key.pem" -out "$KARMA_ANDROID_FIXTURE/cert.pem"
cp "$KARMA_ANDROID_FIXTURE/cert.pem" "$KARMA_ANDROID_FIXTURE/res/raw/karma_qa_ca.pem"
cat > "$KARMA_ANDROID_FIXTURE/res/xml/karma_qa_network.xml" <<'XML'
<network-security-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain>127.0.0.1</domain>
    <trust-anchors><certificates src="@raw/karma_qa_ca"/></trust-anchors>
  </domain-config>
</network-security-config>
XML
cat > "$KARMA_ANDROID_FIXTURE/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:networkSecurityConfig="@xml/karma_qa_network"/>
</manifest>
XML
cat > "$KARMA_ANDROID_FIXTURE/overlay.gradle" <<'GRADLE'
gradle.beforeProject { project ->
    if (project.path == ':app') {
        project.pluginManager.withPlugin('com.android.application') {
            def fixture = System.getenv('KARMA_ANDROID_FIXTURE')
            project.android.sourceSets.debug.manifest.srcFile(fixture + '/AndroidManifest.xml')
            project.android.sourceSets.debug.res.srcDir(fixture + '/res')
        }
    }
}
GRADLE
KARMA_API_ORIGIN=https://127.0.0.1:3443 npm run mobile:build
android/gradlew -p android -I "$KARMA_ANDROID_FIXTURE/overlay.gradle" assembleDebug
cp android/app/build/outputs/apk/debug/app-debug.apk "$KARMA_ANDROID_FIXTURE/emulator-debug.apk"
