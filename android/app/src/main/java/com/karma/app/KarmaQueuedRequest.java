package com.karma.app;

import java.util.concurrent.TimeUnit;

/** Atomic admission gate. Once dispatched, the outcome may be uncertain. */
final class KarmaQueuedRequest {
    static final long MAX_QUEUE_NANOS = TimeUnit.SECONDS.toNanos(15);
    private final long enqueuedAt;
    private final long maxQueueNanos;
    private boolean started;
    private boolean cancelled;

    KarmaQueuedRequest(long enqueuedAt) { this(enqueuedAt, MAX_QUEUE_NANOS); }
    KarmaQueuedRequest(long enqueuedAt, long maxQueueNanos) { this.enqueuedAt = enqueuedAt; this.maxQueueNanos = maxQueueNanos; }

    synchronized boolean tryStart(long now) {
        if (started || cancelled || now - enqueuedAt >= maxQueueNanos) return false;
        started = true;
        return true;
    }

    synchronized boolean cancelBeforeStart() {
        if (started || cancelled) return false;
        cancelled = true;
        return true;
    }
}
