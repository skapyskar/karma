package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaWakeCommandTest {
    @Test public void onlySelectedPhraseCanWake() {
        WakeProfile kivo = WakeProfile.defaults();
        assertEquals("", WakeCommand.afterWakePhrase("Hey Kivo", kivo));
        assertNull(WakeCommand.afterWakePhrase("hey nova", kivo));
        assertNull(WakeCommand.afterWakePhrase("hey zuno", kivo));
        assertNull(WakeCommand.afterWakePhrase("skar", kivo));
        assertNull(WakeCommand.afterWakePhrase("scar", kivo));
        assertNull(WakeCommand.afterWakePhrase("kivo", kivo));
    }
    @Test public void alternativeSelectionReplacesNotAddsPhrase() {
        WakeProfile nova = WakeProfile.create("nova", "balanced");
        assertEquals("show my tasks", WakeCommand.afterWakePhrase("hey nova show my tasks", nova));
        assertNull(WakeCommand.afterWakePhrase("hey kivo", nova));
        WakeProfile zuno = WakeProfile.create("zuno", "high");
        assertEquals("", WakeCommand.afterWakePhrase("hey zuno", zuno));
        assertEquals("nova-kws/keywords-zuno-high.txt", zuno.keywordAsset());
    }
    @Test public void validatesProfiles() {
        assertNull(WakeProfile.create("../nova", "balanced"));
        assertNull(WakeProfile.create("nova", "unknown"));
        assertNull(WakeProfile.create(null, null));
        assertEquals("nova-kws/keywords-kivo-balanced.txt", WakeProfile.defaults().keywordAsset());
    }
}
