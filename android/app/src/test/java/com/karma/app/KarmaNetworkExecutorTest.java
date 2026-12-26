package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class KarmaNetworkExecutorTest {

    @Test(timeout = 10000)
    public void networkWorkDoesNotOccupyCallingThread() throws Exception {
        ThreadPoolExecutor executor = KarmaNetworkExecutor.create();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Thread caller = Thread.currentThread();

        try {
            Future<Thread> slowRequest = executor.submit(() -> {
                started.countDown();
                release.await();
                return Thread.currentThread();
            });

            assertTrue(started.await(3, TimeUnit.SECONDS));
            assertFalse(slowRequest.isDone());

            Future<Integer> next = executor.submit(() -> 42);
            assertFalse(next.isDone());

            release.countDown();

            assertNotSame(caller, slowRequest.get(3, TimeUnit.SECONDS));
            assertEquals(42, next.get(3, TimeUnit.SECONDS).intValue());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test(timeout = 10000)
    public void saturatedQueueNeverExecutesNetworkOnCaller() throws Exception {
        ThreadPoolExecutor executor = KarmaNetworkExecutor.create();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicBoolean overflowExecuted = new AtomicBoolean(false);

        try {
            executor.submit(() -> {
                started.countDown();
                release.await();
                return null;
            });

            assertTrue(started.await(3, TimeUnit.SECONDS));

            for (int i = 0; i < 32; i++) {
                executor.execute(() -> {});
            }

            assertEquals(32, executor.getQueue().size());

            try {
                executor.execute(() -> overflowExecuted.set(true));
                fail("Queue should reject excess work");
            } catch (RejectedExecutionException expected) {
                assertFalse(overflowExecuted.get());
            }
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }
}
