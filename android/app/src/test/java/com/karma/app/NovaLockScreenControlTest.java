package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class NovaLockScreenControlTest {
    @Test public void oneUseAndExactToken() {
        var gate = new NovaLockScreenControl();
        String token = gate.issue("scope-a");
        assertEquals(token, gate.issue("scope-a"));
        assertFalse(gate.consume("wrong", "scope-a"));
        assertFalse(gate.consume(token, "scope-b"));
        assertTrue(gate.consume(token, "scope-a"));
        assertFalse(gate.consume(token, "scope-a"));
    }
    @Test public void replacementServiceAndScopeDoNotReuseOldToken() {
        var gate = new NovaLockScreenControl();
        String old = gate.issue("scope-a");
        String replacement = gate.issue("scope-b");
        assertNotEquals(old, replacement);
        assertFalse(gate.consume(old, "scope-b"));
        assertFalse(gate.consume(old, "scope-a"));
        var nextService = new NovaLockScreenControl();
        assertFalse(nextService.consume(replacement, "scope-b"));
        assertNotEquals(replacement, nextService.issue("scope-b"));
        assertFalse(nextService.consume(replacement, "scope-b"));
    }
    @Test public void disablingOrMissingScopeRevokesControl() {
        var gate = new NovaLockScreenControl();
        String token = gate.issue("scope-a");
        gate.clear();
        assertFalse(gate.consume(token, "scope-a"));
        token = gate.issue("scope-a");
        assertNull(gate.issue(""));
        assertFalse(gate.consume(token, "scope-a"));
        assertNull(gate.issue(null));
    }
    @Test public void privateSurfaceRequiresKnownUnlockedKeyguard() {
        assertTrue(NovaLockScreenControl.privateSurfaceAllowed(true, false, false));
        assertFalse(NovaLockScreenControl.privateSurfaceAllowed(false, false, false));
        assertFalse(NovaLockScreenControl.privateSurfaceAllowed(true, true, false));
        assertFalse(NovaLockScreenControl.privateSurfaceAllowed(true, false, true));
        assertFalse(NovaLockScreenControl.privateSurfaceAllowed(true, true, true));
    }
}
