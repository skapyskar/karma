package com.karma.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;

/** Admission only. No mutation, lease acquisition, polling or persisted authorization.
 * Fresh profile verification and the existing mobile health policy are both required.
 * The server still authorizes any later sync push; this is not a server-side reservation.
 */
final class NovaMutationAuthorization {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final long DEADLINE_MS = 50_000L;
    private static final NovaOfflineTaskPermit OFFLINE = new NovaOfflineTaskPermit();
    private static final String HEALTH = "/api/mobile/health";
    interface Reply { void complete(String status, NovaMutationGrant grant); }
    interface AccountGateway { void verify(Context app, String scope, NovaAccountVerifier.Reply reply); }
    interface HealthGateway { void request(Context app, String account, KarmaRequestRuntime.Reply reply); }
    private NovaMutationAuthorization() {}

    static void authorize(Context context, String scope, String turnId, Reply reply) {
        OFFLINE.clear();
        authorize(context, scope, turnId, NovaAccountVerifier::verify, NovaMutationAuthorization::requestHealth, reply);
    }

    // Injection is package-private and used by instrumentation, never exported to JS or Intents.
    static void authorize(Context context, String scope, String turnId, AccountGateway accounts, HealthGateway health, Reply reply) {
        Context app = context.getApplicationContext();
        MAIN.post(() -> {
            NovaDiagnosticJournal.initialize(app);
            NovaDiagnosticJournal.record("mutation_auth_started");
            long epoch = KarmaRequestRuntime.sessionEpoch();
            long started = SystemClock.elapsedRealtime();
            if (!validTurn(turnId) || !current(app, scope, epoch)) {
                finish(reply, "scope_changed", null); return;
            }
            final class Attempt {
                boolean done, profileReceived;
                int profileRetries, healthRetries, generation;
                final Runnable timeout = () -> complete("timeout", null);
                void complete(String status, NovaMutationGrant grant) {
                    if (done) return;
                    done = true;
                    MAIN.removeCallbacks(timeout);
                    if (!current(app, scope, epoch)) { status = "scope_changed"; grant = null; }
                    else if (SystemClock.elapsedRealtime() - started >= DEADLINE_MS) { status = "timeout"; grant = null; }
                    finish(reply, status, grant);
                }
                void profile(String status, String account) {
                    if (done || profileReceived) return;
                    profileReceived = true;
                    if (!current(app, scope, epoch)) { complete("scope_changed", null); return; }
                    if (!"verified".equals(status) || account == null || account.isEmpty()) {
                        boolean transientFailure = "transport_failed".equals(status) || "server_unavailable".equals(status);
                        if (transientFailure && profileRetries++ == 0 && SystemClock.elapsedRealtime() - started < 20_000L) {
                            profileReceived = false;
                            generation++;
                            MAIN.postDelayed(this::requestProfile, 500L); return;
                        }
                        complete(transientFailure ? "profile_unavailable" : "reauthenticate".equals(status) || "account_denied".equals(status) ? status : "denied", null); return;
                    }
                    requestPolicy(account);
                }
                void requestProfile() {
                    if (done || !current(app, scope, epoch)) { complete("scope_changed", null); return; }
                    final int attempt = ++generation;
                    try { accounts.verify(app, scope, (status, account) -> MAIN.post(() -> { if (generation == attempt) profile(status, account); })); }
                    catch (RuntimeException error) { complete("profile_unavailable", null); }
                }
                void requestPolicy(String account) {
                    if (done || !current(app, scope, epoch)) { complete("scope_changed", null); return; }
                    final int attempt = ++generation;
                    try {
                        health.request(app, account, new KarmaRequestRuntime.Reply() {
                            @Override public void resolve(int code, String body, Map<String, Long> timing) {
                                MAIN.post(() -> {
                                    if (done || generation != attempt) return;
                                    String policy = classifyPolicy(code, body);
                                    complete(policy, "granted".equals(policy) ? new NovaMutationGrant(account, scope, turnId, epoch, SystemClock.elapsedRealtime()) : null);
                                });
                            }
                            @Override public void reject(String message, Map<String, Long> timing) {
                                MAIN.post(() -> {
                                    if (done || generation != attempt) return;
                                    if (healthRetries++ == 0 && SystemClock.elapsedRealtime() - started < 20_000L) {
                                        generation++;
                                        MAIN.postDelayed(() -> requestPolicy(account), 500L);
                                    } else complete("policy_unavailable", null);
                                });
                            }
                        });
                    } catch (RuntimeException error) { complete("policy_unavailable", null); }
                }
            }
            Attempt attempt = new Attempt();
            MAIN.postDelayed(attempt.timeout, DEADLINE_MS);
            attempt.requestProfile();
        });
    }

    static boolean consume(Context context, NovaMutationGrant grant, String scope, String turnId) {
        if (grant == null || Looper.myLooper() != Looper.getMainLooper()) return false;
        Context app = context.getApplicationContext();
        long epoch = KarmaRequestRuntime.sessionEpoch();
        boolean allowed = grant.consume(scope, turnId, epoch, SystemClock.elapsedRealtime(), current(app, scope, epoch) && (grant.offlineDeadline == 0 || offlineEligible(app)));
        NovaDiagnosticJournal.record(allowed ? "mutation_auth_consumed" : "mutation_auth_grant_rejected");
        return allowed;
    }
    // Only an explicit online preparation can establish a permit. Cached profiles and
    // ordinary mutation grants never implicitly authorize offline effects.
    static void prepareOfflineTask(Context context, String scope, String turnId, String title,
            java.util.function.BooleanSupplier valid, Reply reply) {
        Context app = context.getApplicationContext();
        MAIN.post(() -> {
            long ticket = OFFLINE.clear();
            if (!valid.getAsBoolean() || !KarmaWakeService.isEnabled(app) || !KarmaWakeService.isSelected(app) || offlineEligible(app)) { reply.complete("profile_unavailable", null); return; }
            authorize(app, scope, turnId, NovaAccountVerifier::verify, NovaMutationAuthorization::requestHealth, (status, grant) -> {
                long epoch = KarmaRequestRuntime.sessionEpoch();
                if (!valid.getAsBoolean() || grant == null || !"granted".equals(status) ||
                    !consume(app, grant, scope, turnId) || offlineEligible(app)) {
                    reply.complete("granted".equals(status) ? "denied" : status, null); return;
                }
                if (!current(app, scope, epoch) || !OFFLINE.arm(ticket, grant.account, scope, epoch, title, SystemClock.elapsedRealtime())) {
                    reply.complete("scope_changed", null); return;
                }
                reply.complete("granted", grant);
            });
        });
    }
    static NovaMutationGrant takeOfflineTask(Context app, String scope, String turnId, String title) {
        long epoch = KarmaRequestRuntime.sessionEpoch();
        return OFFLINE.take(scope, turnId, epoch, title, SystemClock.elapsedRealtime(),
            Looper.myLooper() == Looper.getMainLooper() && validTurn(turnId) && current(app, scope, epoch) && offlineEligible(app));
    }
    static boolean offlineEligible(Context app) {
        try {
            android.net.ConnectivityManager network = app.getSystemService(android.net.ConnectivityManager.class);
            android.os.PowerManager power = app.getSystemService(android.os.PowerManager.class);
            return network != null && network.getActiveNetwork() == null && power != null && power.isInteractive() &&
                KarmaWakeService.isEnabled(app) && KarmaWakeService.isSelected(app);
        } catch (RuntimeException error) { return false; }
    }
    static void clearOfflineTask() { OFFLINE.clear(); }
    private static boolean current(Context app, String scope, long epoch) {
        return epoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch) && NovaWorkerHost.rejection(app, scope) == null;
    }
    private static boolean validTurn(String id) {
        return id != null && id.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}");
    }
    static String classifyPolicy(int status, String body) {
        if (status != 200) return "policy_unavailable";
        if (body == null || body.length() > 8192) return "policy_invalid";
        try {
            JSONObject value = new JSONObject(body);
            if (!"ready".equals(value.opt("status"))) return "policy_invalid";
            // Existing health route deliberately omits the field when enforcement is off.
            if (!value.has("activeDeviceEnforced")) return "granted";
            Object enforced = value.get("activeDeviceEnforced");
            if (Boolean.TRUE.equals(enforced)) return "policy_enforced";
            if (Boolean.FALSE.equals(enforced)) return "granted";
            return "policy_invalid";
        } catch (Exception error) { return "policy_invalid"; }
    }
    private static void requestHealth(Context app, String account, KarmaRequestRuntime.Reply reply) {
        try {
            KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                HEALTH, "GET", UUID.randomUUID().toString(), account, null, null, null, false, false), reply);
        } catch (Exception error) { reply.reject("Device policy unavailable", null); }
    }
    private static void finish(Reply reply, String status, NovaMutationGrant grant) {
        NovaDiagnosticJournal.record("mutation_auth_" + status);
        reply.complete(status, grant);
    }
}
