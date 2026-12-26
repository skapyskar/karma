package com.karma.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;

/** Bounded, lazy worker. Production reads, grant-authorized task writes, chat persistence, and a mode-scoped outbox sync bridge. */
public final class NovaWorkerHost {
    private static final String PAGE = "https://localhost/__nova_runtime__/index.html";
    private static final int MAX_BUNDLE = 512 * 1024;
    private static final long TIMEOUT_MS = 15_000;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static NovaWorkerHost active;
    interface Reply { void complete(String status, int taskCount, int pendingTaskCount); }
    private final Context app;
    private final String scope;
    private final String token = UUID.randomUUID().toString();
    interface ResultReply { void complete(Result result); }
    static final class Result {
        final String status, text, account, nonce, spokenText, completionProposal;
        final int tasks, pending;
        Result(String status, int tasks, int pending, String text, String account, String nonce) {
            this(status, tasks, pending, text, account, nonce, null);
        }
        Result(String status, int tasks, int pending, String text, String account, String nonce, String spokenText) {
            this(status, tasks, pending, text, account, nonce, spokenText, null);
        }
        Result(String status, int tasks, int pending, String text, String account, String nonce, String spokenText, String completionProposal) {
            this.status = status; this.tasks = tasks; this.pending = pending;
            this.text = text; this.account = account; this.nonce = nonce; this.spokenText = spokenText; this.completionProposal = completionProposal;
        }
        static Result status(String status) { return new Result(status, 0, 0, null, null, null); }
    }
    private final ResultReply reply;
    private final String mode, transcript, turnId, conversationId;
    // Main-looper only. This is presentation metadata, not an authorization or replay key.
    private static String conversationScope, conversationTurn, conversationGroup;
    static void bindConversation(String scope, String turn, String group) {
        conversationScope = scope; conversationTurn = turn; conversationGroup = group;
    }
    static void clearConversation(String scope, String turn) {
        if (java.util.Objects.equals(scope, conversationScope) && java.util.Objects.equals(turn, conversationTurn)) {
            conversationScope = null; conversationTurn = null; conversationGroup = null;
        }
    }
    private WebView view;
    private boolean dispatched;
    private volatile boolean done;
    private volatile boolean invalidated;
    private NovaMutationGrant mutationGrant;
    private String textAnswer = "";
    private volatile String authorizedAccount;
    private volatile long mutationEpoch = -1;
    private volatile long offlineDeadline;
    private volatile long syncEpoch = -1;
    private String syncRequestId;
    private int syncRequests;
    private final Runnable timeout = () -> finish("timeout", 0, 0);

    private NovaWorkerHost(Context context, String scope, String mode, String transcript, String turnId, ResultReply reply) {
        this.app = context.getApplicationContext(); this.scope = scope; this.reply = reply;
        this.mode = mode; this.transcript = transcript; this.turnId = turnId;
        this.conversationId = java.util.Objects.equals(scope, conversationScope) && java.util.Objects.equals(turnId, conversationTurn) && conversationGroup != null ? conversationGroup : "";
    }

    /** Accept a native scope from the caller, never from a notification or transcript. */
    static void inspect(Context context, String scope, Reply reply) {
        run(context, scope, "inspect", "", result -> reply.complete(result.status, result.tasks, result.pending));
    }

    static void executeRead(Context context, String scope, String transcript, ResultReply reply) {
        if (transcript == null || transcript.length() > 4000 || transcript.trim().isEmpty()) {
            MAIN.post(() -> {
                NovaDiagnosticJournal.initialize(context);
                NovaDiagnosticJournal.record("worker_read_unsupported");
                reply.complete(Result.status("unsupported"));
            }); return;
        }
        run(context, scope, "read", transcript, reply);
    }

    static void executeReadChat(Context context, String scope, String transcript, String turnId, ResultReply reply) {
        if (transcript == null || transcript.trim().isEmpty() || transcript.length() > 4000 || turnId == null ||
            !turnId.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) {
            MAIN.post(() -> reply.complete(Result.status("unsupported"))); return;
        }
        run(context, scope, "read_chat", transcript, turnId, reply);
    }

    static void executeDispatchRead(Context context, String scope, String transcript, String turnId, ResultReply reply) {
        if (transcript == null || transcript.trim().isEmpty() || transcript.length() > 4000 || turnId == null ||
            !turnId.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) {
            MAIN.post(() -> reply.complete(Result.status("unsupported"))); return;
        }
        run(context, scope, "dispatch_read", transcript, turnId, reply);
    }

    /** Only a native one-use grant can open the production write mode. */
    static void executeAuthorizedCreate(Context context, String scope, String transcript, String turnId,
            NovaMutationGrant grant, java.util.function.BooleanSupplier valid, ResultReply reply) {
        executeAuthorizedCreate(context, scope, transcript, turnId, grant, valid, "", reply);
    }
    static void executeAuthorizedCreate(Context context, String scope, String transcript, String turnId,
            NovaMutationGrant grant, java.util.function.BooleanSupplier valid, String expectedProof, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (!valid.getAsBoolean() || grant == null || grant.offlineDeadline != 0 || rejection(context, scope) != null) {
                reply.complete(Result.status("authorization_denied")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "create_authorized", transcript, turnId, reply);
            host.mutationGrant = grant; host.textAnswer = expectedProof;
            active = host;
            host.start();
        });
    }

    static void executeOfflineCreate(Context context, String scope, String title, String turnId,
            NovaMutationGrant grant, java.util.function.BooleanSupplier valid, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (!valid.getAsBoolean() || grant == null || grant.offlineDeadline <= 0 || !title.equals(grant.offlineTitle) ||
                rejection(context, scope) != null || !NovaMutationAuthorization.offlineEligible(context)) {
                reply.complete(Result.status("authorization_denied")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "create_offline", title, turnId, reply);
            host.mutationGrant = grant; host.offlineDeadline = grant.offlineDeadline;
            active = host; host.start();
        });
    }

    static void prepareCompletion(Context context, String scope, String transcript, String command, String turnId, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (command == null || command.length() > 200 || rejection(context, scope) != null) { reply.complete(Result.status("binding_mismatch")); return; }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "completion_prepare", transcript, turnId, reply);
            host.textAnswer = command;
            active = host; host.start();
        });
    }

    static void prepareActionPlan(Context context, String scope, String transcript, String answer, String turnId,
            String account, long epoch, java.util.function.BooleanSupplier valid, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (!valid.getAsBoolean() || account == null || answer == null || !answer.startsWith("{") || answer.length() > 1000 ||
                !KarmaRequestRuntime.isSessionEpochCurrent(epoch) || rejection(context, scope) != null) {
                reply.complete(Result.status("binding_mismatch")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "completion_prepare", transcript, turnId, reply);
            host.authorizedAccount = account; host.mutationEpoch = epoch; host.textAnswer = answer;
            active = host; host.start();
        });
    }
    static void saveTextAnswer(Context context, String scope, String transcript, String turnId, String answer,
            String account, long epoch, java.util.function.BooleanSupplier valid, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (!valid.getAsBoolean() || account == null || answer == null || answer.length() > 5000 ||
                !KarmaRequestRuntime.isSessionEpochCurrent(epoch) || rejection(context, scope) != null) {
                reply.complete(Result.status("binding_mismatch")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "text_save", transcript, turnId, reply);
            host.authorizedAccount = account; host.mutationEpoch = epoch; host.textAnswer = answer;
            active = host; host.start();
        });
    }

    /** Main-looper cancellation of the exact dispatched turn, not another account's worker. */
    static void cancelTurn(String scope, String turnId) {
        if (active != null && active.scope.equals(scope) && active.turnId.equals(turnId) && !active.done) {
            active.invalidated = true;
            active.finish("binding_mismatch", 0, 0);
        }
    }

    /** Isolated instrumentation only. Never called by the production dispatcher. */
    static void executeCreateProbe(Context context, String scope, String transcript, String turnId, ResultReply reply) {
        if (!"com.karma.app.rc5chatprobe".equals(context.getPackageName()) || transcript == null ||
            transcript.trim().isEmpty() || transcript.length() > 4000 || turnId == null ||
            !turnId.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) {
            MAIN.post(() -> reply.complete(Result.status("unsupported"))); return;
        }
        run(context, scope, "create_probe", transcript, turnId, reply);
    }

    static void bind(Context context, String scope, ResultReply reply) {
        run(context, scope, "bind", "", reply);
    }

    static void bindForTurn(Context context, String scope, String turnId, ResultReply reply) {
        run(context, scope, "bind", "", turnId, reply);
    }

    static void bindTextContextForTurn(Context context, String scope, String turnId, ResultReply reply) {
        run(context, scope, "bind_text_context", "", turnId, reply);
    }

    private static void run(Context context, String scope, String mode, String transcript, ResultReply reply) {
        run(context, scope, mode, transcript, "", reply);
    }

    private static void run(Context context, String scope, String mode, String transcript, String turnId, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) {
                NovaDiagnosticJournal.record("worker_" + ("inspect".equals(mode) ? "readiness" : ("read_chat".equals(mode) || "dispatch_read".equals(mode)) ? "read" : mode) + "_busy");
                reply.complete(Result.status("busy")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, mode, transcript, turnId, reply);
            active = host;
            host.start();
        });
    }

    static void synchronizeOutbox(Context context, String scope, long epoch, java.util.function.BooleanSupplier valid, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("sync_deferred")); return; }
            if (!valid.getAsBoolean() || epoch < 0 || !KarmaRequestRuntime.isSessionEpochCurrent(epoch) || rejection(context, scope) != null) {
                reply.complete(Result.status("binding_mismatch")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context, scope, "sync_outbox", "", UUID.randomUUID().toString(), reply);
            host.syncEpoch = epoch;
            active = host; host.start();
        });
    }
    private static boolean validAutomaticFocusProof(String proof) {
        String uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
        if (proof == null || !proof.matches("(?:" + uuid + "|graph:" + uuid + ":" + uuid + "):[1-9][0-9]{0,2}")) return false;
        return Integer.parseInt(proof.substring(proof.lastIndexOf(':') + 1)) <= 180;
    }

    /** Native-only admission for the exact opt-in workflow. A sync grant is never accepted. */
    static void executeAutomaticFocus(Context context, String scope, String proof, String turnId,
            NovaMutationGrant grant, java.util.function.BooleanSupplier valid, ResultReply reply) {
        MAIN.post(() -> {
            if (active != null) { reply.complete(Result.status("busy")); return; }
            if (!validAutomaticFocusProof(proof) || grant == null || grant.offlineDeadline != 0 || !valid.getAsBoolean() || rejection(context,scope) != null) {
                reply.complete(Result.status("authorization_denied")); return;
            }
            NovaWorkerHost host = new NovaWorkerHost(context,scope,"automatic_focus","",turnId,reply);
            host.mutationGrant=grant; host.textAnswer=proof;
            active=host; host.start();
        });
    }

    /** A new voice turn takes priority. An admitted outbox POST may finish;
     * its stable mutation IDs remain the only replay keys. No late response is applied. */
    static void cancelBackgroundSync() {
        if (active != null && ("sync_outbox".equals(active.mode) || "automatic_focus".equals(active.mode))) {
            active.invalidated = true; active.finish("sync_deferred", 0, 0);
        }
    }

    static void invalidateSession() {
        NovaMutationAuthorization.clearOfflineTask();
        MAIN.post(() -> { if (active != null) { active.invalidated = true; active.finish("binding_mismatch", 0, 0); } });
    }

    private String rejection() { return rejection(app, scope); }

    static String rejection(Context app, String scope) {
        KeyguardManager keyguard = app.getSystemService(KeyguardManager.class);
        if (keyguard == null || keyguard.isDeviceLocked()) return "locked";
        String current = app.getSharedPreferences("skar", Context.MODE_PRIVATE).getString("wakeSessionScope", "");
        return scope != null && scope.matches("[a-f0-9]{64}") && WakeSessionScope.matches(current, scope) ? null : "binding_mismatch";
    }

    private String readBundle() throws Exception {
        try (InputStream input = app.getAssets().open("public/nova-runtime.js");
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            int n;
            while ((n = input.read(chunk)) != -1) {
                if (output.size() + n > MAX_BUNDLE) throw new IllegalStateException("worker asset too large");
                output.write(chunk, 0, n);
            }
            if (output.size() == 0) throw new IllegalStateException("worker asset empty");
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private void start() {
        NovaDiagnosticJournal.initialize(app);
        String denied = rejection();
        if (denied != null) { finish(denied, 0, 0); return; }
        try {
            String bundle = readBundle();
            view = new WebView(app);
            var settings = view.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setSupportMultipleWindows(false);
            settings.setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            view.addJavascriptInterface(new ResultBridge(), "NovaWorkerResult");
            view.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                    if (PAGE.equals(request.getUrl().toString()) && "GET".equals(request.getMethod())) {
                        byte[] html = "<!doctype html><meta charset=utf-8><title>Nova runtime</title>".getBytes(StandardCharsets.UTF_8);
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", Map.of(
                            "Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                            "Cache-Control", "no-store"), new ByteArrayInputStream(html));
                    }
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Map.of(), new ByteArrayInputStream(new byte[0]));
                }
                @Override public void onPageFinished(WebView v, String url) {
                    if (done || v != view || dispatched) return;
                    if (!PAGE.equals(url)) { finish("page_failed", 0, 0); return; }
                    String denied = rejection();
                    if (denied != null) { finish(denied, 0, 0); return; }
                    if ("create_authorized".equals(mode) || "create_offline".equals(mode) || "automatic_focus".equals(mode)) {
                        long epoch = KarmaRequestRuntime.sessionEpoch();
                        if (!NovaMutationAuthorization.consume(app, mutationGrant, scope, turnId)) {
                            finish("authorization_denied", 0, 0); return;
                        }
                        mutationEpoch = epoch;
                        authorizedAccount = mutationGrant.account;
                        mutationGrant = null;
                    }
                    dispatched = true;
                    // Only the packaged bundle is evaluated. The synthetic page has no scripts or network access.
                    try {
                        v.evaluateJavascript("if(location.origin==='https://localhost'&&isSecureContext){\n" + bundle
                            + "\n;globalThis.__novaRun(" + JSONObject.quote(token) + "," + JSONObject.quote(scope) + ","
                            + JSONObject.quote(mode) + "," + JSONObject.quote(transcript) + "," + JSONObject.quote(turnId) + "," + JSONObject.quote(authorizedAccount == null ? "" : authorizedAccount) + "," + JSONObject.quote(textAnswer) + "," + JSONObject.quote(conversationId) + ");}", null);
                    } catch (RuntimeException error) { finish("page_failed", 0, 0); }
                }
                @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                    if (v == view && !done) finish("renderer_gone", 0, 0);
                    return true;
                }
            });
            MAIN.postDelayed(timeout, "sync_outbox".equals(mode) ? 75_000L : TIMEOUT_MS);
            NovaDiagnosticJournal.record("worker_" + ("inspect".equals(mode) ? "readiness" : ("read_chat".equals(mode) || "dispatch_read".equals(mode)) ? "read" : mode) + "_started");
            view.loadUrl(PAGE);
        } catch (Exception error) { finish("host_failed", 0, 0); }
    }

    public final class ResultBridge {
        // Called synchronously from the trusted packaged worker, including immediately
        // before its IndexedDB write. No generic API, credentials or main-thread wait.
        @JavascriptInterface public boolean mutationAllowed(String requestToken, String account) {
            return token.equals(requestToken) && ("create_authorized".equals(mode) || "create_offline".equals(mode) || "automatic_focus".equals(mode) || "text_save".equals(mode) || ("completion_prepare".equals(mode) && mutationEpoch >= 0)) && !done && !invalidated &&
                account != null && account.equals(authorizedAccount) && mutationEpoch >= 0 &&
                KarmaRequestRuntime.isSessionEpochCurrent(mutationEpoch) && rejection() == null &&
                (!"automatic_focus".equals(mode) || (KarmaWakeService.isEnabled(app) && KarmaWakeService.isSelected(app))) &&
                (!"create_offline".equals(mode) || (offlineDeadline > android.os.SystemClock.elapsedRealtime() && NovaMutationAuthorization.offlineEligible(app)));
        }
        @JavascriptInterface public String focusAlarm(String requestToken,String account,String nonce,String operation,String alarmToken,long deadline) {
            if ("create_offline".equals(mode) || !WakeSessionScope.matches(scope,WakeSessionScope.create(account,nonce))) return "STALE";
            return KarmaFocusAlarm.bridge(app,scope,operation,alarmToken,deadline,()->mutationAllowed(requestToken,account));
        }
        @JavascriptInterface public boolean syncAllowed(String requestToken, String account, String nonce) {
            return token.equals(requestToken) && "sync_outbox".equals(mode) && !done && !invalidated &&
                account != null && account.equals(account.trim()) && WakeSessionScope.matches(scope, WakeSessionScope.create(account, nonce)) &&
                syncEpoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(syncEpoch) && rejection() == null &&
                KarmaWakeService.isEnabled(app) && KarmaWakeService.isSelected(app);
        }
        @JavascriptInterface public void syncRequest(String requestToken, String account, String nonce, String id, String path, String method, String body) {
            if (!token.equals(requestToken) || id == null || !id.matches("[a-f0-9-]{36}")) return;
            MAIN.post(() -> {
                if (!syncAllowed(requestToken, account, nonce) || active != NovaWorkerHost.this || !dispatched) return;
                if (syncRequestId != null || syncRequests >= NovaSyncRequestPolicy.MAX_REQUESTS || !NovaSyncRequestPolicy.allows(path, method, body)) {
                    syncReply(id, 0, "", "Karma background sync request denied"); return;
                }
                // Limit the bridge to the outbox batch shape; never accept arbitrary headers or origin.
                if ("POST".equals(method)) {
                    try {
                        JSONObject batch = new JSONObject(body);
                        org.json.JSONArray rows = batch.getJSONArray("mutations");
                        if (batch.length() != 1 || rows.length() < 1 || rows.length() > 20) throw new IllegalArgumentException();
                    } catch (Exception error) { syncReply(id, 0, "", "Invalid background sync batch"); return; }
                }
                syncRequests++; syncRequestId = id;
                try {
                    KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                        path, method, id, account, null, null, "POST".equals(method) ? body : null, false, false, syncEpoch), new KarmaRequestRuntime.Reply() {
                        @Override public void resolve(int status, String payload, Map<String, Long> timing) {
                            MAIN.post(() -> finishSyncRequest(id, status, payload, null));
                        }
                        @Override public void reject(String message, Map<String, Long> timing) {
                            MAIN.post(() -> finishSyncRequest(id, 0, "", message));
                        }
                    });
                } catch (Exception error) { finishSyncRequest(id, 0, "", "Karma background network request failed"); }
            });
        }
        @JavascriptInterface public void complete(String requestToken, String payload) {
            if (!token.equals(requestToken) || payload == null || payload.length() > 128 * 1024) return;
            MAIN.post(() -> {
                if (done || !dispatched || active != NovaWorkerHost.this) return;
                String denied = rejection();
                if (denied != null) { finish(denied, 0, 0); return; }
                try {
                    JSONObject value = new JSONObject(payload);
                    String status = value.getString("status");
                    switch (status) {
                        case "sync_complete": case "sync_pending": case "sync_no_work": case "sync_conflict": case "sync_denied": case "sync_failed": case "sync_deferred":
                            if (!"sync_outbox".equals(mode)) throw new IllegalArgumentException();
                            String automaticProof = value.opt("automaticFocusProof") instanceof String p ? p : null;
                            if (automaticProof != null && (!validAutomaticFocusProof(automaticProof) ||
                                !("sync_complete".equals(status) || "sync_no_work".equals(status) || "sync_pending".equals(status) || "sync_conflict".equals(status)))) throw new IllegalArgumentException();
                            finish(new Result(status,0,0,automaticProof,null,null)); break;
                        case "automatic_focus_started": case "automatic_focus_deferred":
                            if (!"automatic_focus".equals(mode)) throw new IllegalArgumentException();
                            finish(status,0,0); break;
                        case "ready":
                            if (!"inspect".equals(mode)) throw new IllegalArgumentException();
                            int total = value.getInt("taskCount"), pending = value.getInt("pendingTaskCount");
                            if (total < 0 || pending < 0 || pending > total) throw new IllegalArgumentException();
                            finish(status, total, pending); break;
                        case "bound":
                            if (!"bind".equals(mode) && !"bind_text_context".equals(mode)) throw new IllegalArgumentException();
                            String account = value.getString("account"), nonce = value.getString("nonce");
                            if (!WakeSessionScope.matches(scope, WakeSessionScope.create(account, nonce))) throw new IllegalArgumentException();
                            String context = "bind_text_context".equals(mode) ? value.getString("text") : null;
                            if (context != null && context.length() > 60000) throw new IllegalArgumentException();
                            finish(new Result(status, 0, 0, context, account, nonce)); break;
                        case "recite_complete":
                            if (!"dispatch_read".equals(mode)) throw new IllegalArgumentException();
                            String reciteText = value.getString("text");
                            if (reciteText.trim().isEmpty() || reciteText.length() > 5000) throw new IllegalArgumentException();
                            finish(new Result(status, 0, 0, reciteText, null, null)); break;
                        case "recite_empty":
                            if (!"dispatch_read".equals(mode)) throw new IllegalArgumentException();
                            finish(status, 0, 0); break;
                        case "create_candidate":
                            if (!"dispatch_read".equals(mode)) throw new IllegalArgumentException();
                            if (value.has("focusHandoffId")) {
                                String handoffId = value.getString("focusHandoffId");
                                if (!handoffId.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) throw new IllegalArgumentException();
                                finish(new Result(status, 0, 0, "focus-handoff:" + handoffId, null, null));
                            } else finish(status, 0, 0);
                            break;
                        case "create_complete":
                            if (!isCreateMode()) throw new IllegalArgumentException();
                            String createdText = value.getString("text");
                            if (createdText.trim().isEmpty() || createdText.length() > 5000) throw new IllegalArgumentException();
                            finish(new Result(status, 0, 0, createdText, null, null, spokenText(value))); break;
                        case "read_complete":
                            if (!isReadMode() && !"text_save".equals(mode)) throw new IllegalArgumentException();
                            String text = value.getString("text");
                            if (text.trim().isEmpty() || text.length() > ("read".equals(mode) ? 16000 : 5000)) throw new IllegalArgumentException();
                            String proposal = value.opt("completionProposal") instanceof String p ? p : null;
                            if (proposal != null && (!("dispatch_read".equals(mode) || "completion_prepare".equals(mode)) || NovaCompletionProposal.confirmedCommand(proposal) == null)) throw new IllegalArgumentException();
                            finish(new Result(status, 0, 0, text, null, null, spokenText(value), proposal)); break;
                        case "action_plan_candidate":
                            if (!"dispatch_read".equals(mode)) throw new IllegalArgumentException();
                            finish(status, 0, 0); break;
                        case "unsupported": case "command_failed": case "reply_too_large":
                            if (!isReadMode() && !isCreateMode() && !"text_save".equals(mode)) throw new IllegalArgumentException();
                            if ("command_failed".equals(status) && value.opt("text") instanceof String detail && !detail.isBlank() && detail.length() <= 5000) {
                                finish(new Result(status, 0, 0, detail, null, null));
                            } else finish(status, 0, 0);
                            break;
                        case "journal_full": case "journal_invalid": case "duplicate":
                            if (!"read_chat".equals(mode) && !"dispatch_read".equals(mode) && !"completion_prepare".equals(mode) && !isCreateMode() && !"text_save".equals(mode)) throw new IllegalArgumentException();
                            finish(status, 0, 0); break;
                        case "receipt_full":
                            if (!isCreateMode()) throw new IllegalArgumentException();
                            finish(status, 0, 0); break;
                        case "binding_missing": case "binding_mismatch": case "profile_missing": case "storage_failed":
                            finish(status, 0, 0); break;
                        default: finish("invalid_reply", 0, 0);
                    }
                } catch (Exception error) { finish("invalid_reply", 0, 0); }
            });
        }
    }

    private void finishSyncRequest(String id, int status, String payload, String error) {
        if (!id.equals(syncRequestId)) return;
        syncRequestId = null;
        if (!KarmaRequestRuntime.isSessionEpochCurrent(syncEpoch) || rejection() != null) { finish("binding_mismatch", 0, 0); return; }
        if (payload == null || payload.length() > NovaSyncRequestPolicy.MAX_REPLY) { syncReply(id, 0, "", "Invalid background sync response size"); return; }
        syncReply(id, status, payload, error);
    }
    private void syncReply(String id, int status, String body, String error) {
        if (done || invalidated || view == null || active != this || !"sync_outbox".equals(mode)) return;
        try { view.evaluateJavascript("globalThis.__novaSyncReply(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(body) + "," + JSONObject.quote(error == null ? "" : error) + ");", null); }
        catch (RuntimeException failure) { finish("sync_failed", 0, 0); }
    }

    private static String spokenText(JSONObject value) {
        Object text = value.opt("spokenText");
        return text instanceof String speech && !speech.trim().isEmpty() && speech.length() <= 5000 ? speech : null;
    }

    private boolean isCreateMode() { return "create_probe".equals(mode) || "create_authorized".equals(mode) || "create_offline".equals(mode); }
    private boolean isReadMode() { return "read".equals(mode) || "read_chat".equals(mode) || "dispatch_read".equals(mode) || "completion_prepare".equals(mode); }

    private void finish(String status, int tasks, int pending) {
        finish(new Result(status, tasks, pending, null, null, null));
    }

    private void finish(Result result) {
        if (done) return;
        done = true;
        if (syncRequestId != null) { KarmaRequestRuntime.cancelQueuedRequest(syncRequestId); syncRequestId = null; }
        MAIN.removeCallbacks(timeout);
        WebView old = view; view = null;
        if (old != null) {
            // Defer destruction until after a WebView callback has returned.
            MAIN.post(() -> {
                try { old.removeJavascriptInterface("NovaWorkerResult"); } catch (RuntimeException ignored) {}
                try { old.destroy(); } catch (RuntimeException ignored) { /* Renderer may already be gone. */ }
                deliver(result);
            });
        } else deliver(result);
    }

    private void deliver(Result result) {
        if (active == this) active = null;
        String denied = rejection();
        if (invalidated) result = Result.status("binding_mismatch");
        else if (denied != null) result = Result.status(denied);
        else if ("sync_outbox".equals(mode) && !KarmaRequestRuntime.isSessionEpochCurrent(syncEpoch)) result = Result.status("binding_mismatch");
        else if (("create_authorized".equals(mode) || "create_offline".equals(mode) || "automatic_focus".equals(mode) || "text_save".equals(mode) || "completion_prepare".equals(mode)) && mutationEpoch >= 0 && !KarmaRequestRuntime.isSessionEpochCurrent(mutationEpoch)) result = Result.status("binding_mismatch");
        NovaDiagnosticJournal.record("worker_" + ("inspect".equals(mode) ? "readiness" : ("read_chat".equals(mode) || "dispatch_read".equals(mode)) ? "read" : mode) + "_" + result.status);
        if ((("read_chat".equals(mode) || "dispatch_read".equals(mode) || "completion_prepare".equals(mode) || "text_save".equals(mode)) && "read_complete".equals(result.status)) || (isCreateMode() && "create_complete".equals(result.status))) NovaDiagnosticJournal.record("background_chat_saved");
        if (result.completionProposal != null && "read_complete".equals(result.status)) NovaDiagnosticJournal.record("completion_proposal_prepared");
        reply.complete(result);
    }
}
