package com.karma.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import org.junit.Test;

public final class WakeCommandTest {
    private final WakeProfile profile = WakeProfile.defaults();
    @Test public void acceptsCompletePhraseForInteractivePrompt() {
        assertEquals("", WakeCommand.afterWakePhrase("Hey Kivo", profile));
        assertEquals("", WakeCommand.afterWakePhrase("  hey kivo.  ", profile));
    }
    @Test public void keepsCommandSpokenInSameBreath() {
        assertEquals("add a task to study at 5", WakeCommand.afterWakePhrase("Hey Kivo, add a task to study at 5", profile));
        assertEquals("pause the focus timer", WakeCommand.afterWakePhrase("hey kivo: pause the focus timer", profile));
    }
    @Test public void rejectsNonPrefixMentionsAndOversizedTranscripts() {
        assertNull(WakeCommand.afterWakePhrase("please ask hey kivo to add a task", profile));
        assertNull(WakeCommand.afterWakePhrase("hey kivology", profile));
        assertNull(WakeCommand.afterWakePhrase("add a task", profile));
        assertNull(WakeCommand.afterWakePhrase("a".repeat(2001), profile));
        assertNull(WakeCommand.afterWakePhrase(null, profile));
    }
}
