package com.karma.app;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** Privacy-preserving binding for local wake events. It is not an authorization credential. */
final class WakeSessionScope {
    private WakeSessionScope() {}

    static String create(String accountId, String sessionNonce) {
        if (accountId == null || accountId.trim().isEmpty() || accountId.trim().length() > 128 ||
            sessionNonce == null || !sessionNonce.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) {
            return null;
        }
        try {
            String value = accountId.trim() + "\u0000" + sessionNonce;
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte part : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", part & 0xff));
            return hex.toString();
        } catch (Exception ignored) {
            return null;
        }
    }

    static boolean matches(String eventScope, String requestedScope) {
        return eventScope != null && !eventScope.isEmpty() && eventScope.equals(requestedScope);
    }
}
