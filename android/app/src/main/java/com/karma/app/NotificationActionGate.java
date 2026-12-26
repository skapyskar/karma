package com.karma.app;

import java.util.UUID;

/** Ephemeral, one-use UI ticket. Server approvals remain independently authorized. */
final class NotificationActionGate {
    private static final long TTL = 5 * 60_000L;
    private String token = "";
    private long expiresAt;
    private boolean busy;
    private boolean approval;
    static final long CLAIM_TTL = 10_000L;
    private String pendingToken = "";
    private String pendingKind = "";
    private long claimUntil;

    boolean isPending() { return !pendingToken.isEmpty(); }

    boolean claim(String value, String kind, long now) {
        if (!isPending() || !pendingToken.equals(value) || !pendingKind.equals(kind) ||
            now >= claimUntil || now < claimUntil - CLAIM_TTL) return false;
        clearPending();
        return true;
    }

    boolean abandonExpired(String value, long now) {
        if (!isPending() || !pendingToken.equals(value) || now < claimUntil) return false;
        clearPending();
        return true;
    }

    private void clearPending() { pendingToken = ""; pendingKind = ""; claimUntil = 0; }
    String rotate(boolean busy, boolean approval, long now) {
        clearPending();
        token = UUID.randomUUID().toString();
        this.busy = busy; this.approval = approval; expiresAt = now + TTL;
        return token;
    }
    boolean consume(String value, String kind, long now) {
        if (token.isEmpty() || !token.equals(value) || now >= expiresAt || now < expiresAt - TTL) return false;
        if (!("reply".equals(kind) && !busy || "approve".equals(kind) && !busy && approval || "cancel".equals(kind) && busy)) return false;
        clear();
        pendingToken = value;
        pendingKind = kind;
        claimUntil = now + CLAIM_TTL;
        return true;
    }
    boolean expiredCurrent(String value, long now) {
        return !token.isEmpty() && token.equals(value) && (now >= expiresAt || now < expiresAt - TTL);
    }
    void clear() { token = ""; expiresAt = 0; clearPending(); }
}
