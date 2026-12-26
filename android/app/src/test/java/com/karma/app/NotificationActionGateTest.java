package com.karma.app;
import org.junit.Test;
import static org.junit.Assert.*;

public class NotificationActionGateTest {
    @Test public void staleAndDuplicateActionsCannotExecute() {
        var gate = new NotificationActionGate();
        String old = gate.rotate(false, true, 1000);
        String live = gate.rotate(false, true, 1001);
        assertFalse(gate.consume(old, "approve", 1002));
        assertTrue(gate.consume(live, "approve", 1002));
        assertFalse(gate.consume(live, "approve", 1003));
    }
    @Test public void busyExpiredAndUnknownActionsFailClosed() {
        var gate = new NotificationActionGate();
        String token = gate.rotate(true, true, 1000);
        assertFalse(gate.consume(token, "approve", 1001));
        assertFalse(gate.consume(token, "reply", 1001));
        assertTrue(gate.consume(token, "cancel", 1001));
        token = gate.rotate(false, false, 1000);
        assertFalse(gate.consume(token, "approve", 1001));
        assertFalse(gate.consume(token, "delete", 1001));
        assertFalse(gate.consume(token, "reply", 301000));
        assertFalse(gate.consume(token, "reply", 999));
        assertTrue(gate.consume(token, "reply", 1001));
    }
    @Test public void expiredCurrentTicketIsDistinguishedFromStaleButtons() {
        var gate = new NotificationActionGate();
        String old = gate.rotate(false, false, 1000);
        String current = gate.rotate(false, false, 2000);
        assertFalse(gate.expiredCurrent(old, 302000));
        assertFalse(gate.expiredCurrent(current, 301999));
        assertTrue(gate.expiredCurrent(current, 302000));
        gate.clear();
        assertFalse(gate.expiredCurrent(current, 302001));
    }
    @Test public void admissionMustBeClaimedOnceBeforeExpiry() {
        var gate = new NotificationActionGate();
        String ticket = gate.rotate(false, false, 1000);
        assertTrue(gate.consume(ticket, "reply", 1001));
        assertTrue(gate.isPending());
        assertFalse(gate.claim(ticket, "approve", 1002));
        assertFalse(gate.claim("wrong", "reply", 1002));
        assertTrue(gate.claim(ticket, "reply", 1002));
        assertFalse(gate.isPending());
        assertFalse(gate.claim(ticket, "reply", 1003));
    }
    @Test public void expiredOrRevokedAdmissionCannotExecute() {
        var gate = new NotificationActionGate();
        String ticket = gate.rotate(false, false, 1000);
        assertTrue(gate.consume(ticket, "reply", 1001));
        assertFalse(gate.claim(ticket, "reply", 11001));
        assertTrue(gate.abandonExpired(ticket, 11001));
        assertFalse(gate.isPending());
        ticket = gate.rotate(false, true, 12000);
        assertTrue(gate.consume(ticket, "approve", 12001));
        gate.clear();
        assertFalse(gate.claim(ticket, "approve", 12002));
    }
    @Test public void logoutRevokesTickets() {
        var gate = new NotificationActionGate();
        String token = gate.rotate(false, true, 1000);
        gate.clear();
        assertFalse(gate.consume(token, "approve", 1001));
    }
}
