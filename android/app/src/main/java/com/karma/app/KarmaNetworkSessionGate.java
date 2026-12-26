package com.karma.app;

/** Short in-memory epoch checks; never hold this monitor during network or cookie IO. */
final class KarmaNetworkSessionGate {
    private long epoch;
    private int pending;

    synchronized long snapshot() { return pending == 0 ? epoch : -1; }
    synchronized boolean isCurrent(long value) { return pending == 0 && value == epoch; }
    synchronized void beginChange() { pending++; epoch++; }
    synchronized void endChange() { pending--; epoch++; }
}
