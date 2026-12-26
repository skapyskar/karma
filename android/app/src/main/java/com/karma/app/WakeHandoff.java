package com.karma.app;

import java.util.UUID;

/** Short-lived wake payload restorable from the internal assistant launch intent until WebView acknowledgement. */
final class WakeHandoff {
    static final long TTL_MILLIS = 120_000L;
    private static final int MAX_COMMAND_LENGTH = 2000;
    private static String token;
    private static String correlationId;
    private static String command;
    private static String ownerScope;
    private static Float confidence;
    private static long expiresAt;

    static final class Payload {
        final String command;
        final String correlationId;
        final Float confidence;
        final String ownerScope;
        final long expiresAt;

        Payload(String token, String command, String correlationId, Float confidence, String ownerScope, long expiresAt) {
            this.token = token;
            this.command = command;
            this.correlationId = correlationId;
            this.confidence = confidence;
            this.ownerScope = ownerScope;
            this.expiresAt = expiresAt;
        }
        final String token;
    }

    private WakeHandoff() {}

    static synchronized Payload publish(String value, Float score, String scope, long now) {
        clear();
        if (scope == null || scope.isEmpty() || value != null && value.length() > MAX_COMMAND_LENGTH ||
            score != null && (!Float.isFinite(score) || score < 0f || score > 1f)) return null;
        token = UUID.randomUUID().toString();
        correlationId = UUID.randomUUID().toString();
        command = value == null ? "" : value;
        confidence = score;
        ownerScope = scope;
        expiresAt = now + TTL_MILLIS;
        return snapshot();
    }

    /** Restore only the launch-intent copy after process recreation; never overwrite a newer event. */
    static synchronized Payload restore(String candidateToken, String candidateId, String value, Float score,
            String scope, long expires, String currentScope, long now, String acknowledgedId, String acknowledgedScope,
            long acknowledgedExpiresAt) {
        if (token != null) return token.equals(candidateToken) ? peek(candidateToken, currentScope, now) : null;
        if (candidateToken == null || !candidateToken.matches("[a-f0-9-]{36}") ||
            candidateId == null || !candidateId.matches("[a-f0-9-]{36}") ||
            scope == null || value == null || value.length() > MAX_COMMAND_LENGTH ||
            expires <= now || expires > now + TTL_MILLIS ||
            candidateId.equals(acknowledgedId) && WakeSessionScope.matches(scope, acknowledgedScope) && now < acknowledgedExpiresAt ||
            !WakeSessionScope.matches(scope, currentScope) ||
            score != null && (!Float.isFinite(score) || score < 0f || score > 1f)) return null;
        token = candidateToken;
        correlationId = candidateId;
        command = value;
        confidence = score;
        ownerScope = scope;
        expiresAt = expires;
        return snapshot();
    }

    /** Repeated status polls can safely retrieve the event until UI state accepts it. */
    static synchronized Payload peek(String candidateToken, String currentScope, long now) {
        if (token == null) return null;
        if (now >= expiresAt) {
            clear();
            return null;
        }
        if (candidateToken == null || !token.equals(candidateToken)) return null;
        if (!WakeSessionScope.matches(ownerScope, currentScope)) {
            clear();
            return null;
        }
        return snapshot();
    }

    /** Only the matching authenticated session can acknowledge the exact event. */
    static synchronized boolean acknowledge(String candidateId, String currentScope, long now) {
        if (token == null) return false;
        if (now >= expiresAt) {
            clear();
            return false;
        }
        if (candidateId == null || !candidateId.equals(correlationId) ||
            !WakeSessionScope.matches(ownerScope, currentScope)) return false;
        clear();
        return true;
    }

    static synchronized boolean isPending(long now) {
        if (token != null && now >= expiresAt) clear();
        return token != null;
    }

    private static Payload snapshot() {
        return new Payload(token, command, correlationId, confidence, ownerScope, expiresAt);
    }

    static synchronized void clear() {
        token = null;
        correlationId = null;
        command = null;
        ownerScope = null;
        confidence = null;
        expiresAt = 0L;
    }
}
