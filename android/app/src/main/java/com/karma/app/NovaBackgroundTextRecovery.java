package com.karma.app;

/** Only the latest explicit background text attempt, scoped to the signed-in wake session.
 * No transcript, answer, credentials, or replay instruction is retained. */
final class NovaBackgroundTextRecovery {
    private static final long MAX_AGE_MS = 24 * 60 * 60_000L;
    private static final String UUID = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
    static final class Attempt {
        private final String requestId;
        private final long at;
        private final boolean saved;
        Attempt(String requestId, long at, boolean saved) { this.requestId = requestId; this.at = at; this.saved = saved; }
        String requestId() { return requestId; }
        long at() { return at; }
        boolean saved() { return saved; }
    }
    private NovaBackgroundTextRecovery() {}

    static String encode(String scope, String requestId, long now, boolean saved) {
        if (scope == null || !scope.matches("[a-f0-9]{64}") || requestId == null || !requestId.matches(UUID) || now <= 0) return null;
        return scope + ":" + requestId + ":" + now + ":" + (saved ? "saved" : "pending");
    }
    static Attempt read(String value, String scope, long now) {
        if (value == null || value.length() > 150 || scope == null) return null;
        String[] fields = value.split(":", -1);
        if (fields.length != 4 || !scope.equals(fields[0]) || !("saved".equals(fields[3]) || "pending".equals(fields[3]))) return null;
        try {
            long at = Long.parseLong(fields[2]);
            boolean saved = "saved".equals(fields[3]);
            if (!value.equals(encode(scope, fields[1], at, saved)) || at > now || now - at > MAX_AGE_MS) return null;
            return new Attempt(fields[1], at, saved);
        } catch (NumberFormatException error) { return null; }
    }
    static String recoveredAnswer(String expectedId, Object requestId, Object mode, Object status, Object workflowId, Object answer, int fieldCount) {
        String disclosure = "\n\n(No Karma actions were performed.)";
        if (expectedId == null || !expectedId.matches(UUID) || !expectedId.equals(requestId) ||
            !"background-text-v1".equals(mode) || !"COMPLETED".equals(status) || fieldCount != 5 ||
            !(workflowId instanceof String id) || id.isBlank() || id.length() > 100 || !(answer instanceof String text) ||
            text.length() > 5000 || !text.endsWith(disclosure) || text.substring(0, text.length() - disclosure.length()).isBlank()) return null;
        return text;
    }
    static String deliveryMessage(int http, String workflowState, boolean validWorkflow, boolean noIssue) {
        if (http == 404) return "No saved server workflow was found for the latest background AI request. The answer was not confirmed. No automatic retry was made.";
        if (http == 401 || http == 403) return "Could not authorize the status check. Open Karma to check your session.";
        if (http != 200 || !validWorkflow || workflowState == null) return "Could not confirm the previous online AI request. No automatic retry was made.";
        return switch (workflowState) {
            case "COMPLETED" -> noIssue ? "The server completed the previous AI request. Check your saved conversations; if the answer was never delivered, say recover AI answer if you asked with recovery enabled. No automatic retry was made."
                : "The previous server request has a recorded issue. No answer delivery was confirmed.";
            case "FAILED", "CANCELLED", "CONFLICT" -> "The previous online AI request ended without a confirmed answer. No automatic retry was made.";
            case "RECEIVED", "VALIDATING", "EXECUTING", "CANCEL_REQUESTED" -> "The previous online AI request is recorded but its final outcome is not confirmed. Check AI status again later; it will not retry the question.";
            default -> "The previous online AI outcome could not be confirmed. No automatic retry was made.";
        };
    }
}
