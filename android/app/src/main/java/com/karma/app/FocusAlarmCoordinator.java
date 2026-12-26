package com.karma.app;

import java.util.UUID;
import java.util.function.Supplier;

/** Durable native delivery fence. This is not the timer authority: a caller must
 * reserve before any IndexedDB timer/cue write and finish only with its committed
 * deadline. A stranded reservation deliberately blocks same-scope writes until
 * a separately fenced reconciliation proves the old writer has stopped.
 * All instances sharing a store must share a lock (the Android adapter does). */
final class FocusAlarmCoordinator {
    static final long MAX_FUTURE_MS = 180 * 60_000L;
    static final long MAX_LATE_MS = 30 * 60_000L;
    enum Phase { RESERVED, ARMED, CONSUMED, CANCELLED }
    enum Result { SCHEDULED, CANCELLED, STALE, UNCERTAIN, DELIVERED, SUPPRESSED }
    static final class Entry {
        final String scope, token, reservationOwner;
        final Phase phase;
        final long deadline;
        Entry(String scope, String token, Phase phase, long deadline) {
            this(scope,token,phase,deadline,null);
        }
        Entry(String scope, String token, Phase phase, long deadline, String reservationOwner) {
            if (reservationOwner != null && (phase != Phase.RESERVED || !validToken(reservationOwner))) throw new IllegalArgumentException("Invalid reservation owner");
            if (!validScope(scope) || !validToken(token) || phase == null ||
                ((phase == Phase.ARMED || phase == Phase.CONSUMED) ? deadline <= 0 : deadline != 0)) {
                throw new IllegalArgumentException("Invalid Focus alarm record");
            }
            this.scope=scope; this.token=token; this.phase=phase; this.deadline=deadline; this.reservationOwner=reservationOwner;
        }
    }
    interface Store {
        /** Null means genuinely absent. Corrupt/unreadable state must throw. */
        Entry read();
        boolean write(Entry entry);
    }
    interface Alarm {
        void schedule(String token, long deadline);
        void cancel(String token);
        void clearNotice();
        /** Returns true when the OS accepted a notification, not when seen. */
        boolean deliver();
    }
    private final Store store;
    private final Alarm alarm;
    private final Supplier<String> scope;
    private final Object lock;
    private static final String PROCESS_OWNER=UUID.randomUUID().toString();
    private final String processOwner;
    FocusAlarmCoordinator(Store store, Alarm alarm, Supplier<String> scope, Object lock) {
        this(store,alarm,scope,lock,PROCESS_OWNER);
    }
    FocusAlarmCoordinator(Store store, Alarm alarm, Supplier<String> scope, Object lock, String processOwner) {
        if (!validToken(processOwner)) throw new IllegalArgumentException("Invalid process owner");
        this.processOwner=processOwner;
        this.store=store; this.alarm=alarm; this.scope=scope; this.lock=lock;
    }
    static boolean validScope(String scope) { return scope != null && scope.matches("[a-f0-9]{64}"); }
    static boolean validToken(String token) { return token != null && token.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"); }
    private boolean current(String expected) { return validScope(expected) && expected.equals(scope.get()); }
    private static boolean matches(Entry entry, String scope, String token, Phase phase) {
        return entry != null && entry.phase == phase && entry.scope.equals(scope) && entry.token.equals(token);
    }
    private static boolean validDeadline(long now, long deadline) {
        return now > 0 && deadline > 0 && (deadline >= now ? deadline - now <= MAX_FUTURE_MS : now - deadline <= MAX_LATE_MS);
    }
    private void cancelOld(Entry entry) {
        // Once the reservation is durable, even a cancellation failure cannot
        // authorize an older pending broadcast. Cleanup is best effort only.
        if (entry != null) try { alarm.cancel(entry.token); } catch (RuntimeException ignored) {}
        try { alarm.clearNotice(); } catch (RuntimeException ignored) {}
    }
    /** Invalidate the old cue before permitting any timer/cue state write. */
    String reserve(String expectedScope) {
        synchronized (lock) {
            try {
                if (!current(expectedScope)) return null;
                Entry old=store.read();
                if (old != null && old.phase == Phase.RESERVED && old.scope.equals(expectedScope)) return null;
                String token=UUID.randomUUID().toString();
                if (!store.write(new Entry(expectedScope,token,Phase.RESERVED,0,processOwner))) return null;
                cancelOld(old);
                return current(expectedScope) ? token : null;
            } catch (RuntimeException error) { return null; }
        }
    }
    /** Only a different process incarnation may replace an orphaned reservation.
     * The app and its worker host share one process (manifest invariant). The
     * caller must first try exact intent reconciliation, then serialize a fresh
     * read/write of the committed IndexedDB timer under this replacement token.
     * Never infer a deadline or permit a live writer to lose its reservation. */
    String recoverOrphan(String expectedScope) {
        synchronized (lock) {
            try {
                if (!current(expectedScope)) return null;
                Entry old=store.read();
                if (old==null || old.phase!=Phase.RESERVED || !old.scope.equals(expectedScope) ||
                    old.reservationOwner==null || processOwner.equals(old.reservationOwner)) return null;
                String token=UUID.randomUUID().toString();
                if (!store.write(new Entry(expectedScope,token,Phase.RESERVED,0,processOwner))) return null;
                cancelOld(old);
                return current(expectedScope) ? token : null;
            } catch (RuntimeException error) { return null; }
        }
    }
    /** deadline=0 means the committed timer/cue state requires no alarm.
     * A failed/unknown timer transaction must NOT restore an old deadline. */
    Result finish(String expectedScope, String token, long deadline, long now) {
        synchronized (lock) {
            try {
                if (!current(expectedScope) || !validToken(token)) return Result.STALE;
                Entry existing=store.read();
                if (deadline==0 && matches(existing,expectedScope,token,Phase.CANCELLED)) return Result.CANCELLED;
                if (!matches(existing,expectedScope,token,Phase.RESERVED)) return Result.STALE;
                if (deadline == 0) {
                    return store.write(new Entry(expectedScope,token,Phase.CANCELLED,0)) ? Result.CANCELLED : Result.UNCERTAIN;
                }
                if (!validDeadline(now,deadline)) return Result.UNCERTAIN;
                Entry armed=new Entry(expectedScope,token,Phase.ARMED,deadline);
                // Persist before invoking the OS. Crash here leaves a repairable
                // armed record, not proof that an alarm was actually scheduled.
                if (!store.write(armed) || !current(expectedScope)) return Result.UNCERTAIN;
                alarm.schedule(token,deadline);
                return Result.SCHEDULED;
            } catch (RuntimeException error) { return Result.UNCERTAIN; }
        }
    }
    /** Only call after rereading the exact committed IndexedDB intent. Never
     * repair from the native record alone or after a consumed delivery. */
    Result repair(String expectedScope, String token, long deadline, long now) {
        synchronized (lock) {
            try {
                Entry entry=store.read();
                if (!current(expectedScope) || !validToken(token) || !matches(entry,expectedScope,token,Phase.ARMED) || entry.deadline != deadline) return Result.STALE;
                if (!validDeadline(now,deadline)) return Result.UNCERTAIN;
                alarm.schedule(token,deadline);
                return Result.SCHEDULED;
            } catch (RuntimeException error) { return Result.UNCERTAIN; }
        }
    }
    /** Lifecycle-only revocation. The owner must fence old writers before
     * invoking this; it is not a public way to steal an active reservation. */
    boolean revoke() {
        synchronized (lock) {
            try {
                Entry old=store.read();
                if (old != null && !store.write(new Entry(old.scope,old.token,Phase.CANCELLED,0))) return false;
                cancelOld(old);
                return true;
            } catch (RuntimeException error) { return false; }
        }
    }
    Result fire(String token, long now) {
        synchronized (lock) {
            try {
                Entry entry=store.read();
                if (!validToken(token) || entry == null || entry.phase != Phase.ARMED || !entry.token.equals(token) || !current(entry.scope) || now <= 0) return Result.STALE;
                if (now < entry.deadline) {
                    // Wall-clock adjustment or unexpected early callback. Never
                    // report completion early; only rearm a bounded future cue.
                    if (!validDeadline(now,entry.deadline)) return Result.SUPPRESSED;
                    alarm.schedule(token,entry.deadline);
                    return Result.SCHEDULED;
                }
                // At-most-once delivery attempt. An interruption after this
                // commit may lose the cue, but never replay it as new completion.
                if (!store.write(new Entry(entry.scope,token,Phase.CONSUMED,entry.deadline))) return Result.UNCERTAIN;
                if (!current(entry.scope) || !validDeadline(now,entry.deadline)) return Result.SUPPRESSED;
                return alarm.deliver() ? Result.DELIVERED : Result.SUPPRESSED;
            } catch (RuntimeException error) { return Result.UNCERTAIN; }
        }
    }
}
