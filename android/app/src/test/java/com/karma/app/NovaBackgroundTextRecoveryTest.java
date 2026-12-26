package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaBackgroundTextRecoveryTest {
    private static final String SCOPE = "a".repeat(64);
    private static final String ID = "12345678-1234-4abc-8abc-123456789abc";
    private static final long NOW = 1_800_000_000_000L;

    @Test public void durableReceiptRoundTripsOnlyIdentityAndDeliveryBit() {
        for (boolean saved : new boolean[] { false, true }) {
            String encoded = NovaBackgroundTextRecovery.encode(SCOPE, ID, NOW, saved);
            NovaBackgroundTextRecovery.Attempt attempt = NovaBackgroundTextRecovery.read(encoded, SCOPE, NOW + 1);
            assertNotNull(attempt);
            assertEquals(ID, attempt.requestId());
            assertEquals(NOW, attempt.at());
            assertEquals(saved, attempt.saved());
            assertEquals(SCOPE + ":" + ID + ":" + NOW + ":" + (saved ? "saved" : "pending"), encoded);
        }
    }
    @Test public void malformedForeignExpiredOrFutureReceiptIsNeverUsed() {
        String encoded = NovaBackgroundTextRecovery.encode(SCOPE, ID, NOW, false);
        assertNull(NovaBackgroundTextRecovery.read(encoded, "b".repeat(64), NOW));
        assertNull(NovaBackgroundTextRecovery.read(encoded, SCOPE, NOW + 86_400_001L));
        assertNull(NovaBackgroundTextRecovery.read(encoded, SCOPE, NOW - 1));
        for (String bad : new String[] { null, "", encoded + ":question", encoded.replace("pending", "completed"), encoded.replace(ID, "arbitrary/query"), encoded.replace(Long.toString(NOW), "0"), encoded.replace(Long.toString(NOW), "999999999999999999999999") }) {
            assertNull(NovaBackgroundTextRecovery.read(bad, SCOPE, NOW));
        }
        assertNull(NovaBackgroundTextRecovery.encode(SCOPE, "arbitrary/query", NOW, false));
        assertNull(NovaBackgroundTextRecovery.encode("bad", ID, NOW, false));
    }
    @Test public void completedServerWorkIsNotProofOfLocalAnswerDelivery() {
        String message = NovaBackgroundTextRecovery.deliveryMessage(200, "COMPLETED", true, true);
        assertTrue(message.contains("server completed"));
        assertTrue(message.contains("if the answer was never delivered"));
        assertTrue(message.contains("recover AI answer"));
        assertFalse(message.contains("was saved"));
        assertTrue(NovaBackgroundTextRecovery.deliveryMessage(200, "COMPLETED", true, false).contains("recorded issue"));
    }
    @Test public void invalidAndInProgressResponsesNeverClaimCompletion() {
        for (String state : new String[] { "EXECUTING", "OUTCOME_UNKNOWN", "COMMITTED", "FAILED", "CANCELLED", "UNKNOWN", null }) {
            assertFalse(NovaBackgroundTextRecovery.deliveryMessage(200, state, true, true).contains("server completed"));
        }
        assertFalse(NovaBackgroundTextRecovery.deliveryMessage(200, "COMPLETED", false, true).contains("server completed"));
        assertTrue(NovaBackgroundTextRecovery.deliveryMessage(404, null, false, false).contains("No saved server workflow"));
        assertTrue(NovaBackgroundTextRecovery.deliveryMessage(403, null, false, false).contains("authorize"));
        assertTrue(NovaBackgroundTextRecovery.deliveryMessage(503, "COMPLETED", true, true).contains("Could not confirm"));
    }
    @Test public void recoveryIsExplicitAndOnlyAcceptsExactCompletedText() {
        assertTrue(NovaBackgroundTextPolicy.recoverCommand("Recover AI answer."));
        assertFalse(NovaBackgroundTextPolicy.recoverCommand("recover AI answer and start focus"));
        assertEquals("Explain Redis", NovaBackgroundTextPolicy.recoverableQuestion("Ask AI with recovery: Explain Redis"));
        assertNull(NovaBackgroundTextPolicy.recoverableQuestion("Ask AI Explain Redis"));
        String text = "Redis is a cache.\n\n(No Karma actions were performed.)";
        assertEquals(text, NovaBackgroundTextRecovery.recoveredAnswer(ID, ID, "background-text-v1", "COMPLETED", "workflow", text, 5));
        assertNull(NovaBackgroundTextRecovery.recoveredAnswer(ID, "other", "background-text-v1", "COMPLETED", "workflow", text, 5));
        assertNull(NovaBackgroundTextRecovery.recoveredAnswer(ID, ID, "action-plan-v1", "COMPLETED", "workflow", text, 5));
        assertNull(NovaBackgroundTextRecovery.recoveredAnswer(ID, ID, "background-text-v1", "FAILED", "workflow", text, 5));
        assertNull(NovaBackgroundTextRecovery.recoveredAnswer(ID, ID, "background-text-v1", "COMPLETED", "workflow", text, 6));
        assertNull(NovaBackgroundTextRecovery.recoveredAnswer(ID, ID, "background-text-v1", "COMPLETED", "workflow", "partial", 5));
    }
    @Test public void explicitStatusCommandCannotBeConfusedWithProviderQuestion() {
        for (String command : new String[] { "Check AI status", "check A I status.", " CHECK AI STATUS? " }) {
            assertTrue(NovaBackgroundTextPolicy.statusCommand(command));
            assertNull(NovaBackgroundTextPolicy.question(command));
        }
        for (String command : new String[] { null, "AI status", "check my task status", "check AI status and create a task", "Ask AI check AI status" }) {
            assertFalse(NovaBackgroundTextPolicy.statusCommand(command));
        }
    }
}
