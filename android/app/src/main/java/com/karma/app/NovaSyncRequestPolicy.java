package com.karma.app;

/** Only the existing two task sync endpoints are exposed to the packaged worker. */
final class NovaSyncRequestPolicy {
    static final int MAX_REQUESTS = 8;
    static final int MAX_BODY = 256 * 1024;
    static final int MAX_REPLY = 256 * 1024;
    private NovaSyncRequestPolicy() {}
    static boolean allows(String path, String method, String body) {
        if (path == null || method == null || body == null) return false;
        if ("GET".equals(method)) return body.isEmpty() && path.matches("/api/sync/pull\\?after=(0|[1-9][0-9]{0,18})&sharedAfter=(0|[1-9][0-9]{0,18})&sharedBootstrap=[01]&limit=25");
        return "POST".equals(method) && "/api/sync/push".equals(path) && !body.isEmpty() && body.length() <= MAX_BODY;
    }
}
