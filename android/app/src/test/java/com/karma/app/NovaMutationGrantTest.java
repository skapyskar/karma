package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaMutationGrantTest {
    private NovaMutationGrant grant() { return new NovaMutationGrant("account", "scope", "turn", 5L, 100L); }
    @Test public void singleUse() {
        NovaMutationGrant g = grant();
        assertTrue(g.consume("scope", "turn", 5, 101, true));
        assertFalse(g.consume("scope", "turn", 5, 102, true));
    }
    @Test public void wrongScopeBurnsProof() {
        NovaMutationGrant g = grant();
        assertFalse(g.consume("other", "turn", 5, 101, true));
        assertFalse(g.consume("scope", "turn", 5, 102, true));
    }
    @Test public void wrongTurnCannotConsume() { assertFalse(grant().consume("scope", "other", 5, 101, true)); }
    @Test public void newSessionCannotConsume() { assertFalse(grant().consume("scope", "turn", 6, 101, true)); }
    @Test public void expiredCannotConsume() { assertFalse(grant().consume("scope", "turn", 5, 10100, true)); }
    @Test public void lastValidMillisecond() { assertTrue(grant().consume("scope", "turn", 5, 10099, true)); }
    @Test public void backwardsClockCannotConsume() { assertFalse(grant().consume("scope", "turn", 5, 99, true)); }
    @Test public void lockedOrInvalidCannotConsume() { assertFalse(grant().consume("scope", "turn", 5, 101, false)); }
}
