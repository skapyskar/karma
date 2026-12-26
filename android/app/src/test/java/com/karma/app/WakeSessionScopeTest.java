package com.karma.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import org.junit.Test;

public final class WakeSessionScopeTest {
    private static final String FIRST = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    private static final String SECOND = "a47ac10b-58cc-4372-a567-0e02b2c3d479";

    @Test public void scopeIsStableForSessionAndChangesForAccountOrSession() {
        String scope = WakeSessionScope.create("account-a", FIRST);
        assertEquals(64, scope.length());
        assertEquals(scope, WakeSessionScope.create("account-a", FIRST));
        assertNotEquals(scope, WakeSessionScope.create("account-a", SECOND));
        assertNotEquals(scope, WakeSessionScope.create("account-b", FIRST));
        org.junit.Assert.assertTrue(WakeSessionScope.matches(scope, scope));
        org.junit.Assert.assertFalse(WakeSessionScope.matches(scope, WakeSessionScope.create("account-a", SECOND)));
    }

    @Test public void missingOrMalformedSessionIdentityFailsClosed() {
        assertNull(WakeSessionScope.create("account-a", ""));
        assertNull(WakeSessionScope.create("", FIRST));
        assertNull(WakeSessionScope.create("account-a", "not-a-uuid"));
        assertNull(WakeSessionScope.create("x".repeat(129), FIRST));
    }
}
