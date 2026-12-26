package com.karma.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;

/** On-demand verification, not a cached login or a grant to execute effects.
 * The server's GET profile route checks the cookie against X-Karma-Account. */
final class NovaAccountVerifier {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    static final String PROFILE = "/api/auth/complete-profile";
    interface Reply { void complete(String status, String account); }
    interface ProfileGateway { void request(String account, KarmaRequestRuntime.Reply reply); }
    private NovaAccountVerifier() {}

    static void verify(Context context, String scope, Reply reply) {
        Context app = context.getApplicationContext();
        verify(app, scope, (account, response) -> requestProfile(app, account, response), reply);
    }

    // Package-private seam for synthetic device probes. No bridge or Intent exposes this method.
    static void verify(Context context, String scope, ProfileGateway gateway, Reply reply) {
        Context app = context.getApplicationContext();
        MAIN.post(() -> {
            NovaDiagnosticJournal.initialize(app);
            NovaDiagnosticJournal.record("worker_auth_started");
            long epoch = KarmaRequestRuntime.sessionEpoch();
            String denial = rejection(app, scope, epoch);
            if (denial != null) { finish(reply, denial, null); return; }
            NovaWorkerHost.bind(app, scope, binding -> {
                String denied = rejection(app, scope, epoch);
                if (denied != null) { finish(reply, denied, null); return; }
                if (!"bound".equals(binding.status)) { finish(reply, binding.status, null); return; }
                if (!WakeSessionScope.matches(scope, WakeSessionScope.create(binding.account, binding.nonce))) {
                    finish(reply, "binding_mismatch", null); return;
                }
                // One-shot completion, no persisted server authorization, no raw HTTP payload in diagnostics.
                final boolean[] completed = {false};
                Reply complete = (status, ignoredAccount) -> {
                    if (completed[0]) return;
                    completed[0] = true;
                    String stale = rejection(app, scope, epoch);
                    String outcome = stale == null ? status : stale;
                    finish(reply, outcome, "verified".equals(outcome) ? binding.account : null);
                };
                try {
                    gateway.request(binding.account, new KarmaRequestRuntime.Reply() {
                        @Override public void resolve(int status, String body, Map<String, Long> timing) {
                            String outcome = classify(status, body);
                            MAIN.post(() -> complete.complete(outcome, null));
                        }
                        @Override public void reject(String message, Map<String, Long> timing) {
                            MAIN.post(() -> complete.complete("transport_failed", null));
                        }
                    });
                } catch (RuntimeException error) { complete.complete("transport_failed", null); }
            });
        });
    }

    private static String rejection(Context app, String scope, long epoch) {
        String denied = NovaWorkerHost.rejection(app, scope);
        if (denied != null) return denied;
        return epoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch) ? null : "session_changed";
    }

    static String classify(int status, String body) {
        if (status == 401) return "reauthenticate";
        if (status == 403) return "account_denied";
        if (status != 200) return "server_unavailable";
        if (body == null || body.length() > 8192) return "invalid_profile";
        try {
            JSONObject profile = new JSONObject(body);
            // Require the existing endpoint's response schema, not arbitrary 2xx HTML/JSON.
            if (!profile.has("username") || !(profile.isNull("username") || profile.get("username") instanceof String) ||
                !(profile.get("hasPassword") instanceof Boolean) || !(profile.get("recentOAuth") instanceof Boolean)) return "invalid_profile";
            return "verified";
        } catch (Exception error) { return "invalid_profile"; }
    }

    private static void finish(Reply reply, String status, String account) {
        NovaDiagnosticJournal.record("worker_auth_" + status);
        reply.complete(status, account);
    }

    static String packagedOrigin(Context app) throws Exception {
        try (InputStream input = app.getAssets().open("capacitor.config.json");
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] bytes = new byte[4096]; int count;
            while ((count = input.read(bytes)) != -1) {
                if (output.size() + count > 65536) throw new IllegalArgumentException("Configuration too large");
                output.write(bytes, 0, count);
            }
            String origin = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8))
                .getJSONObject("plugins").getJSONObject("KarmaApi").getString("origin");
            URI uri = URI.create(origin);
            if (!KarmaApiOriginPolicy.isAllowed(uri, false) ||
                !(uri.getRawPath() == null || uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath())))
                throw new IllegalArgumentException("Invalid packaged API origin");
            return origin;
        }
    }

    private static void requestProfile(Context app, String account, KarmaRequestRuntime.Reply reply) {
        try {
            String origin = packagedOrigin(app);
            KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(origin, false, PROFILE, "GET",
                UUID.randomUUID().toString(), account, null, null, null, false, false), reply);
        } catch (Exception error) { reply.reject("Native account verification unavailable", null); }
    }
}
