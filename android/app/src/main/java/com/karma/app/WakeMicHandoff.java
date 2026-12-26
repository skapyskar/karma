package com.karma.app;

/** One-shot acknowledgement that the wake recorder has been released. */
final class WakeMicHandoff {
    private Runnable waiting;
    private boolean releaseConfirmed;
    private boolean claimed;

    synchronized boolean isMicrophoneFree() { return !claimed && waiting == null; }

    synchronized void markWakeStarting() {
        releaseConfirmed = false;
        claimed = true;
    }

    synchronized boolean isReleaseConfirmed() {
        return releaseConfirmed;
    }

    /** If teardown already completed, return the callback immediately. */
    synchronized Runnable awaitReleaseOrReturn(Runnable callback) {
        if (releaseConfirmed) return callback;
        awaitRelease(callback);
        return null;
    }

    /** Called only after the service has released its recorder. */
    synchronized Runnable confirmRelease() {
        releaseConfirmed = true;
        claimed = false;
        return takeReleasedCallback();
    }

    synchronized void awaitRelease(Runnable callback) {
        if (waiting != null) throw new IllegalStateException("A wake microphone handoff is already pending");
        waiting = callback;
    }

    synchronized Runnable takeReleasedCallback() {
        Runnable callback = waiting;
        waiting = null;
        return callback;
    }

    synchronized boolean isWaitingForRelease() {
        return waiting != null;
    }
}
