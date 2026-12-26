# Voice pipeline release handoff

Physical acceptance: **DEFERRED**. Compilation and mocked provider tests do not prove microphone or audio behavior.

## Backend deployment (operator commands; not executed)

Run from the final Karma source checkout. Configure the existing Vercel Karma project with its existing database/auth secrets, `SARVAM_API_KEY`, and `SARVAM_MODEL=sarvam-105b`. Never point these at GitGud infrastructure. Keep the existing encryption key for saved OpenRouter credentials.

```sh
npm ci
npx prisma generate
npx prisma validate
# Use the Karma session-mode database connection through DIRECT_URL.
npx prisma migrate deploy
npm run build
npx vercel deploy --prod
```

The provider-preferences migration is `20261226000000_assistant_provider_preferences`; `migrate deploy` applies pending migrations without rewriting history. Existing voiceInputProvider/voiceOutputProvider columns remain for schema compatibility and are no longer user-selectable. Deploy the backend before distributing the matching mobile app: it requires `/api/assistant/providers` to return `aiChatProvider` and boolean `onlineEnabled`, and `/api/assistant/sarvam-language` to accept TTS `language: "auto"`.

## Android artifact

API origin: `https://karma-hq.vercel.app`. Rebuild if the backend origin changes:

```sh
KARMA_API_ORIGIN=https://karma-hq.vercel.app npm run mobile:build
cd android
ANDROID_HOME="$HOME/Android/Sdk" ./gradlew :app:assembleRelease
```

Output: `android/app/build/outputs/apk/release/app-release-unsigned.apk`.
The engineering deliverable is intentionally unsigned. The operator will sign and verify locally using the existing `karma-verify-install.py` workflow; that script is not present in this repository, so its arguments are not assumed here. No signing credentials are required for this handover. Verify the signing certificate matches the installed/distributed Karma app before any update. No installation, migration, deployment, commit or publication was performed for this handoff.

## User physical acceptance checklist

- Select Karma as Android default assistant and enable hands-free simultaneously. Observe foreground/background operation for several minutes; confirm no crash/restart loop and wake listening resumes after each turn.
- OpenRouter: primary mic uses native STT and reply speaker uses native TTS; confirm local commands remain usable offline.
- Sarvam with Online AI enabled: primary mic recognizes Hindi, English and Hinglish without translating to English; chat reply and speaker/automatic reply use Bulbul in the appropriate language.
- Invoke through system assistant and local wake word; confirm the selected pipeline, follow-up conversation and approval requirements.
- Deny microphone permission, disconnect network, and simulate provider error: show an error, never silently switch to native; explicitly choose the native fallback in the app.
- Cancel while recording, awaiting permission, transcribing and playing. Switch account/provider or sign out mid-turn; no late transcript, action, upload or playback may survive.
- Lock/screen off during a private turn: capture/playback stop and no private reply appears on the lock screen.
- Confirm wake detection remains local; only an admitted conversational clip may be uploaded.

All items above remain DEFERRED until performed on the matching signed app and backend.

## Final artifact fingerprint

- Size: 97760118 bytes.
- SHA-256: `b44ad189b8374ea9bb16b2dfd6227441feeb599e30db3caa4155a86a940ce4af`.
- Current mobile bundle bytes match the APK; app ID and API origin verified.
