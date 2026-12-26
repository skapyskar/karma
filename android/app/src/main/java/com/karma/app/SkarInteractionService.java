package com.karma.app;

import android.content.Intent;
import android.os.Bundle;
import android.service.voice.VoiceInteractionService;

public final class SkarInteractionService extends VoiceInteractionService {
    private static SkarInteractionService ready;
    private final Object speechOwner = new Object();
    private final NovaServiceReadDispatcher background = new NovaServiceReadDispatcher(this);
    private final NovaBackgroundSync sync = new NovaBackgroundSync(this);

    @Override public void onReady() {
        super.onReady();
        NovaDiagnosticJournal.initialize(this);
        NovaDiagnosticJournal.record("assistant_role_ready");
        if (ready != null && ready != this) {
            SkarInteractionService previous = ready; ready = null; previous.background.cancel(); previous.sync.cancel();
        }
        ready = this;
        NovaSpeechRuntime.attachService(this, speechOwner);
        KarmaWakeService.resumeIfEnabled(this);
    }

    @Override public void onShutdown() {
        releaseRole();
        super.onShutdown();
    }

    @Override public void onDestroy() {
        releaseRole();
        super.onDestroy();
    }

    private void releaseRole() {
        if (ready == this) {
            ready = null;
            background.cancel();
            sync.cancel();
            NovaDiagnosticJournal.record("assistant_role_shutdown");
            stopService(new Intent(this, KarmaWakeService.class));
        }
        NovaSpeechRuntime.detachService(speechOwner);
    }

    boolean isReadyForTurns() { return ready == this; }
    static boolean tryBackgroundWake(WakeHandoff.Payload wake) { return ready != null && ready.background.accept(wake); }
    void syncAfterConversation(String scope, long epoch) { if (ready == this) sync.request(scope, epoch); }
    static void pauseBackgroundSync() { if (ready != null) ready.sync.cancel(); }
    static boolean backgroundTurnActive() { return ready != null && ready.background.active(); }
    static void cancelBackgroundTurn() {
        // Cookie/session cleanup may originate on the Capacitor plugin thread.
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            new android.os.Handler(android.os.Looper.getMainLooper()).post(SkarInteractionService::cancelBackgroundTurn);
            return;
        }
        if (ready != null) { ready.background.cancel(); ready.sync.cancel(); }
    }

    /** Service-owned turns may acquire this instance's lease, never a second recognizer. */
    NovaSpeechEngine acquireTurnSpeech() {
        return ready == this ? NovaSpeechRuntime.acquireService(this, speechOwner) : null;
    }

    void releaseTurnSpeech() { NovaSpeechRuntime.release(speechOwner); }

    static boolean openSession(WakeHandoff.Payload wake) {
        if (ready == null || wake == null) return false;
        Bundle args = new Bundle();
        putPayload(args, wake);
        try {
            // No screenshot or app contents are needed from the foreground app.
            ready.showSession(args, 0);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    static void putPayload(Bundle bundle, WakeHandoff.Payload wake) {
        bundle.putString(KarmaWakeService.WAKE_TOKEN, wake.token);
        bundle.putString(KarmaWakeService.WAKE_CORRELATION_ID, wake.correlationId);
        bundle.putString(KarmaWakeService.WAKE_COMMAND, wake.command);
        bundle.putBoolean(KarmaWakeService.WAKE_HAS_CONFIDENCE, wake.confidence != null);
        if (wake.confidence != null) bundle.putFloat(KarmaWakeService.WAKE_CONFIDENCE, wake.confidence);
        bundle.putString(KarmaWakeService.WAKE_OWNER_SCOPE, wake.ownerScope);
        bundle.putLong(KarmaWakeService.WAKE_EXPIRES_AT, wake.expiresAt);
    }
}
