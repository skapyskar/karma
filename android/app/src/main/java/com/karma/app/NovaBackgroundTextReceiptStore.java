package com.karma.app;

import android.content.Context;
import android.content.SharedPreferences;

/** Single bounded receipt, written synchronously before network admission. Main-looper callers only. */
final class NovaBackgroundTextReceiptStore {
    private static final String KEY = "latest";
    private NovaBackgroundTextReceiptStore() {}
    private static SharedPreferences prefs(Context app) {
        return app.getSharedPreferences("nova_background_text_receipt", Context.MODE_PRIVATE);
    }
    static boolean begin(Context app, String scope, String requestId) {
        String value = NovaBackgroundTextRecovery.encode(scope, requestId, System.currentTimeMillis(), false);
        try { return value != null && prefs(app).edit().putString(KEY, value).commit(); }
        catch (RuntimeException error) { return false; }
    }
    static NovaBackgroundTextRecovery.Attempt latest(Context app, String scope) {
        try { return NovaBackgroundTextRecovery.read(prefs(app).getString(KEY, null), scope, System.currentTimeMillis()); }
        catch (RuntimeException error) { return null; }
    }
    static void saved(Context app, String scope, String requestId) {
        try {
            NovaBackgroundTextRecovery.Attempt previous = latest(app, scope);
            if (previous == null || !requestId.equals(previous.requestId())) return;
            prefs(app).edit().putString(KEY, NovaBackgroundTextRecovery.encode(scope, requestId, previous.at(), true)).commit();
        } catch (RuntimeException error) { /* Durable chat is authoritative; receipt may remain uncertain. */ }
    }
    static void clear(Context app) {
        try { prefs(app).edit().clear().commit(); }
        catch (RuntimeException error) { /* A different wake-session scope cannot read the old receipt. */ }
    }
}
