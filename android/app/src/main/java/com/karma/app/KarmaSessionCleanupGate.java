package com.karma.app;

/** A late cookie callback must never run over a new session. */
final class KarmaSessionCleanupGate {
    private boolean active;
    private boolean blocked;
    private boolean callbackDone;
    private boolean workerDone;

    synchronized boolean begin() {
        if (active) return false;
        active = true;
        blocked = true;
        callbackDone = false;
        workerDone = false;
        return true;
    }

    synchronized boolean allowsRequests() { return !blocked; }

    synchronized void callbackFinished() {
        callbackDone = true;
        if (workerDone) active = false;
    }

    synchronized void workerFinished(boolean success) {
        workerDone = true;
        if (success && callbackDone) blocked = false;
        if (callbackDone) active = false;
    }
}
