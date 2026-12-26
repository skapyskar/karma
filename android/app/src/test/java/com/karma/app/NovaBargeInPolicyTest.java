package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class NovaBargeInPolicyTest {
    @Test public void ordinaryPlaybackIsEligible() {
        assertTrue(NovaBargeIn.playbackAllowed("Here are the tasks for today."));
        assertTrue(NovaBargeIn.playbackAllowed("An unsorry example"));
    }
    @Test public void explicitKeywordInPlaybackIsExcluded() {
        assertFalse(NovaBargeIn.playbackAllowed("Sorry, I could not connect."));
        assertFalse(NovaBargeIn.playbackAllowed("Say SORRY to stop."));
        assertFalse(NovaBargeIn.playbackAllowed("\"sorry\""));
        assertFalse(NovaBargeIn.playbackAllowed(null));
        assertFalse(NovaBargeIn.stopAllowed("Stop now"));
        assertTrue(NovaBargeIn.stopAllowed("An unstoppable example"));
    }
}
