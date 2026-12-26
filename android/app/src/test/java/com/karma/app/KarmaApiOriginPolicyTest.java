package com.karma.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import java.net.URI;
import org.junit.Test;

public final class KarmaApiOriginPolicyTest {
    @Test public void allowsHttpsOriginsForDebugAndRelease() {
        assertTrue(KarmaApiOriginPolicy.isAllowed(URI.create("https://api.example.test"), false));
        assertTrue(KarmaApiOriginPolicy.isAllowed(URI.create("https://api.example.test"), true));
    }

    @Test public void allowsOnlyLoopbackHttpForDebugBuilds() {
        assertTrue(KarmaApiOriginPolicy.isAllowed(URI.create("http://127.0.0.1:3000"), true));
        assertTrue(KarmaApiOriginPolicy.isAllowed(URI.create("http://LOCALHOST:3000"), true));
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("http://127.0.0.1:3000"), false));
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("http://192.168.1.10:3000"), true));
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("http://example.test"), true));
    }

    @Test public void rejectsAmbiguousOrCredentialBearingOrigins() {
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("https://user:pass@example.test"), true));
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("https://example.test?redirect=elsewhere"), true));
        assertFalse(KarmaApiOriginPolicy.isAllowed(URI.create("file:///tmp/api"), true));
    }
    @Test public void canonicalPathsRetainEncodedQueryValues() {
        assertEquals(URI.create("https://api.example.test/api/assistant/receipt?requestId=a%2Fb"),
            KarmaApiOriginPolicy.resolveTarget("https://api.example.test", "/api/assistant/receipt?requestId=a%2Fb", false));
        assertEquals(URI.create("http://localhost:3000/api/fam/abc-123"),
            KarmaApiOriginPolicy.resolveTarget("http://localhost:3000", "/api/fam/abc-123", true));
    }

    @Test public void routeAliasesCannotBypassSessionOrLaneClassification() {
        for (String path : new String[]{"/api/foo/../auth/mobile-logout", "/api/auth/./mobile-logout",
                "/api/%61uth/mobile-logout", "/api/foo/%2e%2e/auth/mobile-logout", "/api/auth%2Fmobile-logout",
                "/api//auth/mobile-logout", "/api/auth/mobile-logout#fragment", "/api/", "//elsewhere.test/api/auth/mobile-logout",
                "https://elsewhere.test/api/auth/mobile-logout", "/api/\\auth/mobile-logout"}) {
            assertNull(path, KarmaApiOriginPolicy.resolveTarget("https://api.example.test", path, false));
        }
        assertNull(KarmaApiOriginPolicy.resolveTarget("http://example.test", "/api/sync/pull", false));
        assertNull(KarmaApiOriginPolicy.resolveTarget("https://user:pass@example.test", "/api/sync/pull", false));
    }
}
