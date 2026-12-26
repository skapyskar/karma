package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import static com.karma.app.KarmaNetworkPolicy.Lane.*;
import java.util.concurrent.*;

public class KarmaNetworkPolicyTest {
    @Test public void routeSpecificLanesAndDeadlines() {
        assertEquals(ASSISTANT, KarmaNetworkPolicy.lane("/api/assistant/chat", "POST"));
        assertEquals(ASSISTANT, KarmaNetworkPolicy.lane("/api/assistant/background-text", "POST"));
        assertEquals(HISTORY, KarmaNetworkPolicy.lane("/api/assistant/sessions", "PUT"));
        assertEquals(HISTORY, KarmaNetworkPolicy.lane("/api/assistant/sessions", "GET"));
        assertEquals(CANCEL, KarmaNetworkPolicy.lane("/api/assistant/workflow/cancel", "POST"));
        assertEquals(CONTROL, KarmaNetworkPolicy.lane("/api/assistant/workflow?requestId=x", "GET"));
        assertEquals(CONTROL, KarmaNetworkPolicy.lane("/api/sync/realtime-token", "GET"));
        assertEquals(SYNC, KarmaNetworkPolicy.lane("/api/sync/pull?after=1", "GET"));
        assertEquals(READ, KarmaNetworkPolicy.lane("/api/auth/complete-profile", "GET"));
        assertEquals(READ, KarmaNetworkPolicy.lane("/api/fam/mine", "GET"));
        assertEquals(ORDERED, KarmaNetworkPolicy.lane("/api/auth/complete-profile", "POST"));
        assertEquals(ORDERED, KarmaNetworkPolicy.lane("/api/sync/push", "POST"));
        assertEquals(ORDERED, KarmaNetworkPolicy.lane("/api/assistant/approve", "POST"));
        assertEquals(ORDERED, KarmaNetworkPolicy.lane("/api/assistant/chat/other", "POST"));
        assertTrue(KarmaNetworkPolicy.callTimeoutMillis(ASSISTANT) > 60_000);
        assertTrue(KarmaNetworkPolicy.callTimeoutMillis(READ) < 30_000);
        assertTrue(KarmaNetworkPolicy.queueTimeoutMillis(CANCEL) < KarmaNetworkPolicy.queueTimeoutMillis(ORDERED));
        assertFalse(KarmaNetworkPolicy.cancelInFlight("POST", ORDERED));
        assertFalse(KarmaNetworkPolicy.cancelInFlight("PUT", HISTORY));
        assertTrue(KarmaNetworkPolicy.cancelInFlight("GET", READ));
        assertTrue(KarmaNetworkPolicy.cancelInFlight("POST", ASSISTANT));
    }
    @Test(timeout=10000) public void heldAssistantAndHistoryCannotBlockOtherWorkers() throws Exception {
        CountDownLatch started = new CountDownLatch(2), release = new CountDownLatch(1);
        ThreadPoolExecutor ai = KarmaNetworkExecutor.createBounded("ai",1,2);
        ThreadPoolExecutor history = KarmaNetworkExecutor.createBounded("history",1,4);
        ThreadPoolExecutor[] others = {KarmaNetworkExecutor.create(),KarmaNetworkExecutor.create("sync"),
            KarmaNetworkExecutor.createInteractiveReads(),KarmaNetworkExecutor.createBounded("control",2,8),KarmaNetworkExecutor.createBounded("cancel",1,4)};
        try {
            Callable<Void> hold=()->{started.countDown(); release.await();return null;};
            ai.submit(hold); history.submit(hold);
            assertTrue(started.await(2,TimeUnit.SECONDS));
            for (ThreadPoolExecutor worker: others) assertEquals(42,worker.submit(()->42).get(2,TimeUnit.SECONDS).intValue());
        } finally {release.countDown();ai.shutdownNow();history.shutdownNow();for(ThreadPoolExecutor worker:others) worker.shutdownNow();}
    }
    @Test public void expiredOrCancelledTicketCannotStart() {
        KarmaQueuedRequest ticket = new KarmaQueuedRequest(100,20);
        assertFalse(ticket.tryStart(120));
        assertTrue(ticket.cancelBeforeStart());
        assertFalse(ticket.tryStart(110));
        KarmaQueuedRequest dispatched = new KarmaQueuedRequest(100,20);
        assertTrue(dispatched.tryStart(119));
        assertFalse(dispatched.cancelBeforeStart());
        assertFalse(dispatched.tryStart(119));
    }
}
