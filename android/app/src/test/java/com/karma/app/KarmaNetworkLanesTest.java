package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.*;

public class KarmaNetworkLanesTest {
    @Test(timeout = 10000)
    public void slowBackgroundReadDoesNotOccupyOrderedLane() throws Exception {
        ThreadPoolExecutor background = KarmaNetworkExecutor.create("background-test");
        ThreadPoolExecutor ordered = KarmaNetworkExecutor.create("ordered-test");
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            Future<?> blocked = background.submit(() -> {
                started.countDown();
                release.await();
                return null;
            });
            assertTrue(started.await(3, TimeUnit.SECONDS));
            assertEquals(42, ordered.submit(() -> 42).get(3, TimeUnit.SECONDS).intValue());
            assertFalse(blocked.isDone());
        } finally {
            release.countDown();
            background.shutdownNow();
            ordered.shutdownNow();
        }
    }

    @Test public void onlyAllowlistedReadsCanUseBackgroundLane() {
        assertTrue(KarmaNetworkExecutor.isBackgroundRead("/api/sync/pull?after=10", "GET"));
        assertTrue(KarmaNetworkExecutor.isBackgroundRead("/api/sync/realtime-token", "GET"));
        assertTrue(KarmaNetworkExecutor.isBackgroundRead("/api/assistant/rules", "GET"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/sync/push", "POST"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/assistant/chat", "POST"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/assistant/rules", "POST"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/auth/session", "GET"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/sync/pull/other", "GET"));
    }

    @Test public void profileStatusDoesNotInvalidateBackgroundReads() {
        KarmaNetworkSessionGate gate = new KarmaNetworkSessionGate();
        long epoch = gate.snapshot();
        assertFalse(KarmaNetworkExecutor.isSessionChangingRequest("/api/auth/complete-profile", "GET"));
        assertFalse(KarmaNetworkExecutor.isSessionChangingRequest("/api/auth/complete-profile?check=1", "get"));
        assertFalse(KarmaNetworkExecutor.isBackgroundRead("/api/auth/complete-profile", "GET"));
        assertTrue(gate.isCurrent(epoch));
        for (String route : new String[]{"/api/auth/mobile-exchange", "/api/auth/credentials-login",
                "/api/auth/signup", "/api/auth/mobile-logout", "/api/auth/complete-profile"}) {
            assertTrue(KarmaNetworkExecutor.isSessionChangingRequest(route, "POST"));
        }
        assertTrue(KarmaNetworkExecutor.isSessionChangingRequest("/api/auth/session", "GET"));
        assertTrue(KarmaNetworkExecutor.isSessionChangingRequest("/api/auth/complete-profile/other", "GET"));
        assertTrue(KarmaNetworkExecutor.isSessionChangingRequest("/api/auth/complete-profile/../mobile-logout", "GET"));
    }

    @Test(timeout = 10000) public void interactiveReadsDoNotBlockOrderedOperations() throws Exception {
        ThreadPoolExecutor reads = KarmaNetworkExecutor.createInteractiveReads();
        ThreadPoolExecutor ordered = KarmaNetworkExecutor.create("ordered-test");
        CountDownLatch started = new CountDownLatch(2);
        CountDownLatch release = new CountDownLatch(1);
        try {
            for (int i = 0; i < 2; i++) reads.submit(() -> { started.countDown(); release.await(); return null; });
            assertTrue(started.await(3, TimeUnit.SECONDS));
            assertEquals(42, ordered.submit(() -> 42).get(3, TimeUnit.SECONDS).intValue());
        } finally { release.countDown(); reads.shutdownNow(); ordered.shutdownNow(); }
    }

    @Test public void onlyExactSafeReadsCanUseInteractiveLane() {
        for (String route : new String[]{"/api/auth/complete-profile", "/api/assistant/connection", "/api/assistant/memory",
                "/api/assistant/availability", "/api/assistant/routines", "/api/assistant/sessions", "/api/fam/mine"}) {
            assertTrue(KarmaNetworkExecutor.isInteractiveRead(route + "?x=1", "GET"));
            assertFalse(KarmaNetworkExecutor.isInteractiveRead(route, "POST"));
            assertFalse(KarmaNetworkExecutor.isInteractiveRead(route, "PATCH"));
            assertFalse(KarmaNetworkExecutor.isInteractiveRead(route, "DELETE"));
        }
        assertFalse(KarmaNetworkExecutor.isInteractiveRead("/api/auth/session", "GET"));
        assertFalse(KarmaNetworkExecutor.isInteractiveRead("/api/assistant/workflow", "GET"));
        assertFalse(KarmaNetworkExecutor.isInteractiveRead("/api/assistant/chat", "POST"));
        assertFalse(KarmaNetworkExecutor.isInteractiveRead("/api/auth/complete-profile/../mobile-logout", "GET"));
    }

    @Test public void sessionTransitionsInvalidateOldReadsAndFenceNewReads() {
        KarmaNetworkSessionGate gate = new KarmaNetworkSessionGate();
        long before = gate.snapshot();
        assertTrue(gate.isCurrent(before));
        gate.beginChange();
        assertFalse(gate.isCurrent(before));
        assertEquals(-1L, gate.snapshot());
        gate.beginChange();
        gate.endChange();
        assertEquals(-1L, gate.snapshot());
        gate.endChange();
        long after = gate.snapshot();
        assertTrue(gate.isCurrent(after));
        assertFalse(gate.isCurrent(before));
    }
}
