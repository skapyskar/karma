package com.karma.app;

import android.content.Context;
import android.webkit.CookieManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.LinkedHashMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import okhttp3.Call;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** One native HTTP/session owner shared by adapters. This is transport, not command authorization. */
final class KarmaRequestRuntime {
    private KarmaRequestRuntime() {}

    /** Snapshot the inputs at admission; workers never read a plugin or Activity. */
    static final class Input {
        final String origin, path, method, requestId, account, deviceKey, leaseId, body;
        final boolean debuggable, approval, traceTiming;
        final long requiredEpoch;
        Input(String origin, boolean debuggable, String path, String method, String requestId,
              String account, String deviceKey, String leaseId, String body, boolean approval, boolean traceTiming) {
            this(origin, debuggable, path, method, requestId, account, deviceKey, leaseId, body, approval, traceTiming, -1);
        }
        Input(String origin, boolean debuggable, String path, String method, String requestId,
              String account, String deviceKey, String leaseId, String body, boolean approval, boolean traceTiming, long requiredEpoch) {
            this.requiredEpoch = requiredEpoch;
            this.origin = origin; this.debuggable = debuggable; this.path = path; this.method = method;
            this.requestId = requestId; this.account = account; this.deviceKey = deviceKey; this.leaseId = leaseId;
            this.body = body; this.approval = approval; this.traceTiming = traceTiming;
        }
    }
    // Replies may run on the caller, deadline or worker thread. Adapters must be nonblocking.
    interface Reply {
        void resolve(int status, String body, Map<String, Long> timing);
        void reject(String message, Map<String, Long> timing);
    }
    interface CleanupReply {
        void resolve();
        void reject(String message);
    }
    // Process-wide FIFO preserves request and cookie ordering.
    private static final Object ADMISSION = new Object();
    private static final ThreadPoolExecutor NETWORK =
        KarmaNetworkExecutor.create();
    private static final ThreadPoolExecutor BACKGROUND =
        KarmaNetworkExecutor.create("KarmaBackground");
    private static final ThreadPoolExecutor INTERACTIVE_READS = KarmaNetworkExecutor.createInteractiveReads();
    private static final KarmaNetworkSessionGate SESSION = new KarmaNetworkSessionGate();
    private static final KarmaSessionCleanupGate CLEANUP = new KarmaSessionCleanupGate();
    static long sessionEpoch() { return CLEANUP.allowsRequests() ? SESSION.snapshot() : -1; }
    static boolean isSessionEpochCurrent(long epoch) { return CLEANUP.allowsRequests() && SESSION.isCurrent(epoch); }
    private static final ThreadPoolExecutor ASSISTANT = KarmaNetworkExecutor.createBounded("KarmaAssistant", 1, 2);
    private static final ThreadPoolExecutor HISTORY = KarmaNetworkExecutor.createBounded("KarmaHistory", 1, 4);
    private static final ThreadPoolExecutor CONTROL = KarmaNetworkExecutor.createBounded("KarmaControl", 2, 8);
    private static final ThreadPoolExecutor CANCEL = KarmaNetworkExecutor.createBounded("KarmaCancel", 1, 4);
    private static final ScheduledThreadPoolExecutor DEADLINES = new ScheduledThreadPoolExecutor(1, r -> new Thread(r, "KarmaQueueDeadline"));
    static { DEADLINES.setRemoveOnCancelPolicy(true); }
    private static final ConcurrentHashMap<String, PendingRequest> QUEUED = new ConcurrentHashMap<>();

    private static ThreadPoolExecutor executor(KarmaNetworkPolicy.Lane lane) {
        switch (lane) {
            case ASSISTANT: return ASSISTANT;
            case HISTORY: return HISTORY;
            case CONTROL: return CONTROL;
            case CANCEL: return CANCEL;
            case READ: return INTERACTIVE_READS;
            case SYNC: return BACKGROUND;
            default: return NETWORK;
        }
    }

    /** One owner of dispatch, expiry and completion. Never replay a dispatched effect. */
    private static final class PendingRequest implements Runnable {
        final Input input;
        final Reply reply;
        final URI target;
        final String id;
        final String method;
        final KarmaNetworkPolicy.Lane lane;
        final boolean sessionChange;
        final long epoch;
        final ThreadPoolExecutor worker;
        final KarmaQueuedRequest ticket;
        final long enqueuedAt = System.nanoTime();
        final long enqueuedElapsed = SystemClock.elapsedRealtime();
        final long entryElapsed;
        final long entryWall;
        final boolean traceEnabled;
        volatile long workerStarted = -1;
        volatile long cookieStarted = -1;
        volatile long cookieMs = -1;
        volatile long httpStarted = -1;
        volatile long httpMs = -1;
        final AtomicBoolean finished = new AtomicBoolean();
        final AtomicBoolean abortTransport = new AtomicBoolean();
        final AtomicReference<Call> transport = new AtomicReference<>();
        volatile ScheduledFuture<?> expiry;

        PendingRequest(Input input, Reply reply, URI target, String id, String method, KarmaNetworkPolicy.Lane lane,
                       boolean sessionChange, long epoch, long entryElapsed, long entryWall) {
            this.input = input; this.reply = reply; this.target = target; this.id = id; this.method = method; this.lane = lane;
            this.sessionChange = sessionChange; this.epoch = epoch; this.worker = executor(lane);
            this.ticket = new KarmaQueuedRequest(enqueuedAt, TimeUnit.MILLISECONDS.toNanos(KarmaNetworkPolicy.queueTimeoutMillis(lane)));
            this.entryElapsed = entryElapsed;
            this.entryWall = entryWall;
            this.traceEnabled = input.traceTiming;
        }
        void tracePhase(String phase) {
            if (traceEnabled) Log.i("NovaTransport", phase + " id=" + id + " lane=" + lane.name() +
                " elapsedMs=" + (SystemClock.elapsedRealtime() - entryElapsed));
        }
        // Monotonic durations include device sleep; wall timestamps are only used
        // by the client to estimate the two bridge intervals (not for deadlines).
        Map<String, Long> timing(String outcome) {
            long now = SystemClock.elapsedRealtime();
            Map<String, Long> result = new LinkedHashMap<>();
            result.put("queueMs", workerStarted >= 0 ? workerStarted - enqueuedElapsed : now - enqueuedElapsed);
            result.put("nativeMs", now - entryElapsed);
            result.put("nativeEntryWall", entryWall);
            result.put("nativeEndWall", System.currentTimeMillis());
            if (workerStarted >= 0) result.put("transportMs", now - workerStarted);
            if (cookieStarted >= 0) result.put("cookieMs", cookieMs >= 0 ? cookieMs : now - cookieStarted);
            if (httpStarted >= 0) result.put("httpMs", httpMs >= 0 ? httpMs : now - httpStarted);
            if (traceEnabled) Log.i("NovaTransport", "terminal id=" + id + " lane=" + lane.name() + " outcome=" + outcome +
                " nativeMs=" + (now - entryElapsed) + " queueMs=" + result.getOrDefault("queueMs", 0L) +
                " workerMs=" + result.getOrDefault("transportMs", -1L) + " cookieMs=" + result.getOrDefault("cookieMs", -1L) +
                " httpMs=" + result.getOrDefault("httpMs", -1L));
            return result;
        }
        boolean finish() {
            if (!finished.compareAndSet(false, true)) return false;
            if (expiry != null) expiry.cancel(false);
            QUEUED.remove(id, this);
            if (sessionChange) SESSION.endChange();
            return true;
        }
        void reject(String message) {
            if (finish()) reply.reject(message, timing("rejected"));
        }
        void resolve(int status, String body) {
            if (!finish()) return;
            reply.resolve(status, body, timing("http_" + status));
        }
        void expireQueued() {
            if (!ticket.cancelBeforeStart()) return;
            worker.remove(this);
            reject("Karma request cancelled or expired before dispatch");
        }
        void cancel() {
            tracePhase("cancel_requested");
            expireQueued();
            if (KarmaNetworkPolicy.cancelInFlight(method, lane)) {
                abortTransport.set(true);
                Call call = transport.get();
                if (call != null) call.cancel();
            }
        }
        @Override public void run() {
            if (!ticket.tryStart(System.nanoTime())) { expireQueued(); return; }
            if (expiry != null) expiry.cancel(false);
            workerStarted = SystemClock.elapsedRealtime();
            tracePhase("worker_started");
            try { requestOnNetworkThread(this); }
            finally { finish(); }
        }
    }

    private static void beginSessionChange() {
        SESSION.beginChange();
        for (PendingRequest pending : QUEUED.values()) {
            if (pending.lane != KarmaNetworkPolicy.Lane.ORDERED || pending.input.requiredEpoch >= 0) pending.cancel();
        }
    }

    private static boolean enqueueSessionChange(CleanupReply reply, Runnable work, boolean cleanup) {
        if (!cleanup && !KarmaNetworkExecutor.hasRegularCapacity(NETWORK)) {
            reply.reject("Karma network queue is busy");
            return false;
        }
        beginSessionChange();
        try {
            NETWORK.execute(() -> {
                try { work.run(); }
                finally { SESSION.endChange(); }
            });
            return true;
        } catch (RejectedExecutionException error) {
            SESSION.endChange();
            reply.reject("Karma network queue is busy");
            return false;
        }
    }

    static void clearSession(Context context, CleanupReply reply) {
        KarmaWakeService.disable(context);
        synchronized (ADMISSION) {
            if (!CLEANUP.begin()) {
                reply.reject("Karma session cleanup is still pending");
                return;
            }
            if (!KarmaFocusAlarm.revokeForSessionCleanup(context)) {
                CLEANUP.callbackFinished();
                CLEANUP.workerFinished(false);
                reply.reject("Could not revoke Focus completion cue; retry sign-out");
                return;
            }
            boolean accepted = enqueueSessionChange(reply, () -> {
                CountDownLatch completed = new CountDownLatch(1);
                AtomicReference<RuntimeException> failure = new AtomicReference<>();
                boolean posted = false;
                boolean success = false;
                String message = "Could not clear Karma session";
                try {
                    posted = new Handler(Looper.getMainLooper()).post(() -> {
                        try {
                            NovaBackgroundTextReceiptStore.clear(context);
                            KarmaAssistantNotification.invalidateSession();
                            CookieManager.getInstance().removeAllCookies(removed -> {
                                CLEANUP.callbackFinished();
                                completed.countDown();
                            });
                        } catch (RuntimeException error) {
                            failure.set(error);
                            CLEANUP.callbackFinished();
                            completed.countDown();
                        }
                    });
                    if (!posted) throw new IllegalStateException("Cookie cleanup unavailable");
                    if (!completed.await(10, TimeUnit.SECONDS)) {
                        message = "Session cleanup timed out; retry sign-out after cleanup finishes";
                    } else if (failure.get() == null) {
                        CookieManager.getInstance().flush();
                        success = true;
                    }
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    message = "Session cleanup interrupted";
                } catch (RuntimeException error) {
                    // Fail closed. Do not allow a new session over uncertain cookies.
                } finally {
                    if (!posted) CLEANUP.callbackFinished();
                    CLEANUP.workerFinished(success);
                }
                if (success) reply.resolve();
                else reply.reject(message);
            }, true);
            if (!accepted) {
                CLEANUP.callbackFinished();
                CLEANUP.workerFinished(false);
            }
        }
    }

    static void cancelQueuedRequest(String requestId) {
        if (requestId == null) return;
        PendingRequest pending = QUEUED.get(requestId);
        if (pending != null) pending.cancel();
    }

    static void request(Input input, Reply reply) {
        synchronized (ADMISSION) {
            long entryElapsed = SystemClock.elapsedRealtime();
            long entryWall = System.currentTimeMillis();
            if (!CLEANUP.allowsRequests()) {
                reply.reject("Karma session cleanup pending; finish signing out before retrying", null);
                return;
            }
            String path = input.path;
            String method = input.method;
            if (method == null || !method.matches("(?i)GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS")) {
                reply.reject("Invalid Karma request method", null);
                return;
            }
            String requestId = input.requestId;
            if (requestId == null || !requestId.matches("[A-Za-z0-9_-]{16,80}")) {
                reply.reject("Invalid Karma request identifier", null);
                return;
            }
            URI target = KarmaApiOriginPolicy.resolveTarget(input.origin, path, input.debuggable);
            if (target == null) {
                reply.reject("Invalid Karma API destination", null);
                return;
            }
            KarmaNetworkPolicy.Lane lane = KarmaNetworkPolicy.lane(path, method);
            boolean sessionChange = KarmaNetworkExecutor.isSessionChangingRequest(path, method);
            boolean independent = lane != KarmaNetworkPolicy.Lane.ORDERED || input.requiredEpoch >= 0;
            long epoch = independent ? SESSION.snapshot() : -1;
            if (input.requiredEpoch >= 0 && (sessionChange || epoch != input.requiredEpoch)) {
                reply.reject("Karma session is changing", null); return;
            }
            String account = input.account;
            if (independent && (epoch < 0 || account == null || account.isEmpty())) {
                reply.reject("Karma session is changing", null);
                return;
            }
            PendingRequest pending = new PendingRequest(input, reply, target, requestId, method, lane, sessionChange, epoch, entryElapsed, entryWall);
            if (pending.worker == NETWORK && !KarmaNetworkExecutor.hasRegularCapacity(NETWORK)) {
                reply.reject("Karma network queue is busy", null);
                return;
            }
            if (QUEUED.putIfAbsent(requestId, pending) != null) {
                reply.reject("Duplicate Karma request identifier", null);
                return;
            }
            if (sessionChange) beginSessionChange();
            pending.tracePhase("entry");
            try {
                pending.expiry = DEADLINES.schedule(pending::expireQueued, KarmaNetworkPolicy.queueTimeoutMillis(lane), TimeUnit.MILLISECONDS);
                pending.worker.execute(pending);
            } catch (RejectedExecutionException error) {
                pending.reject("Karma network queue is busy");
            }
        }
    }

    private static void requestOnNetworkThread(PendingRequest pending) {
        Input input = pending.input;
        boolean independent = pending.lane != KarmaNetworkPolicy.Lane.ORDERED || input.requiredEpoch >= 0;
        if (independent && !SESSION.isCurrent(pending.epoch)) {
            pending.reject("Karma session is changing");
            return;
        }
        try {
            URI target = pending.target;
            pending.tracePhase("cookie_started");
            pending.cookieStarted = SystemClock.elapsedRealtime();
            CookieManager cookies = CookieManager.getInstance();
            String cookie = cookies.getCookie(target.toString());
            pending.cookieMs = SystemClock.elapsedRealtime() - pending.cookieStarted;
            if (independent && !SESSION.isCurrent(pending.epoch)) {
                pending.reject("Karma session is changing");
                return;
            }
            Request.Builder request = new Request.Builder().url(target.toString())
                .header("Content-Type", "application/json");
            if (cookie != null) request.header("Cookie", cookie);
            String account = input.account;
            if (account != null) request.header("X-Karma-Account", account);
            String deviceKey = input.deviceKey;
            String leaseId = input.leaseId;
            if (deviceKey != null && deviceKey.matches("[a-f0-9]{64}") && leaseId != null &&
                leaseId.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) {
                request.header("X-Karma-Device-Key", deviceKey);
                request.header("X-Karma-Lease", leaseId);
            }
            if (input.approval) request.header("X-Karma-Approval", "user");
            String body = input.body;
            String method = pending.method.toUpperCase(java.util.Locale.ROOT);
            RequestBody requestBody = body != null ? KarmaHttpTransport.oneShotBody(body.getBytes(StandardCharsets.UTF_8))
                : ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method) || "DELETE".equals(method)) ? KarmaHttpTransport.oneShotBody(new byte[0]) : null;
            Call network = KarmaHttpTransport.newCall(request.method(method, requestBody).build(),
                KarmaNetworkPolicy.callTimeoutMillis(pending.lane));
            pending.transport.set(network);
            if (pending.abortTransport.get()) network.cancel();
            if (independent && !SESSION.isCurrent(pending.epoch)) {
                network.cancel(); pending.reject("Karma session is changing"); return;
            }
            pending.tracePhase("http_started");
            pending.httpStarted = SystemClock.elapsedRealtime();
            try (Response response = network.execute()) {
                // Only the ordered lane can write session cookies. Independent
                // account-scoped calls use the cookie captured before dispatch.
                if (!independent) {
                    for (String value : response.headers("Set-Cookie")) cookies.setCookie(target.toString(), value);
                    if (!response.headers("Set-Cookie").isEmpty()) cookies.flush();
                }
                String payload = response.body() != null ? response.body().string() : "";
                if (independent && !SESSION.isCurrent(pending.epoch)) {
                    pending.reject("Karma session changed during background request"); return;
                }
                pending.httpMs = SystemClock.elapsedRealtime() - pending.httpStarted;
                pending.resolve(response.code(), payload);
            }
        } catch (Exception error) {
            // Export only safe categories; no exception text, URLs or credentials.
            if (independent && !SESSION.isCurrent(pending.epoch)) pending.reject("Karma session changed during background request");
            else if (error instanceof java.io.InterruptedIOException && !pending.abortTransport.get()) pending.reject("Karma network request timed out");
            else if (error instanceof java.net.UnknownHostException) pending.reject("Karma DNS lookup failed");
            else if (error instanceof javax.net.ssl.SSLException) pending.reject("Karma TLS connection failed");
            else if (error instanceof java.io.IOException) pending.reject("Karma network request failed");
            else pending.reject("Karma API request failed");
        } finally { pending.transport.set(null); }
    }
}
