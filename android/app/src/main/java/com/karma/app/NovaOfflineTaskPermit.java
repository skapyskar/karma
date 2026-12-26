package com.karma.app;

/** Process-local, one-use authorization for one literal task title. No persisted credential. */
final class NovaOfflineTaskPermit {
    static final long TTL_MS = 60_000L;
    private String account, scope, title;
    private long epoch, issued, generation;
    static String title(String text, String prefix) {
        if (text == null || text.length() > 240) return null;
        String value = text.trim();
        if (!value.regionMatches(true, 0, prefix, 0, prefix.length())) return null;
        String title = value.substring(prefix.length());
        if (!title.matches("[A-Za-z0-9]+(?: [A-Za-z0-9]+)*") || title.length() > 120 ||
            title.matches("(?i).*(?:\\b(?:and|then|also|plus|except|unless|not|but|today|tomorrow|backlog|habit|task|quest|called|named|every|for|to|in|on|create|add|new|make|delete|remove|rename|set|change|complete|finish|move|start|stop|pause|resume|save|schedule|remind)\\b).*")) return null;
        return title;
    }
    synchronized long clear() { account = scope = title = null; epoch = issued = 0; return ++generation; }
    synchronized boolean arm(long ticket, String account, String scope, long epoch, String title, long now) {
        if (ticket != generation) return false;
        clear();
        if (account == null || account.isEmpty() || scope == null || epoch < 0 || now < 0 ||
            title == null || !title.equals(title("create offline task " + title, "create offline task "))) return false;
        this.account = account; this.scope = scope; this.epoch = epoch; this.title = title; this.issued = now;
        return true;
    }
    synchronized NovaMutationGrant take(String scope, String turnId, long epoch, String title, long now, boolean eligible) {
        NovaMutationGrant grant = eligible && account != null && this.scope.equals(scope) && this.epoch == epoch && this.title.equals(title) &&
            now >= issued && now - issued < TTL_MS ? new NovaMutationGrant(account, scope, turnId, epoch, now, issued + TTL_MS, title) : null;
        clear(); // All execution attempts burn the permit, even mismatches.
        return grant;
    }
}
