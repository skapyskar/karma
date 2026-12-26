package com.karma.app;

/** Explicit route/method policy: unrecognized writes remain in the ordered lane. */
final class KarmaNetworkPolicy {
    enum Lane { ORDERED, SYNC, READ, ASSISTANT, HISTORY, CONTROL, CANCEL }
    private KarmaNetworkPolicy() {}

    static Lane lane(String path, String method) {
        String route = path.split("\\?", 2)[0];
        boolean get = "GET".equalsIgnoreCase(method);
        boolean post = "POST".equalsIgnoreCase(method);
        if (post && ("/api/assistant/chat".equals(route) || "/api/assistant/background-text".equals(route) || "/api/assistant/sarvam-language".equals(route))) return Lane.ASSISTANT;
        if ("/api/assistant/sessions".equals(route) && (get || "PUT".equalsIgnoreCase(method) || "PATCH".equalsIgnoreCase(method))) return Lane.HISTORY;
        if (post && "/api/assistant/workflow/cancel".equals(route)) return Lane.CANCEL;
        if (get && ("/api/assistant/workflow".equals(route) || "/api/assistant/receipt".equals(route) || "/api/sync/realtime-token".equals(route))) return Lane.CONTROL;
        if (get && "/api/sync/pull".equals(route)) return Lane.SYNC;
        if (get && (KarmaNetworkExecutor.isInteractiveRead(route, method) || "/api/assistant/rules".equals(route) ||
                route.matches("/api/fam/[A-Za-z0-9_-]+"))) return Lane.READ;
        return Lane.ORDERED;
    }

    static long callTimeoutMillis(Lane lane) {
        switch (lane) {
            case ASSISTANT: return 90_000; // bounded above the 60s server function budget
            case CANCEL:
            case CONTROL: return 12_000;
            case READ: return 15_000;
            case HISTORY: return 20_000;
            case SYNC: return 25_000;
            default: return 30_000;
        }
    }

    static long queueTimeoutMillis(Lane lane) {
        return lane == Lane.CONTROL || lane == Lane.CANCEL ? 3_000 : lane == Lane.ASSISTANT ? 5_000 : 15_000;
    }

    // Aborting transport cannot undo a server effect. Mutations keep their worker
    // until the response/deadline; the separate workflow cancel route owns cancellation.
    static boolean cancelInFlight(String method, Lane lane) {
        return "GET".equalsIgnoreCase(method) && lane != Lane.ORDERED || lane == Lane.ASSISTANT;
    }
}
