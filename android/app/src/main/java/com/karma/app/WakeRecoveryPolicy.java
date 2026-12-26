package com.karma.app;

/** Bounded backoff for restarting the offline wake detector after recorder errors. */
final class WakeRecoveryPolicy {
    static final int MAX_RETRIES = 3;

    private WakeRecoveryPolicy() {}

    static boolean shouldRetry(int retryCount) {
        return retryCount < MAX_RETRIES;
    }

    static boolean shouldRearmAfterServiceStop(int restartCount) {
        return shouldRetry(restartCount);
    }

    static boolean shouldMarkUnexpectedServiceStop(String status) {
        return "starting".equals(status) || "preparing".equals(status) ||
            "listening".equals(status) || "reconnecting".equals(status);
    }

    /** A queued start is already an owner of the microphone transition and must be stopped before command capture. */
    static boolean requiresMicrophoneHandoff(String status) {
        return "starting".equals(status) || "preparing".equals(status) ||
            "listening".equals(status) || "reconnecting".equals(status) || "handoff".equals(status);
    }

    /**
     * A wake restart may be requested by both the foreground WebView and the
     * Android assistant service. Once a start is queued, later callers must
     * wait for onStartCommand to move the state to preparing.
     */
    static boolean shouldStart(String status, boolean enabled, boolean selected,
        boolean wakePending, boolean micHandoffPending) {
        if (!enabled || !selected || wakePending) return false;
        if ("starting".equals(status) || "preparing".equals(status) ||
            "listening".equals(status) || "reconnecting".equals(status)) return false;
        return !("handoff".equals(status) && micHandoffPending);
    }

    /** Ordinary handoff rearm must never acquire a second recorder or replace a pending wake. */
    static boolean shouldResumeRetainedService(String status, boolean enabled, boolean selected,
        boolean wakePending, boolean micHandoffPending, boolean releaseConfirmed) {
        return "handoff".equals(status) && releaseConfirmed &&
            shouldStart(status, enabled, selected, wakePending, micHandoffPending);
    }

    static long delayMillis(int retryNumber) {
        if (retryNumber < 1 || retryNumber > MAX_RETRIES) throw new IllegalArgumentException("Invalid wake retry number");
        return 1000L << (retryNumber - 1);
    }
}
