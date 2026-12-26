package com.karma.app;

/** Bounded continuation of an explicitly invoked voice session. No new background wake or command replay. */
final class NovaConversationPolicy {
    static final int MAX_TURNS = 8;
    static final long MAX_SESSION_MS = 300_000L;
    private NovaConversationPolicy() {}
    static boolean mayContinue(String outcome, boolean enabled, int completed, long elapsed) {
        return enabled && completed > 0 && completed < MAX_TURNS && elapsed >= 0 && elapsed < MAX_SESSION_MS &&
            ("completed".equals(outcome) || "recited".equals(outcome) || "online_status".equals(outcome) || "clarification".equals(outcome));
    }
    /** Only recognized rejection feedback; no replay, storage ambiguity or control turns. */
    static boolean shouldSaveRejection(String status) {
        return switch (status) {
            case "unsupported", "command_failed", "authorization_network", "authorization_session", "authorization_policy",
                 "authorization_denied", "online_unavailable", "online_denied", "online_failed", "online_uncertain",
                 "online_context_empty", "online_receipt_failed" -> true;
            default -> false;
        };
    }
    static boolean stopCommand(String text) {
        if (text == null) return false;
        String normalized = text.trim().toLowerCase(java.util.Locale.ROOT).replaceFirst("[.!?]+$", "").trim().replaceAll("\\s+", " ");
        return "stop".equals(normalized) || "stop listening".equals(normalized) || "end conversation".equals(normalized);
    }
    static boolean quietEnd(String error) {
        return "no-speech".equals(error) || "no-match".equals(error) || "No speech recognized".equals(error);
    }
}
