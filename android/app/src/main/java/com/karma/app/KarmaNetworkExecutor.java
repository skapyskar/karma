package com.karma.app;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

final class KarmaNetworkExecutor {
    private KarmaNetworkExecutor() {}

    // The process-wide request runtime serializes admission across adapters.
    // Leave one queue slot available for the single admitted cleanup operation.
    static boolean hasRegularCapacity(ThreadPoolExecutor executor) {
        return executor.getQueue().remainingCapacity() > 1;
    }

    // Only explicitly allowlisted, account-scoped GET requests use this lane.
    static boolean isBackgroundRead(String path, String method) {
        if (!"GET".equalsIgnoreCase(method) || path == null) return false;
        int query = path.indexOf('?');
        String route = query < 0 ? path : path.substring(0, query);
        return "/api/sync/pull".equals(route)
            || "/api/sync/realtime-token".equals(route)
            || "/api/assistant/rules".equals(route);
    }

    // Profile status is a read-only account lookup and does not invalidate
    // concurrent background reads. All other auth routes
    // remain conservatively fenced, including profile credential updates.
    static boolean isSessionChangingRequest(String path, String method) {
        if (path == null || !path.startsWith("/api/auth/")) return false;
        int query = path.indexOf('?');
        String route = query < 0 ? path : path.substring(0, query);
        return !("GET".equalsIgnoreCase(method) && "/api/auth/complete-profile".equals(route));
    }

    static boolean isInteractiveRead(String path, String method) {
        if (!"GET".equalsIgnoreCase(method) || path == null) return false;
        int query = path.indexOf('?');
        String route = query < 0 ? path : path.substring(0, query);
        return "/api/auth/complete-profile".equals(route)
            || "/api/assistant/connection".equals(route)
            || "/api/assistant/memory".equals(route)
            || "/api/assistant/availability".equals(route)
            || "/api/assistant/routines".equals(route)
            || "/api/assistant/sessions".equals(route)
            || "/api/fam/mine".equals(route);
    }

    static ThreadPoolExecutor createBounded(String name, int workers, int capacity) {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(workers, workers, 30L, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(capacity), runnable -> new Thread(runnable, name),
            new ThreadPoolExecutor.AbortPolicy());
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    static ThreadPoolExecutor createInteractiveReads() {
        return createBounded("KarmaInteractiveRead", 2, 16);
    }

    static ThreadPoolExecutor create() {
        return create("KarmaNetwork");
    }

    static ThreadPoolExecutor create(String name) {
        return createBounded(name, 1, 32);
    }
}
