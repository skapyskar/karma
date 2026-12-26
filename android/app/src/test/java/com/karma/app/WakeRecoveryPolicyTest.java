package com.karma.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public final class WakeRecoveryPolicyTest {
    @Test public void retriesThreeTimesWithIncreasingDelays() {
        assertTrue(WakeRecoveryPolicy.shouldRetry(0));
        assertTrue(WakeRecoveryPolicy.shouldRetry(2));
        assertFalse(WakeRecoveryPolicy.shouldRetry(3));
        assertEquals(1000L, WakeRecoveryPolicy.delayMillis(1));
        assertEquals(2000L, WakeRecoveryPolicy.delayMillis(2));
        assertEquals(4000L, WakeRecoveryPolicy.delayMillis(3));
    }

    @Test public void automaticServiceRestartIsBoundedUntilListeningIsStable() {
        assertTrue(WakeRecoveryPolicy.shouldRearmAfterServiceStop(0));
        assertTrue(WakeRecoveryPolicy.shouldRearmAfterServiceStop(2));
        assertFalse(WakeRecoveryPolicy.shouldRearmAfterServiceStop(3));
    }

    @Test public void destroyedActiveServiceNeverLeavesAStaleBusyState() {
        assertTrue(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("starting"));
        assertTrue(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("preparing"));
        assertTrue(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("listening"));
        assertTrue(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("reconnecting"));
        assertFalse(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("handoff"));
        assertFalse(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("off"));
        assertFalse(WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop("unavailable"));
    }

    @Test public void restartIsSingleFlightAndRespectsOwnership() {
        assertTrue(WakeRecoveryPolicy.shouldStart("off", true, true, false, false));
        assertTrue(WakeRecoveryPolicy.shouldStart("handoff", true, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("starting", true, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("preparing", true, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("listening", true, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("reconnecting", true, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("handoff", true, true, false, true));
        assertFalse(WakeRecoveryPolicy.shouldStart("unavailable", false, true, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("unavailable", true, false, false, false));
        assertFalse(WakeRecoveryPolicy.shouldStart("off", true, true, true, false));
        assertTrue(WakeRecoveryPolicy.shouldStart("unavailable", true, true, false, false));
    }

    @Test public void commandMicrophoneWaitsForWakeServiceAcrossQueuedStartAndActiveStates() {
        assertTrue(WakeRecoveryPolicy.requiresMicrophoneHandoff("starting"));
        assertTrue(WakeRecoveryPolicy.requiresMicrophoneHandoff("preparing"));
        assertTrue(WakeRecoveryPolicy.requiresMicrophoneHandoff("listening"));
        assertTrue(WakeRecoveryPolicy.requiresMicrophoneHandoff("reconnecting"));
        assertTrue(WakeRecoveryPolicy.requiresMicrophoneHandoff("handoff"));
        assertFalse(WakeRecoveryPolicy.requiresMicrophoneHandoff("off"));
        assertFalse(WakeRecoveryPolicy.requiresMicrophoneHandoff("unavailable"));
    }

    @Test public void retainedServiceRearmerRequiresConfirmedReleaseAndCurrentSession() {
        assertTrue(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", true, true, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", true, true, false, false, false));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", true, true, false, true, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", true, true, true, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", false, true, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("handoff", true, false, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("preparing", true, true, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("listening", true, true, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("unavailable", true, true, false, false, true));
        assertFalse(WakeRecoveryPolicy.shouldResumeRetainedService("off", true, true, false, false, true));
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsInvalidRetryNumber() {
        WakeRecoveryPolicy.delayMillis(0);
    }
}
