package com.karma.app;

/** Monotonic two-minute inactivity policy. In-flight work never expires just because it is slow. */
final class ConversationNoticePolicy {
    static final long IDLE_MS = 120_000L;
    private ConversationNoticePolicy() {}

    static boolean busy(String state, boolean pendingAction) {
        return pendingAction || "thinking".equals(state) || "listening".equals(state) || "speaking".equals(state);
    }

    static long remaining(long lastActivity, long now) {
        if (now < lastActivity) return 0;
        return Math.max(0L, IDLE_MS - (now - lastActivity));
    }
}
