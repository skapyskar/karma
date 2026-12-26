package com.karma.app;

import android.content.Context;
import android.os.Looper;

/** Application-context speech owner. The system assistant can acquire the same engine
 * as the UI adapter, but never simultaneously. No Activity or plugin is retained here. */
final class NovaSpeechRuntime {
    private static NovaSpeechOwnership<NovaSpeechEngine> ownership;
    private NovaSpeechRuntime() {}

    private static void assertMain() {
        if (Looper.myLooper() != Looper.getMainLooper()) throw new IllegalStateException("Speech runtime requires main looper");
    }
    private static NovaSpeechOwnership<NovaSpeechEngine> owner(Context context) {
        assertMain();
        if (ownership == null) {
            Context app = context.getApplicationContext();
            ownership = new NovaSpeechOwnership<>(() -> new NovaSpeechEngine(app), NovaSpeechEngine::close);
        }
        return ownership;
    }
    static void attachService(Context context, Object token) {
        if (owner(context).attachService(token)) NovaDiagnosticJournal.record("speech_service_attached");
    }
    static void detachService(Object token) {
        assertMain();
        if (ownership != null && ownership.detachService(token)) NovaDiagnosticJournal.record("speech_service_detached");
    }
    static NovaSpeechEngine acquireUi(Context context, Object token) {
        NovaSpeechOwnership<NovaSpeechEngine> state = owner(context);
        boolean alreadyOwned = state.ownedBy(token) != null;
        NovaSpeechEngine result = state.acquireUi(token);
        if (result == null) NovaDiagnosticJournal.record("speech_lease_conflict");
        else if (!alreadyOwned) NovaDiagnosticJournal.record("speech_ui_lease_acquired");
        return result;
    }
    static NovaSpeechEngine acquireService(Context context, Object token) {
        NovaSpeechOwnership<NovaSpeechEngine> state = owner(context);
        boolean alreadyOwned = state.ownedBy(token) != null;
        boolean previousUi = "ui".equals(state.ownerKind());
        NovaSpeechEngine result = state.acquireServiceWhenIdle(token, NovaSpeechEngine::canYieldToService);
        if (result == null) NovaDiagnosticJournal.record("speech_lease_conflict");
        else if (!alreadyOwned) {
            if (previousUi) NovaDiagnosticJournal.record("speech_idle_ui_yielded");
            NovaDiagnosticJournal.record("speech_service_lease_acquired");
        }
        return result;
    }
    static NovaSpeechEngine ownedBy(Object token) {
        assertMain();
        return ownership == null ? null : ownership.ownedBy(token);
    }
    static boolean serviceAttached() {
        assertMain();
        return ownership != null && ownership.serviceAttached();
    }
    static String ownerKind() {
        assertMain();
        return ownership == null ? "none" : ownership.ownerKind();
    }
    static boolean currentIs(NovaSpeechEngine engine) {
        assertMain();
        return ownership != null && ownership.current() == engine;
    }
    static boolean busy() {
        assertMain();
        NovaSpeechEngine engine = ownership == null ? null : ownership.current();
        return engine != null && engine.busy();
    }
    static void release(Object token) {
        assertMain();
        if (ownership != null && ownership.release(token)) NovaDiagnosticJournal.record("speech_lease_released");
    }
    static void invalidateSession() {
        assertMain();
        if (ownership != null) ownership.invalidate();
        NovaDiagnosticJournal.record("speech_session_invalidated");
    }
}
