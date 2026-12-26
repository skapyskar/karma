package com.karma.app;

import java.util.Locale;

/** A tool-free local action proposal. Never authorizes a write. */
final class NovaCompletionProposal {
    static final long CONFIRM_MS = 45_000L;
    final String command;
    final String description;
    private NovaCompletionProposal(String command, String description) { this.command = command; this.description = description; }
    static NovaCompletionProposal fromFields(String kind, String title, String day) {
        if (!("task".equals(kind) || "habit".equals(kind)) || title == null ||
            !title.matches("[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}") || title.matches(".*[. '’_-]$") || title.contains("  ") ||
            title.matches("(?i).*\\s(?:today|tomorrow|yesterday|on \\d{4}-\\d{2}-\\d{2})$")) return null;
        if (day != null && (!"task".equals(kind) || !day.matches("today|tomorrow|yesterday|\\d{4}-\\d{2}-\\d{2}"))) return null;
        String suffix = day == null ? "" : " " + (day.matches("\\d{4}-\\d{2}-\\d{2}") ? "on " : "") + day;
        return new NovaCompletionProposal("complete " + kind + " " + title + suffix,
            "I understood: complete " + kind + " " + title + suffix + ". Nothing has changed. Say confirm action to proceed in this conversation, or ask something else to discard this proposal.");
    }
    // Native admits only the bounded wire envelope. The bundled worker validates
    // the full shared grammar, stored proof, exact target and authorization.
    static boolean validLocalProposalCommand(String command) {
        return command != null && command.matches("(?i)^(?:complete (?:task|habit) |rename |set |move |undo completion of |batch edit |workflow edit )[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,300}$");
    }
    static boolean singleTaskWorkflow(String command) {
        return command != null && !command.matches(".* and (?:then )?(?:rename|set|move) .*") && (command.endsWith(" and then report the confirmed change") || command.endsWith(" and then pause music") || command.endsWith(" and then list reminders") || command.endsWith(" and then list routines") || command.matches(".* and then save reminder .+ at [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{4} UTC$") ||
            command.matches(".* and then (?:start focus for [1-9][0-9]{0,2} minutes|automatically start focus for [1-9][0-9]{0,2} minutes(?: in background)?)$"));
    }
    // Opaque local proposal. The bundled worker re-resolves the exact ID/version/occurrence before a write.
    static String confirmedCommand(String payload) {
        if (payload == null || payload.length() > 2000) return null;
        try {
            org.json.JSONObject object = new org.json.JSONObject(payload);
            String command = object.getString("command");
            org.json.JSONObject target = object.getJSONObject("target");
            boolean workflow = command.startsWith("workflow edit ");
            if (object.length() != (workflow ? 4 : 3) || !object.getString("proposalId").matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}") || !validLocalProposalCommand(command) ||
                target.getString("taskId").isBlank() || target.getLong("version") < 0) return null;
            if (workflow) {
                org.json.JSONArray targets = object.getJSONArray("targets");
                boolean readAfter = singleTaskWorkflow(command);
                if (targets.length() != (readAfter ? 1 : 2)) return null;
                org.json.JSONObject first = targets.getJSONObject(0);
                if (!first.getString("taskId").equals(target.getString("taskId")) || first.getLong("version") != target.getLong("version")) return null;
                if (!readAfter) {
                    org.json.JSONObject second = targets.getJSONObject(1);
                    if (second.getString("taskId").isBlank() || second.getString("taskId").equals(first.getString("taskId")) || second.getLong("version") < 0) return null;
                }
            }
            return command;
        } catch (Exception error) { return null; }
    }
    static String confirmedProof(String payload) {
        try { return confirmedCommand(payload) == null ? null : payload; }
        catch (Exception error) { return null; }
    }
    static boolean confirmation(String text) {
        return text != null && text.trim().toLowerCase(Locale.ROOT).replaceFirst("[.!?]+$", "").trim().replaceAll("\\s+", " ").equals("confirm action");
    }
    static boolean usable(String command, long expires, long now, String transcript) {
        return command != null && now >= 0 && now < expires && confirmation(transcript);
    }
}
