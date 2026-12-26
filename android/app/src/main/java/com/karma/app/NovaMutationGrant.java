package com.karma.app;

/** In-memory, one-use admission proof. Not a server lease or a durable credential. */
final class NovaMutationGrant {
    static final long TTL_MS = 10_000L;
    final String account;
    private final String scope, turnId;
    private final long epoch, issued;
    private boolean consumed;
    final long offlineDeadline;
    final String offlineTitle;
    NovaMutationGrant(String account, String scope, String turnId, long epoch, long issued) {
        this(account, scope, turnId, epoch, issued, 0, null);
    }
    NovaMutationGrant(String account, String scope, String turnId, long epoch, long issued, long offlineDeadline, String offlineTitle) {
        this.offlineDeadline = offlineDeadline; this.offlineTitle = offlineTitle;
        this.account = account; this.scope = scope; this.turnId = turnId;
        this.epoch = epoch; this.issued = issued;
    }
    synchronized boolean consume(String scope, String turnId, long epoch, long now, boolean eligible) {
        // Burn on every attempt: a mismatched or expired proof cannot be recovered or retried.
        if (consumed) return false;
        consumed = true;
        return eligible && this.scope.equals(scope) && this.turnId.equals(turnId) && this.epoch == epoch &&
            now >= issued && now - issued < TTL_MS && (offlineDeadline == 0 || now < offlineDeadline);
    }
}
