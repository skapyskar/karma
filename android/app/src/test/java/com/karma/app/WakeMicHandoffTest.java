package com.karma.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public final class WakeMicHandoffTest {
    @Test public void releaseAcknowledgementIsOneShotAndRunsOnlyAfterTake() {
        WakeMicHandoff handoff = new WakeMicHandoff();
        int[] calls = {0};
        handoff.awaitRelease(() -> calls[0]++);
        assertEquals(0, calls[0]);
        Runnable released = handoff.takeReleasedCallback();
        assertEquals(0, calls[0]);
        released.run();
        assertEquals(1, calls[0]);
        assertNull(handoff.takeReleasedCallback());
    }

    @Test public void aNewHandoffCanStartAfterThePreviousRelease() {
        WakeMicHandoff handoff = new WakeMicHandoff();
        handoff.awaitRelease(() -> {});
        assertTrue(handoff.takeReleasedCallback() != null);
        handoff.awaitRelease(() -> {});
        assertTrue(handoff.takeReleasedCallback() != null);
    }

    @Test public void handoffAfterTeardownReturnsImmediately() {
        WakeMicHandoff handoff = new WakeMicHandoff();
        handoff.markWakeStarting();
        assertNull(handoff.confirmRelease());
        int[] calls = {0};
        Runnable callback = () -> calls[0]++;
        Runnable ready = handoff.awaitReleaseOrReturn(callback);
        org.junit.Assert.assertSame(callback, ready);
        ready.run();
        assertEquals(1, calls[0]);
        org.junit.Assert.assertFalse(handoff.isWaitingForRelease());
    }

    @Test public void handoffBeforeTeardownWaitsAndNewStartClearsConfirmation() {
        WakeMicHandoff handoff = new WakeMicHandoff();
        handoff.markWakeStarting();
        int[] calls = {0};
        assertNull(handoff.awaitReleaseOrReturn(() -> calls[0]++));
        assertEquals(0, calls[0]);
        org.junit.Assert.assertFalse(handoff.isReleaseConfirmed());
        Runnable ready = handoff.confirmRelease();
        assertTrue(handoff.isReleaseConfirmed());
        ready.run();
        assertEquals(1, calls[0]);
        assertNull(handoff.confirmRelease());
        handoff.markWakeStarting();
        org.junit.Assert.assertFalse(handoff.isReleaseConfirmed());
        assertNull(handoff.awaitReleaseOrReturn(() -> calls[0]++));
        handoff.confirmRelease().run();
        assertEquals(2, calls[0]);
    }
    @org.junit.Test public void calibrationCannotAcquireDuringUnconfirmedRelease() {
        WakeMicHandoff handoff = new WakeMicHandoff();
        org.junit.Assert.assertTrue(handoff.isMicrophoneFree());
        handoff.markWakeStarting();
        org.junit.Assert.assertFalse(handoff.isMicrophoneFree());
        handoff.awaitRelease(() -> {});
        org.junit.Assert.assertFalse(handoff.isMicrophoneFree());
        handoff.confirmRelease();
        org.junit.Assert.assertTrue(handoff.isMicrophoneFree());
    }
}
