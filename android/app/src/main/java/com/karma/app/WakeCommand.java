package com.karma.app;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Accept only the selected complete wake phrase, never legacy aliases. */
final class WakeCommand {
    private WakeCommand() {}

    static String afterWakePhrase(String transcript, WakeProfile profile) {
        if (transcript == null || transcript.length() > 2000 || profile == null) return null;
        Pattern prefix = Pattern.compile("^hey\\s+" + Pattern.quote(profile.phrase) + "\\b[\\p{Punct}\\s]*(.*)$",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        Matcher match = prefix.matcher(transcript.trim().toLowerCase(Locale.ROOT));
        return match.matches() ? match.group(1).trim() : null;
    }
}
