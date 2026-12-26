package com.karma.app;

import android.app.Instrumentation;
import android.content.Context;
import android.os.SystemClock;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Actual packaged worker and actual offline-store schema, synthetic isolated data only. */
@RunWith(AndroidJUnit4.class)
public final class NovaWorkerProbeTest {
    private static final String PAGE = "https://localhost/__nova_probe_cleanup__";
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final Context app = instrumentation.getTargetContext().getApplicationContext();
    private String account, nonce, scope;

    @Before public void isolated() {
        assertTrue("Only isolated runtime or command probe packages",
            "com.karma.app.rc5runtimeprobe".equals(app.getPackageName()) || commandProbe());
        nonce = InstrumentationRegistry.getArguments().getString("probeToken", "");
        account = "probe-" + nonce;
        scope = WakeSessionScope.create(account, nonce);
        assertNotNull("Use a random v4 probeToken", scope);
    }

    private boolean commandProbe() {
        return "com.karma.app.rc5commandprobe".equals(app.getPackageName()) || dispatchProbe();
    }
    private boolean dispatchProbe() { return "com.karma.app.rc5dispatchprobe".equals(app.getPackageName()) || chatProbe(); }
    private boolean chatProbe() { return "com.karma.app.rc5chatprobe".equals(app.getPackageName()); }

    private NovaWorkerHost.Result savedRead(String binding, String transcript, String id) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<NovaWorkerHost.Result> result = new AtomicReference<>();
        NovaWorkerHost.executeReadChat(app, binding, transcript, id, value -> { result.set(value); done.countDown(); });
        assertTrue("Saved read callback timed out", done.await(22, TimeUnit.SECONDS));
        return result.get();
    }
    private static final String CREATE_ID = "d24c37f0-9a51-4e1a-8af3-3116e9fc62d1";
    private static final String CREATE_TEXT = "create task Synthetic background creation";
    private NovaWorkerHost.Result probeCreate(String binding, String transcript, String id) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<NovaWorkerHost.Result> result = new AtomicReference<>();
        NovaWorkerHost.executeCreateProbe(app, binding, transcript, id, value -> { result.set(value); done.countDown(); });
        assertTrue("Create probe callback timed out", done.await(22, TimeUnit.SECONDS));
        return result.get();
    }
    private NovaWorkerHost.Result dispatchAuthorized(String transcript, String id, boolean policyEnforced, boolean cancelAfterGrant, int expectedAuthCalls) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<NovaWorkerHost.Result> result = new AtomicReference<>();
        java.util.concurrent.atomic.AtomicBoolean live = new java.util.concurrent.atomic.AtomicBoolean(true);
        java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
        long epoch = KarmaRequestRuntime.sessionEpoch();
        NovaBackgroundCommandDispatcher.execute(app, scope, transcript, id,
            () -> live.get() && NovaWorkerHost.rejection(app, scope) == null && KarmaRequestRuntime.isSessionEpochCurrent(epoch),
            (ctx, binding, turn, reply) -> {
                calls.incrementAndGet();
                NovaMutationAuthorization.authorize(ctx, binding, turn,
                    (c, b, response) -> NovaAccountVerifier.verify(c, b, (boundAccount, profile) ->
                        profile.resolve(200, "{\"username\":\"synthetic\",\"hasPassword\":true,\"recentOAuth\":false}", Map.of()), response),
                    (c, verified, health) -> {
                        if (!account.equals(verified)) { health.reject("wrong account", Map.of()); return; }
                        health.resolve(200, "{\"status\":\"ready\",\"activeDeviceEnforced\":" + policyEnforced + "}", Map.of());
                    }, (status, grant) -> {
                        if (cancelAfterGrant) live.set(false);
                        reply.complete(status, grant);
                    });
            }, value -> { result.set(value); done.countDown(); });
        assertTrue("Authorized dispatch timed out", done.await(65, TimeUnit.SECONDS));
        assertEquals(expectedAuthCalls, calls.get());
        return result.get();
    }

    private void verifyReceiptCapacity() throws Exception {
        WebView view = cleanupView();
        try {
            String open = "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + JSONObject.quote("karma_offline_" + account) + ",1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});";
            String fill = "try{await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readwrite'),meta=tx.objectStore('meta');for(let i=0;i<4096;i++)meta.put({key:'nova.create-turn.v1:capacity-probe-'+i,value:true});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}";
            run(view, open + fill);
            assertEquals("receipt_full", dispatchAuthorized(CREATE_TEXT, CREATE_ID, false, false, 1).status);
            assertEquals("ready:2:1", inspect(scope)); verifyInbox();
            run(view, open + "try{await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readwrite'),meta=tx.objectStore('meta');for(let i=0;i<4096;i++)meta.delete('nova.create-turn.v1:capacity-probe-'+i);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}");
            phase("receipt_capacity_no_partial_write_pass");
        } finally { instrumentation.runOnMainSync(view::destroy); }
    }

    private void verifyInbox() throws Exception { verifyInbox(1); }
    private void verifyInbox(int expected) throws Exception {
        WebView view = cleanupView();
        try {
            run(view, "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + JSONObject.quote("karma_offline_" + account) + ",1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});"
                + "try{const row=await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readonly');const req=tx.objectStore('meta').get('nova.background-chat.v1');tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);});"
                + "if(!row||row.value.pending.length!==" + expected + "||row.value.seen.length!==0)throw new Error('inbox count');const chat=row.value.pending[0];"
                + "if(chat.id!==" + JSONObject.quote(nonce) + "||chat.messages.length!==2||chat.messages[0].role!=='user'||chat.messages[0].text!=='what are my tasks'||chat.messages[1].role!=='assistant'||!chat.messages[1].text.includes('Synthetic pending task')||chat.messages[1].text.includes('Synthetic background creation'))throw new Error('inbox content');"
                + "if(localStorage.getItem(" + JSONObject.quote("karma-assistant-sessions-" + account) + ")!==null)throw new Error('worker overwrote UI chat list');}finally{db.close();}");
        } finally { instrumentation.runOnMainSync(view::destroy); }
    }

    /** Fill the synthetic inbox, verify no mutation or receipt is written, then restore the fixture. */
    private void verifyFullInboxRejectsCreate() throws Exception {
        WebView view = cleanupView();
        try {
            String open = "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + JSONObject.quote("karma_offline_" + account) + ",1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});";
            run(view, open + "try{await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readwrite');const meta=tx.objectStore('meta'),r=meta.get('nova.background-chat.v1');"
                + "r.onsuccess=()=>{const box=r.result.value;meta.put({key:'nova.probe.saved-inbox',value:box});meta.put({key:'nova.background-chat.v1',value:{pending:[...box.pending,...Array.from({length:31},()=>({...box.pending[0],id:crypto.randomUUID()}))],seen:[]}})};tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}");
            assertEquals("journal_full", probeCreate(scope, CREATE_TEXT, CREATE_ID).status);
            run(view, open + "try{await new Promise((resolve,reject)=>{const tx=db.transaction(['meta','outbox'],'readwrite');const meta=tx.objectStore('meta'),outbox=tx.objectStore('outbox');"
                + "const before=meta.get('nova.probe.saved-inbox'),box=meta.get('nova.background-chat.v1'),receipt=meta.get(" + JSONObject.quote("nova.create-turn.v1:" + CREATE_ID) + "),rows=outbox.getAll();"
                + "rows.onsuccess=()=>{if(rows.result.length!==1||receipt.result!==undefined||box.result.value.pending.length!==32){tx.abort();return;}meta.put({key:'nova.background-chat.v1',value:before.result.value});meta.delete('nova.probe.saved-inbox');};tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('atomic rejection'));});}finally{db.close();}");
            assertEquals("ready:2:1", inspect(scope)); verifyInbox();
            phase("full_inbox_create_no_partial_write_pass");
        } finally { instrumentation.runOnMainSync(view::destroy); }
    }
    private void verifyCreateCommit() throws Exception {
        verifyInbox(2);
        WebView view = cleanupView();
        try {
            run(view, "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + JSONObject.quote("karma_offline_" + account) + ",1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});"
                + "try{await new Promise((resolve,reject)=>{const tx=db.transaction(['meta','outbox'],'readonly');const meta=tx.objectStore('meta'),outbox=tx.objectStore('outbox');"
                + "const row=outbox.get(" + JSONObject.quote(CREATE_ID) + "),all=outbox.getAll(),receipt=meta.get(" + JSONObject.quote("nova.create-turn.v1:" + CREATE_ID) + "),journal=meta.get('nova.background-chat.v1'),seq=meta.get('lastEnqueuedAt');"
                + "tx.oncomplete=()=>{try{const m=row.result,c=journal.result.value.pending.find(c=>c.id===" + JSONObject.quote(CREATE_ID) + ");"
                + "if(all.result.length!==2||!m||m.operation!=='CREATE_TASK'||m.entityId!==" + JSONObject.quote("local_" + CREATE_ID) + "||m.payload.title!=='Synthetic background creation'||m.createdAt<=1||seq.result.value!==m.createdAt||receipt.result?.value!==true||!c||c.messages[0].text!==" + JSONObject.quote(CREATE_TEXT) + "||!c.messages[1].text.includes('queued to sync'))throw new Error('atomic create');resolve();}catch(e){reject(e)}};tx.onabort=()=>reject(tx.error);});}finally{db.close();}");
        } finally { instrumentation.runOnMainSync(view::destroy); }
    }

    /** Real packaged worker + actual one-turn coordinator. Speech and notification delivery are synthetic.
     * No assistant role, microphone permissions, production login or system settings are modified. */
    private String dispatchRead(String command, boolean rotate) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> outcome = new AtomicReference<>();
        AtomicReference<String> answer = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            long epoch = KarmaRequestRuntime.sessionEpoch();
            NovaBackgroundReadTurn turn = new NovaBackgroundReadTurn(new NovaBackgroundReadTurn.Port() {
                @Override public boolean valid() {
                    return NovaWorkerHost.rejection(app, scope) == null && KarmaRequestRuntime.isSessionEpochCurrent(epoch);
                }
                @Override public void listen(NovaBackgroundReadTurn.Recognized reply) { reply.complete(command); }
                @Override public void awaitReleased(Runnable ready, Runnable failed) { ready.run(); }
                @Override public void read(String text, NovaBackgroundReadTurn.ReadReply reply) {
                    NovaWorkerHost.executeRead(app, scope, text, result -> {
                        if (rotate) app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").apply();
                        reply.complete(result.status, result.text);
                    });
                }
                @Override public void cue(Runnable finish) { finish.run(); }
                @Override public void complete(String status, String text) { outcome.set(status); answer.set(text); done.countDown(); }
            });
            turn.start("");
        });
        try {
            assertTrue("Dispatch callback timed out", done.await(22, TimeUnit.SECONDS));
            if ("completed".equals(outcome.get())) {
                assertNotNull(answer.get()); assertTrue(answer.get().contains("Synthetic confirmed task"));
                assertTrue(answer.get().contains("Synthetic pending task"));
            } else assertNull(answer.get());
            return outcome.get();
        } finally {
            if (rotate) assertTrue(app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", scope).commit());
        }
    }

    private String eval(WebView view, String js) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(js, value -> { result.set(value); done.countDown(); }));
        assertTrue("JS callback timed out", done.await(5, TimeUnit.SECONDS));
        return result.get();
    }
    private void waitPage(WebView view) throws Exception {
        long until = SystemClock.elapsedRealtime() + 20_000;
        while (SystemClock.elapsedRealtime() < until) {
            if ("true".equals(eval(view, "location.origin==='https://localhost'&&isSecureContext&&document.readyState==='complete'"))) return;
            SystemClock.sleep(100);
        }
        fail("Missing secure Capacitor origin");
    }
    private void run(WebView view, String body) throws Exception {
        eval(view, "window.__novaProbeDone=null;(async()=>{" + body + "})().then(()=>{window.__novaProbeDone={ok:true}},e=>{window.__novaProbeDone={ok:false,error:String(e&&e.name)}});void 0");
        long until = SystemClock.elapsedRealtime() + 10_000;
        while (SystemClock.elapsedRealtime() < until) {
            Object value = new JSONTokener(eval(view, "window.__novaProbeDone")).nextValue();
            if (value instanceof JSONObject) {
                assertTrue("Synthetic fixture operation failed: " + ((JSONObject)value).optString("error"), ((JSONObject)value).getBoolean("ok")); return;
            }
            SystemClock.sleep(100);
        }
        fail("Synthetic fixture operation timed out");
    }
    private void seed(WebView view) throws Exception {
        String key = JSONObject.quote(account), db = JSONObject.quote("karma_offline_" + account);
        run(view, "localStorage.setItem('karma.mobile.account'," + key + ");localStorage.setItem('karma-wake-session-v1'," + JSONObject.quote(nonce) + ");"
            + "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + db + ",1);req.onupgradeneeded=()=>{for(const [name,keyPath] of [['tasks','id'],['dayLogs','id'],['outbox','clientMutationId'],['meta','key']])req.result.createObjectStore(name,{keyPath});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});"
            + "try{await new Promise((resolve,reject)=>{const tx=db.transaction(['tasks','outbox','meta'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);"
            + "tx.objectStore('tasks').put({id:'confirmed',title:'Synthetic confirmed task',userId:" + key + ",version:1});"
            + "tx.objectStore('outbox').put({clientMutationId:'synthetic-mutation',operation:'CREATE_TASK',entityType:'TASK',entityId:'pending',payload:{title:'Synthetic pending task'},createdAt:1,retries:0});"
            + "tx.objectStore('meta').put({key:'userProfile',value:{id:" + key + "}});});}finally{db.close();}");
        assertTrue(app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", scope).commit());
    }
    private String inspect(String binding) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        NovaWorkerHost.inspect(app, binding, (status, tasks, pending) -> { result.set(status + ":" + tasks + ":" + pending); done.countDown(); });
        assertTrue("Native worker callback timed out", done.await(22, TimeUnit.SECONDS));
        return result.get();
    }
    private NovaWorkerHost.Result readCommand(String binding, String transcript) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<NovaWorkerHost.Result> result = new AtomicReference<>();
        NovaWorkerHost.executeRead(app, binding, transcript, reply -> { result.set(reply); done.countDown(); });
        assertTrue("Worker command callback timed out", done.await(22, TimeUnit.SECONDS));
        return result.get();
    }

    private void verifyRead() throws Exception {
        NovaWorkerHost.Result result = readCommand(scope, "what are my tasks");
        assertEquals("read_complete", result.status);
        assertTrue(result.text.contains("Synthetic confirmed task"));
        assertTrue(result.text.contains("Synthetic pending task"));
        assertTrue(result.text.contains("waiting to sync"));
        assertNull(result.account); assertNull(result.nonce);
    }

    private String verifyProfile(int status, String body, boolean rotateScope) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        AtomicReference<String> submittedAccount = new AtomicReference<>();
        NovaAccountVerifier.verify(app, scope, (boundAccount, response) -> {
            submittedAccount.set(boundAccount);
            if (rotateScope) app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").apply();
            response.resolve(status, body, Map.of());
            // Duplicate callback must not produce a second delivery.
            response.resolve(200, body, Map.of());
        }, (outcome, verifiedAccount) -> {
            result.set(outcome + ":" + (verifiedAccount != null ? "account" : "none"));
            if (verifiedAccount != null && !account.equals(verifiedAccount)) result.set("wrong-account");
            done.countDown();
        });
        try {
            assertTrue("Native verification callback timed out", done.await(22, TimeUnit.SECONDS));
            assertEquals(account, submittedAccount.get());
            return result.get();
        } finally {
            if (rotateScope) assertTrue(app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", scope).commit());
        }
    }

    private void verifySyntheticAuth() throws Exception {
        // The real server contract checks the account header against its authenticated session.
        // These responses are synthetic; no production requests or credentials are used.
        String profile = "{\"username\":\"synthetic\",\"hasPassword\":true,\"recentOAuth\":false}";
        assertEquals("verified:account", verifyProfile(200, profile, false));
        assertEquals("reauthenticate:none", verifyProfile(401, "{}", false));
        assertEquals("account_denied:none", verifyProfile(403, "{}", false));
        assertEquals("invalid_profile:none", verifyProfile(200, "{}", false));
        assertEquals("binding_mismatch:none", verifyProfile(200, profile, true));
    }

    private String authorizeMutation(int profileCode, int healthCode, String healthBody, boolean rotateScope) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        AtomicReference<NovaMutationGrant> grant = new AtomicReference<>();
        java.util.concurrent.atomic.AtomicInteger healthCalls = new java.util.concurrent.atomic.AtomicInteger();
        String turnId = java.util.UUID.randomUUID().toString();
        NovaMutationAuthorization.authorize(app, scope, turnId,
            (ctx, binding, reply) -> NovaAccountVerifier.verify(ctx, binding, (boundAccount, response) -> {
                response.resolve(profileCode, "{\"username\":\"synthetic\",\"hasPassword\":true,\"recentOAuth\":false}", Map.of());
            }, reply), (ctx, verifiedAccount, response) -> {
                healthCalls.incrementAndGet();
                if (!account.equals(verifiedAccount)) { response.reject("wrong account", Map.of()); return; }
                if (rotateScope) app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff").apply();
                response.resolve(healthCode, healthBody, Map.of());
                response.resolve(200, "{\"status\":\"ready\"}", Map.of()); // duplicate callback
            }, (status, value) -> { result.set(status); grant.set(value); done.countDown(); });
        try {
            assertTrue("Mutation authorization callback timed out", done.await(22, TimeUnit.SECONDS));
            assertEquals(profileCode == 200 ? 1 : 0, healthCalls.get());
            if ("granted".equals(result.get())) {
                assertNotNull(grant.get());
                assertEquals(account, grant.get().account);
                instrumentation.runOnMainSync(() -> {
                    assertTrue(NovaMutationAuthorization.consume(app, grant.get(), scope, turnId));
                    assertFalse(NovaMutationAuthorization.consume(app, grant.get(), scope, turnId));
                });
            } else assertNull(grant.get());
            return result.get();
        } finally {
            if (rotateScope) assertTrue(app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().putString("wakeSessionScope", scope).commit());
        }
    }

    private void verifyMutationAuthorization() throws Exception {
        assertEquals("granted", authorizeMutation(200, 200, "{\"status\":\"ready\"}", false));
        assertEquals("policy_enforced", authorizeMutation(200, 200, "{\"status\":\"ready\",\"activeDeviceEnforced\":true}", false));
        assertEquals("policy_invalid", authorizeMutation(200, 200, "{\"status\":\"ready\",\"activeDeviceEnforced\":\"false\"}", false));
        assertEquals("policy_unavailable", authorizeMutation(200, 503, "{}", false));
        assertEquals("reauthenticate", authorizeMutation(401, 200, "{\"status\":\"ready\"}", false));
        assertEquals("scope_changed", authorizeMutation(200, 200, "{\"status\":\"ready\"}", true));
    }

    private void phase(String name) {
        android.os.Bundle status = new android.os.Bundle(); status.putString("stream", "\nRC5WorkerProbe: " + name + "\n"); instrumentation.sendStatus(2, status);
    }

    /** Real native engine ownership without requesting microphone permission or changing the assistant role. */
    private void verifyIdleSpeechTransfer() {
        instrumentation.runOnMainSync(() -> {
            Object uiOwner = new Object(), serviceOwner = new Object();
            assertEquals("none", NovaSpeechRuntime.ownerKind());
            assertFalse(NovaSpeechRuntime.serviceAttached());
            NovaSpeechRuntime.attachService(app, serviceOwner);
            try {
                NovaSpeechEngine ui = NovaSpeechRuntime.acquireUi(app, uiOwner);
                assertNotNull(ui); assertTrue(ui.canYieldToService());
                NovaSpeechEngine service = NovaSpeechRuntime.acquireService(app, serviceOwner);
                assertNotNull(service); assertNotSame(ui, service);
                assertEquals("service", NovaSpeechRuntime.ownerKind());
                NovaSpeechRuntime.release(uiOwner);
                assertSame(service, NovaSpeechRuntime.ownedBy(serviceOwner));
                assertNull(NovaSpeechRuntime.acquireUi(app, uiOwner));
            } finally {
                NovaSpeechRuntime.release(uiOwner);
                NovaSpeechRuntime.detachService(serviceOwner);
            }
            assertEquals("none", NovaSpeechRuntime.ownerKind());
            assertFalse(NovaSpeechRuntime.serviceAttached());
        });
    }

    @Test public void actualRuntimeAfterActivityDestruction() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<WebView> ref = new AtomicReference<>();
            scenario.onActivity(activity -> ref.set(activity.getBridge().getWebView()));
            WebView ui = ref.get(); assertNotNull(ui); waitPage(ui);
            if (chatProbe()) {
                assertEquals("true", eval(ui, "document.querySelector('meta[name=nova-probe-fixture]')?.content==='stage10-isolated-v1'"));
                phase("isolated_fixture_page_pass");
            }
            seed(ui);
            assertEquals("ready:2:1", inspect(scope));
            phase("actual_snapshot_and_outbox_projection_pass");
            assertEquals("binding_mismatch:0:0", inspect("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"));
            phase("native_scope_mismatch_pass");
            run(ui, "localStorage.setItem('karma-wake-session-v1'," + JSONObject.quote(java.util.UUID.randomUUID().toString()) + ");");
            assertEquals("binding_mismatch:0:0", inspect(scope));
            phase("stale_browser_session_rejected_pass");
            run(ui, "localStorage.setItem('karma-wake-session-v1'," + JSONObject.quote(nonce) + ");");
            if (chatProbe()) verifyFixtureBinding(ui);
        }
        if (chatProbe()) {
            assertNull("Native session binding changed during Activity teardown", NovaWorkerHost.rejection(app, scope));
            WebView check = cleanupView();
            try { verifyFixtureBinding(check); }
            finally { instrumentation.runOnMainSync(check::destroy); }
            phase("fixture_binding_after_activity_destroyed_pass");
        }
        assertEquals("ready:2:1", inspect(scope));
        phase("actual_runtime_after_activity_destroyed_pass");
        if (chatProbe()) { verifyIdleSpeechTransfer(); phase("idle_speech_transfer_after_activity_destroyed_pass"); }
        CountDownLatch done = new CountDownLatch(2);
        AtomicReference<String> first = new AtomicReference<>(), second = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            NovaWorkerHost.inspect(app, scope, (status, tasks, pending) -> { first.set(status); done.countDown(); });
            NovaWorkerHost.inspect(app, scope, (status, tasks, pending) -> { second.set(status); done.countDown(); });
        });
        assertTrue(done.await(22, TimeUnit.SECONDS));
        assertEquals("ready", first.get()); assertEquals("busy", second.get());
        phase("exclusive_native_worker_admission_pass");
        CountDownLatch cancelled = new CountDownLatch(1);
        AtomicReference<String> cancellation = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            NovaWorkerHost.inspect(app, scope, (status, tasks, pending) -> { cancellation.set(status); cancelled.countDown(); });
            NovaWorkerHost.invalidateSession();
        });
        assertTrue(cancelled.await(22, TimeUnit.SECONDS));
        assertEquals("binding_mismatch", cancellation.get());
        assertEquals("ready:2:1", inspect(scope));
        phase("worker_session_invalidation_and_cleanup_pass");
        if (commandProbe()) {
            verifyRead(); phase("actual_read_command_after_activity_destroyed_pass");
            assertEquals("unsupported", readCommand(scope, "delete Synthetic confirmed task").status);
            assertEquals("unsupported", readCommand(scope, "create task New task").status);
            assertEquals("unsupported", readCommand(scope, "sync now").status);
            assertEquals("ready:2:1", inspect(scope));
            phase("worker_write_and_retry_denied_pass");
            assertEquals("binding_mismatch", readCommand("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "what are my tasks").status);
            phase("worker_command_scope_mismatch_pass");
            verifySyntheticAuth(); phase("synthetic_profile_verification_and_fencing_pass");
            if (chatProbe()) { verifyMutationAuthorization(); phase("synthetic_mutation_authorization_pass"); }
            if (dispatchProbe()) {
                assertEquals("completed", dispatchRead("what are my tasks", false)); phase("dispatch_read_after_activity_destroyed_pass");
                assertEquals("unsupported", dispatchRead("delete Synthetic confirmed task", false)); phase("dispatch_mutation_denied_pass");
                assertEquals("cancelled", dispatchRead("what are my tasks", true)); phase("dispatch_scope_rotation_no_delivery_pass");
            }
            if (chatProbe()) {
                assertEquals("read_complete", savedRead(scope, "what are my tasks", nonce).status);
                assertEquals("duplicate", savedRead(scope, "what are my tasks", nonce).status);
                assertEquals("unsupported", savedRead(scope, "delete Synthetic confirmed task", java.util.UUID.randomUUID().toString()).status);
                assertEquals("binding_mismatch", savedRead("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "what are my tasks", java.util.UUID.randomUUID().toString()).status);
                verifyInbox(); phase("durable_chat_after_activity_destroyed_pass");
                phase("duplicate_and_unsupported_chat_no_append_pass");
                assertEquals("unsupported", probeCreate(scope, "delete Synthetic confirmed task", CREATE_ID).status);
                assertEquals("binding_mismatch", probeCreate("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", CREATE_TEXT, CREATE_ID).status);
                verifyInbox();
                verifyFullInboxRejectsCreate();
                assertEquals("unsupported", dispatchAuthorized("delete Synthetic confirmed task", CREATE_ID, false, false, 0).status);
                assertEquals("authorization_policy", dispatchAuthorized(CREATE_TEXT, CREATE_ID, true, false, 1).status);
                assertEquals("binding_mismatch", dispatchAuthorized(CREATE_TEXT, CREATE_ID, false, true, 1).status);
                assertEquals("ready:2:1", inspect(scope)); verifyInbox();
                phase("dispatch_authorization_denied_no_write_pass");
                verifyReceiptCapacity();
                NovaWorkerHost.Result created = dispatchAuthorized(CREATE_TEXT, CREATE_ID, false, false, 1);
                assertEquals("create_complete", created.status);
                assertTrue(created.text.contains("queued to sync"));
                assertEquals("ready:3:2", inspect(scope));
                verifyCreateCommit(); phase("atomic_create_after_activity_destroyed_pass"); phase("authorized_dispatch_create_pass");
                assertEquals("duplicate", probeCreate(scope, CREATE_TEXT, CREATE_ID).status);
                verifyCreateCommit(); phase("atomic_create_replay_denied_pass");
            }
        }
    }

    private void verifyFixtureBinding(WebView view) throws Exception {
        assertNull("Native fixture scope mismatch or device locked", NovaWorkerHost.rejection(app, scope));
        assertEquals("Browser fixture account changed", "true", eval(view,
            "localStorage.getItem('karma.mobile.account')===" + JSONObject.quote(account)));
        assertEquals("Browser fixture nonce changed", "true", eval(view,
            "localStorage.getItem('karma-wake-session-v1')===" + JSONObject.quote(nonce)));
    }

    private WebView cleanupView() throws Exception {
        AtomicReference<WebView> ref = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            WebView view = new WebView(app);
            view.getSettings().setJavaScriptEnabled(true); view.getSettings().setDomStorageEnabled(true);
            view.getSettings().setAllowFileAccess(false); view.getSettings().setAllowContentAccess(false);
            view.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                    boolean ok = PAGE.equals(r.getUrl().toString()) && "GET".equals(r.getMethod());
                    return new WebResourceResponse("text/html", "UTF-8", ok?200:403, ok?"OK":"Forbidden",
                        Map.of("Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'"),
                        new ByteArrayInputStream((ok?"<!doctype html><title>Probe cleanup</title>":"").getBytes(StandardCharsets.UTF_8)));
                }
            });
            ref.set(view); view.loadUrl(PAGE);
        });
        WebView view = ref.get();
        try { waitPage(view); return view; }
        catch (Exception | AssertionError error) { instrumentation.runOnMainSync(view::destroy); throw error; }
    }

    @Test public void actualRuntimeAfterProcessRestart() throws Exception {
        // No Activity has been created in this instrumentation invocation.
        assertEquals(chatProbe() ? "ready:3:2" : "ready:2:1", inspect(scope));
        phase("actual_runtime_after_process_recreated_pass");
        if (chatProbe()) { verifyIdleSpeechTransfer(); phase("idle_speech_transfer_after_process_recreated_pass"); }
        if (commandProbe()) {
            verifyRead(); phase("actual_read_command_after_process_recreated_pass");
            assertEquals("verified:account", verifyProfile(200, "{\"username\":\"synthetic\",\"hasPassword\":true,\"recentOAuth\":false}", false));
            phase("synthetic_profile_verification_after_process_recreated_pass");
            if (chatProbe()) { verifyMutationAuthorization(); phase("synthetic_mutation_authorization_after_process_recreated_pass"); }
            if (dispatchProbe()) {
                assertEquals("completed", dispatchRead("what are my tasks", false)); phase("dispatch_read_after_process_recreated_pass");
            }
            if (chatProbe()) {
                verifyInbox(2); phase("durable_chat_after_process_recreated_pass");
                // The original read was saved before CREATE_ID was committed.
                // Recomputing it now produces a different answer for the same chat ID.
                NovaWorkerHost.Result updatedList = readCommand(scope, "what are my tasks");
                assertEquals("read_complete", updatedList.status);
                assertTrue("Created task must be visible in the new read", updatedList.text.contains("Synthetic background creation"));
                assertEquals("journal_invalid", savedRead(scope, "what are my tasks", nonce).status);
                verifyInbox(2); phase("changed_read_replay_rejected_after_process_recreated_pass");
                verifyCreateCommit();
                assertEquals("duplicate", dispatchAuthorized(CREATE_TEXT, CREATE_ID, false, false, 1).status);
                verifyCreateCommit(); phase("atomic_create_after_process_recreated_pass"); phase("authorized_dispatch_replay_after_restart_pass");
            }
        }
        WebView cleanup = cleanupView();
        try {
            run(cleanup, "localStorage.removeItem('karma.mobile.account');localStorage.removeItem('karma-wake-session-v1');");
            assertEquals("binding_missing:0:0", inspect(scope));
            phase("signed_out_browser_binding_rejected_pass");
            if (commandProbe()) {
                assertEquals("binding_missing", readCommand(scope, "what are my tasks").status);
                phase("signed_out_read_command_denied_pass");
            }
            if (chatProbe()) {
                assertEquals("binding_missing", savedRead(scope, "what are my tasks", java.util.UUID.randomUUID().toString()).status);
                verifyInbox(2); phase("signed_out_chat_write_denied_pass");
                assertEquals("binding_missing", probeCreate(scope, CREATE_TEXT, java.util.UUID.randomUUID().toString()).status);
                verifyCreateCommit(); phase("signed_out_create_denied_pass");
            }
            run(cleanup, "await new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase(" + JSONObject.quote("karma_offline_" + account) + ");req.onsuccess=resolve;req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('blocked'));});");
            assertTrue(app.getSharedPreferences("skar", Context.MODE_PRIVATE).edit().remove("wakeSessionScope").commit());
            phase("synthetic_runtime_cleanup_pass");
        } finally { instrumentation.runOnMainSync(cleanup::destroy); }
    }
}
