package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaOfflineTaskPermitTest {
    private NovaOfflineTaskPermit permit() {
        NovaOfflineTaskPermit p = new NovaOfflineTaskPermit();
        assertTrue(p.arm(p.clear(), "account", "scope", 4, "Study OS", 1000));
        return p;
    }
    @Test public void literalTitleOnly() {
        assertEquals("Study OS", NovaOfflineTaskPermit.title("prepare offline task Study OS", "prepare offline task "));
        for (String title : new String[]{"", "Study OS then pause music", "Milk and Bread", "Study for tomorrow", "Read; delete", "Habit Reading", "A  B"})
            assertNull(title, NovaOfflineTaskPermit.title("create offline task " + title, "create offline task "));
    }
    @Test public void oneUseAndOriginalDeadline() {
        NovaOfflineTaskPermit p = permit();
        NovaMutationGrant g = p.take("scope", "turn", 4, "Study OS", 60999, true);
        assertNotNull(g); assertEquals("Study OS", g.offlineTitle); assertEquals(61000L, g.offlineDeadline);
        assertFalse(g.consume("scope", "turn", 4, 61000, true));
        assertNull(p.take("scope", "turn2", 4, "Study OS", 60000, true));
    }
    @Test public void exactScopeTitleEpochAndEligibility() {
        assertNull(permit().take("other", "turn", 4, "Study OS", 1001, true));
        assertNull(permit().take("scope", "turn", 5, "Study OS", 1001, true));
        assertNull(permit().take("scope", "turn", 4, "Study DSA", 1001, true));
        assertNull(permit().take("scope", "turn", 4, "Study OS", 1001, false));
        assertNull(permit().take("scope", "turn", 4, "Study OS", 999, true));
        assertNull(permit().take("scope", "turn", 4, "Study OS", 61000, true));
    }
    @Test public void mismatchBurnsAndRevocationBlocksLatePreparation() {
        NovaOfflineTaskPermit p = permit();
        assertNull(p.take("scope", "turn", 4, "wrong", 1001, true));
        assertNull(p.take("scope", "turn", 4, "Study OS", 1002, true));
        long ticket = p.clear(); p.clear();
        assertFalse(p.arm(ticket, "account", "scope", 4, "Study OS", 1002));
        assertNull(p.take("scope", "turn", 4, "Study OS", 1003, true));
    }
    @Test public void grantIsTurnBoundAndOneUse() {
        NovaMutationGrant g = permit().take("scope", "turn", 4, "Study OS", 1001, true);
        assertNotNull(g); assertFalse(g.consume("scope", "other", 4, 1002, true));
        assertFalse(g.consume("scope", "turn", 4, 1003, true));
        NovaMutationGrant valid = permit().take("scope", "turn", 4, "Study OS", 1001, true);
        assertTrue(valid.consume("scope", "turn", 4, 1002, true));
        assertFalse(valid.consume("scope", "turn", 4, 1003, true));
    }
}
