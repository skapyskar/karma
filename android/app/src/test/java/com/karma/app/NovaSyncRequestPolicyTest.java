package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class NovaSyncRequestPolicyTest {
    @Test public void allowsOnlyBoundedSyncRoutes() {
        assertTrue(NovaSyncRequestPolicy.allows("/api/sync/pull?after=0&sharedAfter=2&sharedBootstrap=0&limit=25", "GET", ""));
        assertTrue(NovaSyncRequestPolicy.allows("/api/sync/push", "POST", "{\"mutations\":[]}"));
        assertFalse(NovaSyncRequestPolicy.allows("/api/sync/pull?after=0&sharedAfter=2&sharedBootstrap=0&limit=25&initialize=1", "GET", ""));
        assertFalse(NovaSyncRequestPolicy.allows("/api/sync/pull?after=-1&sharedAfter=2&sharedBootstrap=0&limit=25", "GET", ""));
        assertFalse(NovaSyncRequestPolicy.allows("/api/sync/push?x=1", "POST", "{}"));
        assertFalse(NovaSyncRequestPolicy.allows("/api/assistant/chat", "POST", "{}"));
        assertFalse(NovaSyncRequestPolicy.allows("/api/sync/push", "GET", ""));
        assertFalse(NovaSyncRequestPolicy.allows("/api/sync/push", "POST", "x".repeat(NovaSyncRequestPolicy.MAX_BODY + 1)));
    }
}
