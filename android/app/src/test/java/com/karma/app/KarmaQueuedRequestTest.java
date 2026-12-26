package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class KarmaQueuedRequestTest {
    @Test public void cancellationBeforeDispatchPreventsExecution() {
        KarmaQueuedRequest request = new KarmaQueuedRequest(0);
        assertTrue(request.cancelBeforeStart());
        assertFalse(request.tryStart(1));
        assertFalse(request.cancelBeforeStart());
    }

    @Test public void dispatchedRequestCannotBeReportedCancelled() {
        KarmaQueuedRequest request = new KarmaQueuedRequest(0);
        assertTrue(request.tryStart(1));
        assertFalse(request.cancelBeforeStart());
        assertFalse(request.tryStart(2));
    }

    @Test public void expiredQueuedRequestNeverDispatches() {
        KarmaQueuedRequest request = new KarmaQueuedRequest(100);
        assertFalse(request.tryStart(100 + KarmaQueuedRequest.MAX_QUEUE_NANOS));
    }

    @Test(timeout = 10000) public void blockedWorkerCannotExecuteCancelledMutation() throws Exception {
        ThreadPoolExecutor executor = KarmaNetworkExecutor.create();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicBoolean executed = new AtomicBoolean();
        KarmaQueuedRequest request = new KarmaQueuedRequest(System.nanoTime());
        try {
            executor.submit(() -> { started.countDown(); release.await(); return null; });
            assertTrue(started.await(3, TimeUnit.SECONDS));
            Future<?> queued = executor.submit(() -> {
                if (request.tryStart(System.nanoTime())) executed.set(true);
            });
            assertTrue(request.cancelBeforeStart());
            release.countDown();
            queued.get(3, TimeUnit.SECONDS);
            assertFalse(executed.get());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }
}
