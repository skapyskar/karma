package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class ExpandedWakeProfileTest {
    @Test public void everyPackagedNameAndSensitivityMatchesOnlyItsOwnFullPhrase() {
        String[] names = {"kivo", "zuno", "nova", "taviko", "mavelo", "taviro", "paviko", "zavelo", "kavuno", "raviko", "temaro", "naviko", "maviko", "tavuno", "kevano"};
        for (String name : names) for (String sensitivity : new String[]{"balanced", "high", "conservative"}) {
            WakeProfile profile = WakeProfile.create(name, sensitivity);
            assertNotNull(profile);
            assertEquals("nova-kws/keywords-" + name + "-" + sensitivity + ".txt", profile.keywordAsset());
            assertEquals("", WakeCommand.afterWakePhrase(profile.spokenPhrase(), profile));
            assertEquals("start focus", WakeCommand.afterWakePhrase(profile.spokenPhrase() + ", start focus", profile));
            assertNull(WakeCommand.afterWakePhrase(name, profile));
            for (String other : names) if (!other.equals(name)) assertNull(WakeCommand.afterWakePhrase("hey " + other, profile));
        }
        assertNull(WakeProfile.create(null, "balanced"));
        assertNull(WakeProfile.create("../bad", "high"));
        assertNull(WakeProfile.create("taviko", "unknown"));
    }
}
