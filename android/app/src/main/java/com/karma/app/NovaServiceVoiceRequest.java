package com.karma.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

/** One bounded request owned by an unlocked, account-bound service conversation. */
final class NovaServiceVoiceRequest {
    interface Reply { void complete(JSONObject value, String error); }
    private final Context app;
    private final String scope;
    private final long epoch;
    private final BooleanSupplier valid;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pending;
    private boolean cancelled;
    NovaServiceVoiceRequest(Context context, String scope, long epoch, BooleanSupplier valid) {
        this.app = context.getApplicationContext(); this.scope = scope; this.epoch = epoch; this.valid = valid;
    }
    private boolean live() {
        return !cancelled && valid.getAsBoolean() && KarmaRequestRuntime.isSessionEpochCurrent(epoch)
            && NovaWorkerHost.rejection(app, scope) == null;
    }
    void request(String account, JSONObject body, Reply reply) {
        if (Looper.myLooper() != Looper.getMainLooper()) throw new IllegalStateException("Voice requests require main looper");
        if (!live() || pending != null || account == null || account.isEmpty()) { reply.complete(null, "Voice session changed."); return; }
        String id = UUID.randomUUID().toString(); pending = id;
        try {
            String path = body == null ? "/api/assistant/providers" : "/api/assistant/sarvam-language";
            KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                path, body == null ? "GET" : "POST", id, account, null, null, body == null ? null : body.toString(), false, false, epoch), new KarmaRequestRuntime.Reply() {
                @Override public void resolve(int status, String payload, Map<String, Long> timing) {
                    main.post(() -> finish(id, status, payload, null, reply));
                }
                @Override public void reject(String message, Map<String, Long> timing) {
                    main.post(() -> finish(id, 0, null, message, reply));
                }
            });
        } catch (Exception error) { finish(id, 0, null, "Karma voice transport is unavailable.", reply); }
    }
    private void finish(String id, int status, String payload, String error, Reply reply) {
        if (!id.equals(pending)) return;
        pending = null;
        if (!live()) { reply.complete(null, "Voice session changed."); return; }
        if (error != null) { reply.complete(null, error); return; }
        try {
            if (payload == null || payload.length() > 505_000) throw new IllegalArgumentException();
            JSONObject value = new JSONObject(payload);
            if (status != 200) { reply.complete(null, value.optString("error", "Sarvam voice request failed (" + status + ").")); return; }
            reply.complete(value, null);
        } catch (Exception ignored) { reply.complete(null, "Karma returned an invalid voice response."); }
    }
    void cancel() {
        cancelled = true;
        if (pending != null) KarmaRequestRuntime.cancelQueuedRequest(pending);
        pending = null;
    }
}
