package com.karma.app;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Explicit Ask AI or bounded information-seeking fallback after local parsing. */
final class NovaBackgroundTextPolicy {
    private static final Pattern ASK = Pattern.compile("^ask\\s+(?:online\\s+)?(?:ai|a\\s+i)(?:\\s*[:,-]\\s*|\\s+)(.+)$", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern FOLLOW = Pattern.compile("^follow[\\s-]+up(?:\\s*[:,-]\\s*|\\s+)(.*)$", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern REVIEW = Pattern.compile("^review action(?:\\s*[:,-]\\s*|\\s+)(.+)$", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private NovaBackgroundTextPolicy() {}
    static boolean statusCommand(String transcript) {
        return transcript != null && transcript.trim().matches("(?i)^check\\s+(?:ai|a\\s+i)\\s+status[.!?]?$");
    }
    static boolean recoverCommand(String transcript) {
        return transcript != null && transcript.trim().matches("(?i)^recover\\s+(?:ai|a\\s+i)\\s+answer[.!?]?$");
    }
    static String recoverableQuestion(String transcript) {
        if (transcript == null || transcript.length() > 4000) return null;
        Matcher match = Pattern.compile("(?is)^ask\\s+(?:ai|a\\s+i)\\s+with\\s+recovery(?:\\s*[:,-]\\s*|\\s+)(.+)$").matcher(transcript.trim());
        return match.matches() && !match.group(1).trim().isEmpty() ? match.group(1).trim() : null;
    }
    static String followup(String question) {
        if (question == null) return null;
        Matcher match = FOLLOW.matcher(question);
        if (match.matches()) return match.group(1).trim();
        return question.matches("(?i)^follow[\\s-]+up$") ? "" : null;
    }
    static String naturalQuestion(String transcript) {
        if (transcript == null || transcript.length() > 4000) return null;
        String text = transcript.trim();
        if (!text.matches("(?is)^(?:what (?:is|are|was|were)|who (?:is|was|are)|why (?:is|are|does|do|did)|how (?:does|do|is|are)|explain|define|tell me about)\\s+.+$")) return null;
        // The automatic fallback cannot route task operations or personal app data.
        if (java.util.regex.Pattern.compile("(?i)\\b(?:my|our|karma|task|tasks|habit|habits|backlog|calendar|focus|reminder|reminders|delete|create|complete|finish|mark|rename|reschedule|send|change|update|cancel|approve|skip|restore)\\b").matcher(text).find()) return null;
        return text;
    }
    static boolean completionRequest(String transcript) {
        if (transcript == null || transcript.length() > 4000) return false;
        String text = transcript.trim();
        return text.matches("(?is).*\\b(?:task|habit)\\b.*") &&
            text.matches("(?is)^(?:(?:can|could|would|will) you\\s+)?(?:please\\s+)?(?:complete|finish|mark|tick|check|log|i(?: have|'ve|’ve| just)? (?:finished|completed|done)|i(?: am|'m|’m) done with)\\b.+$") &&
            !text.matches("(?is).*\\b(?:not|never|don't|dont|unless|except|if|then|also|and|without|duration|minutes?|hours?)\\b.*") && !text.contains(";") && !text.contains("\n");
    }
    static String reviewQuestion(String transcript) {
        if (transcript == null || transcript.length() > 4000) return null;
        Matcher match = REVIEW.matcher(transcript.trim());
        return match.matches() ? match.group(1).trim() : null;
    }
    static String question(String transcript) {
        if (transcript == null || transcript.length() > 4000) return null;
        Matcher match = ASK.matcher(transcript.trim());
        if (!match.matches()) return null;
        String question = match.group(1).trim();
        return question.isEmpty() ? null : question;
    }
}
