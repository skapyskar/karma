package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaVoicePromptTest {
    @Test public void everyPromptIsBoundedAndDoesNotSayTheControlKeywords() {
        for (String kind : new String[]{"listen", "followup", "sorry", "stop", "answer"}) {
            for (int i = 0; i < 20; i++) {
                String text = NovaVoicePrompt.choose(kind);
                assertTrue(text.length() > 0 && text.length() <= 100);
                assertFalse(java.util.regex.Pattern.compile("(?i)\\b(?:sorry|stop|nova)\\b").matcher(text).find());
            }
        }
    }
}
