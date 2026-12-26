package com.karma.app;

import static org.junit.Assert.*;
import org.junit.After;
import org.junit.Test;

public final class WakeHandoffTest {
    private static final String SESSION = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    private static final String SCOPE = WakeSessionScope.create("account-a", SESSION);

    @After public void clear() { WakeHandoff.clear(); }

    @Test public void payloadSurvivesRepeatedPollsUntilAcknowledged() {
        WakeHandoff.Payload published = WakeHandoff.publish("show my tasks", 0.91f, SCOPE, 1000L);
        WakeHandoff.Payload first = WakeHandoff.peek(published.token, SCOPE, 1001L);
        WakeHandoff.Payload second = WakeHandoff.peek(published.token, SCOPE, 1002L);
        assertNotNull(first);
        assertEquals("show my tasks", first.command);
        assertEquals(first.correlationId, second.correlationId);
        assertEquals(Float.valueOf(0.91f), second.confidence);
        assertFalse(WakeHandoff.acknowledge("other-event", SCOPE, 1003L));
        assertNotNull(WakeHandoff.peek(published.token, SCOPE, 1004L));
        assertTrue(WakeHandoff.acknowledge(first.correlationId, SCOPE, 1005L));
        assertNull(WakeHandoff.peek(published.token, SCOPE, 1006L));
    }

    @Test public void wrongSessionCannotReadOrAcknowledgeWakeCommand() {
        WakeHandoff.Payload published = WakeHandoff.publish("complete my task", null, SCOPE, 2000L);
        String otherScope = WakeSessionScope.create("account-a", "a47ac10b-58cc-4372-a567-0e02b2c3d479");
        WakeHandoff.Payload pending = WakeHandoff.peek(published.token, SCOPE, 2000L);
        assertNotNull(pending);
        assertFalse(WakeHandoff.acknowledge(pending.correlationId, otherScope, 2000L));
        assertNotNull(WakeHandoff.peek(published.token, SCOPE, 2000L));
        assertNull(WakeHandoff.peek(published.token, otherScope, 2001L));
        assertFalse(WakeHandoff.isPending(2002L));
        assertFalse(WakeHandoff.acknowledge("unrelated", otherScope, 2003L));
    }

    @Test public void missingSessionScopeDiscardsPendingWakeInsteadOfBlockingRearm() {
        WakeHandoff.Payload pending = WakeHandoff.publish("show my tasks", null, SCOPE, 2500L);
        assertNull(WakeHandoff.peek(pending.token, null, 2501L));
        assertFalse(WakeHandoff.isPending(2502L));
    }

    @Test public void expiredWakeCannotBeReadOrAcknowledged() {
        WakeHandoff.Payload pending = WakeHandoff.publish("start focus", 0.8f, SCOPE, 3000L);
        assertNotNull(pending);
        long expiry = 3000L + WakeHandoff.TTL_MILLIS;
        assertNull(WakeHandoff.peek(pending.token, SCOPE, expiry));
        assertFalse(WakeHandoff.acknowledge(pending.correlationId, SCOPE, expiry));
        assertFalse(WakeHandoff.isPending(expiry));
    }

    @Test public void publishingAnotherWakeInvalidatesEarlierAcknowledgement() {
        WakeHandoff.Payload first = WakeHandoff.publish("first", null, SCOPE, 4000L);
        String firstId = WakeHandoff.peek(first.token, SCOPE, 4001L).correlationId;
        WakeHandoff.Payload second = WakeHandoff.publish("second", null, SCOPE, 4002L);
        assertFalse(WakeHandoff.acknowledge(firstId, SCOPE, 4003L));
        assertEquals("second", WakeHandoff.peek(second.token, SCOPE, 4004L).command);
    }

    @Test public void activityPayloadRestoresAfterProcessRecreationUntilAcknowledged() {
        WakeHandoff.Payload source = WakeHandoff.publish("what are my tasks", 0.88f, SCOPE, 5000L);
        WakeHandoff.clear(); // Simulate Android reclaiming the original application process.
        WakeHandoff.Payload restored = WakeHandoff.restore(source.token, source.correlationId, source.command,
            source.confidence, source.ownerScope, source.expiresAt, SCOPE, 5001L, "", "", 0L);
        assertNotNull(restored);
        assertEquals(source.correlationId, restored.correlationId);
        assertEquals(source.command, WakeHandoff.peek(source.token, SCOPE, 5002L).command);
        assertTrue(WakeHandoff.acknowledge(source.correlationId, SCOPE, 5003L));
        WakeHandoff.clear();
        assertNull(WakeHandoff.restore(source.token, source.correlationId, source.command,
            source.confidence, source.ownerScope, source.expiresAt, SCOPE, 5004L,
            source.correlationId, SCOPE, 5003L + WakeHandoff.TTL_MILLIS));
    }

    @Test public void restorationRejectsStaleForeignAndMalformedLaunchPayloads() {
        WakeHandoff.Payload source = WakeHandoff.publish("private command", null, SCOPE, 6000L);
        WakeHandoff.clear();
        String otherScope = WakeSessionScope.create("account-b", SESSION);
        assertNull(WakeHandoff.restore(source.token, source.correlationId, source.command, null,
            source.ownerScope, source.expiresAt, otherScope, 6001L, "", "", 0L));
        assertNull(WakeHandoff.restore("bad-token", source.correlationId, source.command, null,
            source.ownerScope, source.expiresAt, SCOPE, 6001L, "", "", 0L));
        assertNull(WakeHandoff.restore(source.token, source.correlationId, source.command, null,
            source.ownerScope, 6000L + WakeHandoff.TTL_MILLIS, SCOPE, 6000L + WakeHandoff.TTL_MILLIS, "", "", 0L));
    }

    @Test public void acknowledgedIntentCannotRestoreAfterProcessRecreation() {
        WakeHandoff.Payload source = WakeHandoff.publish("private command", null, SCOPE, 7000L);
        assertTrue(WakeHandoff.acknowledge(source.correlationId, SCOPE, 7001L));
        WakeHandoff.clear(); // Simulate process death while Android still has the old launch intent.
        assertNull(WakeHandoff.restore(source.token, source.correlationId, source.command, null,
            source.ownerScope, source.expiresAt, SCOPE, 7002L,
            source.correlationId, SCOPE, 7001L + WakeHandoff.TTL_MILLIS));
    }
}
