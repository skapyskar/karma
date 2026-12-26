package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class ConversationNoticePolicyTest {
    @Test public void expiryUsesElapsedTimeAndExactTwoMinuteBoundary() {
        assertEquals(120_000L, ConversationNoticePolicy.remaining(10L, 10L));
        assertEquals(1L, ConversationNoticePolicy.remaining(10L, 120_009L));
        assertEquals(0L, ConversationNoticePolicy.remaining(10L, 120_010L));
        assertEquals(0L, ConversationNoticePolicy.remaining(10L, 180_010L));
        assertEquals(0L, ConversationNoticePolicy.remaining(10L, 9L));
    }
    @Test public void ongoingTurnsAndAdmissionDoNotExpire() {
        for (String state : new String[] { "thinking", "listening", "speaking" }) assertTrue(ConversationNoticePolicy.busy(state, false));
        assertTrue(ConversationNoticePolicy.busy("idle", true));
        assertFalse(ConversationNoticePolicy.busy("idle", false));
        assertFalse(ConversationNoticePolicy.busy("error", false));
    }
}
