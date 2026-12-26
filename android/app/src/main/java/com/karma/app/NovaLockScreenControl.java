package com.karma.app;

import java.util.UUID;

/** Only a local stop-listening control. This token cannot authorize reads or mutations. */
final class NovaLockScreenControl {
    private String scope = "";
    private String token = "";

    synchronized String issue(String currentScope) {
        if (currentScope == null || currentScope.isEmpty()) { clear(); return null; }
        if (!currentScope.equals(scope) || token.isEmpty()) {
            scope = currentScope;
            token = UUID.randomUUID().toString();
        }
        return token;
    }

    synchronized boolean consume(String presented, String currentScope) {
        if (token.isEmpty() || !token.equals(presented) || !scope.equals(currentScope)) return false;
        clear();
        return true;
    }

    synchronized void clear() { scope = ""; token = ""; }

    static boolean privateSurfaceAllowed(boolean keyguardAvailable, boolean deviceLocked, boolean keyguardLocked) {
        return keyguardAvailable && !deviceLocked && !keyguardLocked;
    }
}
