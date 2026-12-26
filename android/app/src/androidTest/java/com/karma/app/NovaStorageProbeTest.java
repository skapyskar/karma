package com.karma.app;

import android.app.Instrumentation;
import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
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

/** Test-only. No production account, task store, cookie or mutation is accessed. */
@RunWith(AndroidJUnit4.class)
public final class NovaStorageProbeTest {
    private static final String ORIGIN = "https://localhost";
    private static final String PAGE = ORIGIN + "/__rc5_storage_probe__";
    private static final String TAG = "RC5StorageProbe";
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final Context context = instrumentation.getTargetContext().getApplicationContext();
    private String name;

    @Before public void isolate() {
        assertEquals("com.karma.app.rc5storageprobe", context.getPackageName());
        String token = InstrumentationRegistry.getArguments().getString("probeToken", "");
        assertTrue("Pass a random probeToken", token.matches("[a-f0-9-]{36}"));
        name = "karma_rc5_storage_probe_" + token;
    }

    private String evaluate(WebView view, String js) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(js, value -> {
            result.set(value); done.countDown();
        }));
        assertTrue("WebView evaluation timed out", done.await(5, TimeUnit.SECONDS));
        return result.get();
    }

    private void waitForPage(WebView view) throws Exception {
        long end = SystemClock.elapsedRealtime() + 20_000;
        while (SystemClock.elapsedRealtime() < end) {
            if ("true".equals(evaluate(view, "location.origin === 'https://localhost' && document.readyState === 'complete' && isSecureContext"))) return;
            SystemClock.sleep(100);
        }
        fail("Expected secure Capacitor origin https://localhost");
    }

    private WebView makeWorker() throws Exception {
        AtomicReference<WebView> ref = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            WebView view = new WebView(context);
            view.getSettings().setJavaScriptEnabled(true);
            view.getSettings().setDomStorageEnabled(true);
            view.getSettings().setAllowFileAccess(false);
            view.getSettings().setAllowContentAccess(false);
            view.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                    if (PAGE.equals(request.getUrl().toString()) && "GET".equals(request.getMethod())) {
                        byte[] html = "<!doctype html><meta charset=utf-8><title>RC5 storage probe</title>".getBytes(StandardCharsets.UTF_8);
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", Map.of(
                            "Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                            "Cache-Control", "no-store"), new ByteArrayInputStream(html));
                    }
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Map.of(), new ByteArrayInputStream(new byte[0]));
                }
            });
            ref.set(view);
            view.loadUrl(PAGE);
        });
        WebView view = ref.get();
        try { waitForPage(view); return view; }
        catch (Exception | AssertionError error) { destroy(view); throw error; }
    }

    private void destroy(WebView view) {
        if (view != null) instrumentation.runOnMainSync(() -> { view.stopLoading(); view.destroy(); });
    }

    // evaluateJavascript cannot await promises directly. Poll only inside this bounded test harness.
    private void start(WebView view, String body) throws Exception {
        evaluate(view, "window.__rc5ProbeResult=null;(async()=>{" + body + "})().then(value=>{window.__rc5ProbeResult={ok:true,value};},error=>{window.__rc5ProbeResult={ok:false,error:String(error && error.name || 'Error')};});void 0");
    }
    private Object finish(WebView view) throws Exception {
        long end = SystemClock.elapsedRealtime() + 12_000;
        while (SystemClock.elapsedRealtime() < end) {
            Object value = new JSONTokener(evaluate(view, "window.__rc5ProbeResult")).nextValue();
            if (value instanceof JSONObject) {
                JSONObject reply = (JSONObject) value;
                assertTrue("Probe JS error: " + reply.optString("error"), reply.getBoolean("ok"));
                return reply.get("value");
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError("IndexedDB or coordination operation timed out");
    }
    private Object run(WebView view, String body) throws Exception { start(view, body); return finish(view); }

    private String dbOperation(String mode) {
        String operation;
        if ("seed".equals(mode)) operation = "store.put({key:'value',value:0});result=0;";
        else if ("increment".equals(mode)) operation = "const read=store.get('value');read.onsuccess=()=>{if(!read.result){tx.abort();return;}result=read.result.value+1;store.put({key:'value',value:result});};";
        else operation = "const read=store.get('value');read.onsuccess=()=>{if(!read.result){tx.abort();return;}result=read.result.value;};";
        return "const db=await new Promise((resolve,reject)=>{const req=indexedDB.open(" + JSONObject.quote(name) + ",1);req.onupgradeneeded=()=>req.result.createObjectStore('meta',{keyPath:'key'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});"
            + "try{return await new Promise((resolve,reject)=>{const tx=db.transaction('meta','" + ("read".equals(mode)?"readonly":"readwrite") + "');const store=tx.objectStore('meta');let result;tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error||new Error('aborted'));" + operation + "});}finally{db.close();}";
    }
    private void value(WebView view, String mode, int expected) throws Exception {
        assertEquals(expected, ((Number) run(view, dbOperation(mode))).intValue());
    }
    private void deleteProbe(WebView view) throws Exception {
        run(view, "localStorage.removeItem(" + JSONObject.quote(name) + ");return await new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase(" + JSONObject.quote(name) + ");req.onsuccess=()=>resolve(true);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('blocked'));});");
    }
    private void phase(String event) { Log.i(TAG, event); instrumentation.sendStatus(2, status(event)); }
    private android.os.Bundle status(String event) { android.os.Bundle b = new android.os.Bundle(); b.putString("stream", "\nRC5StorageProbe: " + event + "\n"); return b; }

    @Test public void sharedStorageAndActivityDestruction() throws Exception {
        WebView worker = null;
        ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class);
        try {
            AtomicReference<WebView> uiRef = new AtomicReference<>();
            scenario.onActivity(activity -> uiRef.set(activity.getBridge().getWebView()));
            WebView ui = uiRef.get();
            assertNotNull(ui);
            waitForPage(ui);
            value(ui, "seed", 0);
            run(ui, "localStorage.setItem(" + JSONObject.quote(name) + ",'synthetic');return true;");
            worker = makeWorker();
            value(worker, "read", 0);
            assertEquals("synthetic", run(worker, "return localStorage.getItem(" + JSONObject.quote(name) + ");"));
            value(worker, "increment", 1);
            value(ui, "read", 1);
            phase("same_origin_bidirectional_storage_pass");
            start(ui, dbOperation("increment"));
            start(worker, dbOperation("increment"));
            int a = ((Number) finish(ui)).intValue();
            int b = ((Number) finish(worker)).intValue();
            assertTrue((a == 2 && b == 3) || (a == 3 && b == 2));
            value(worker, "read", 3);
            phase("cross_context_transaction_serialization_pass");
            assertEquals(Boolean.TRUE, run(worker, "return !!navigator.locks;"));
            assertEquals(Boolean.TRUE, run(ui, "return !!navigator.locks;"));
            String lock = JSONObject.quote(name + "_lease");
            assertEquals(Boolean.TRUE, run(worker, "return await new Promise((resolve,reject)=>{navigator.locks.request(" + lock + ",()=>new Promise(release=>{window.__rc5Release=release;resolve(true);})).catch(reject);});"));
            assertEquals(Boolean.FALSE, run(ui, "return await navigator.locks.request(" + lock + ",{ifAvailable:true},l=>!!l);"));
            // A pending lock request is queued before the owner releases.
            start(ui, "return await navigator.locks.request(" + lock + ",l=>!!l);");
            evaluate(worker, "window.__rc5Release();void 0");
            assertEquals(Boolean.TRUE, finish(ui));
            phase("cross_context_exclusive_lock_pass");
            scenario.close(); scenario = null;
            value(worker, "increment", 4);
            phase("activity_destroyed_worker_storage_pass");
            destroy(worker); worker = null;
            worker = makeWorker();
            value(worker, "read", 4);
            phase("worker_recreated_storage_pass");
            // Keep only this synthetic marker for the separate process-restart test.
        } finally {
            if (scenario != null) scenario.close();
            destroy(worker);
        }
    }

    @Test public void restoreWithoutActivityAfterProcessRestart() throws Exception {
        WebView worker = makeWorker();
        try {
            value(worker, "read", 4);
            assertEquals("synthetic", run(worker, "return localStorage.getItem(" + JSONObject.quote(name) + ");"));
            phase("process_recreated_storage_pass");
            deleteProbe(worker);
            phase("synthetic_probe_cleanup_pass");
        } finally { destroy(worker); }
    }
}
