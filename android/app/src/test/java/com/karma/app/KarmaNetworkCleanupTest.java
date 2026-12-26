package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.*;

public class KarmaNetworkCleanupTest {
    @Test(timeout = 10000)
    public void regularTrafficLeavesCleanupSlotAvailable() throws Exception {
        ThreadPoolExecutor executor = KarmaNetworkExecutor.create();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            executor.submit(() -> { started.countDown(); release.await(); return null; });
            assertTrue(started.await(3, TimeUnit.SECONDS));
            for (int i = 0; i < 31; i++) {
                assertTrue(KarmaNetworkExecutor.hasRegularCapacity(executor));
                executor.execute(() -> {});
            }
            assertFalse(KarmaNetworkExecutor.hasRegularCapacity(executor));
            Future<Integer> cleanup = executor.submit(() -> 42);
            release.countDown();
            assertEquals(42, cleanup.get(3, TimeUnit.SECONDS).intValue());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test public void successfulCleanupUnblocksRequestsOnlyAfterBothPartsFinish() {
        KarmaSessionCleanupGate gate = new KarmaSessionCleanupGate();
        assertTrue(gate.allowsRequests());
        assertTrue(gate.begin());
        assertFalse(gate.allowsRequests());
        assertFalse(gate.begin());
        gate.callbackFinished();
        assertFalse(gate.allowsRequests());
        gate.workerFinished(true);
        assertTrue(gate.allowsRequests());
    }

    @Test public void timedOutCleanupFencesNewSessionUntilSafeRetry() {
        KarmaSessionCleanupGate gate = new KarmaSessionCleanupGate();
        assertTrue(gate.begin());
        gate.workerFinished(false);
        assertFalse(gate.allowsRequests());
        assertFalse(gate.begin());
        gate.callbackFinished();
        assertFalse(gate.allowsRequests());
        assertTrue(gate.begin());
        gate.callbackFinished();
        gate.workerFinished(true);
        assertTrue(gate.allowsRequests());
    }
}
