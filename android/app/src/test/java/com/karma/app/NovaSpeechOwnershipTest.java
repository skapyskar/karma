package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaSpeechOwnershipTest {
    private static final class Engine { int closed; }
    private final NovaSpeechOwnership<Engine> state = new NovaSpeechOwnership<>(Engine::new, e -> e.closed++);
    private final Object ui = new Object(), service = new Object();

    @Test public void registrationDoesNotCreateAnEngine() {
        state.attachService(service);
        assertNull(state.current());
        state.detachService(service);
        assertNull(state.current());
    }
    @Test public void uiAndServiceCannotHoldCompetingLeases() {
        state.attachService(service);
        Engine first = state.acquireUi(ui);
        assertNotNull(first);
        assertSame(first, state.acquireUi(ui));
        assertNull(state.acquireService(service));
        assertTrue(state.release(ui));
        assertEquals(1, first.closed);
        Engine next = state.acquireService(service);
        assertNotNull(next);
        assertNotSame(first, next);
        assertNull(state.acquireUi(ui));
    }
    @Test public void registeredServiceCanReplaceAnIdleUiEngine() {
        state.attachService(service);
        Engine first = state.acquireUi(ui);
        Engine next = state.acquireServiceWhenIdle(service, e -> e == first);
        assertNotNull(next); assertNotSame(first, next); assertEquals(1, first.closed);
        assertEquals("service", state.ownerKind()); assertFalse(state.release(ui));
        assertSame(next, state.acquireServiceWhenIdle(service, e -> false));
    }
    @Test public void busyUiIsNeverRetiredByService() {
        state.attachService(service);
        Engine first = state.acquireUi(ui);
        assertNull(state.acquireServiceWhenIdle(service, e -> false));
        assertSame(first, state.current()); assertEquals(0, first.closed);
    }
    @Test public void unrelatedOrRetiredServiceCannotRetireUi() {
        Engine first = state.acquireUi(ui);
        assertNull(state.acquireServiceWhenIdle(service, e -> true));
        state.attachService(service); state.detachService(service);
        assertNull(state.acquireServiceWhenIdle(service, e -> true));
        assertSame(first, state.current()); assertEquals(0, first.closed);
    }
    @Test public void replacementCleanupCannotAcquireACompetingLease() {
        @SuppressWarnings("unchecked") NovaSpeechOwnership<Engine>[] holder = new NovaSpeechOwnership[1];
        holder[0] = new NovaSpeechOwnership<>(Engine::new, e -> {
            assertNull(holder[0].acquireServiceWhenIdle(service, value -> true));
            assertNull(holder[0].acquireUi(ui)); e.closed++;
        });
        holder[0].attachService(service);
        Engine first = holder[0].acquireUi(ui);
        assertNotNull(holder[0].acquireServiceWhenIdle(service, e -> true));
        assertEquals(1, first.closed);
    }
    @Test public void staleUiCannotReleaseServiceEngine() {
        state.attachService(service);
        state.acquireUi(ui);
        state.release(ui);
        Engine active = state.acquireService(service);
        assertFalse(state.release(ui));
        assertSame(active, state.current());
        assertEquals(0, active.closed);
    }
    @Test public void replacingServiceRevokesOnlyOldServiceLease() {
        Object replacement = new Object();
        state.attachService(service);
        Engine first = state.acquireService(service);
        state.attachService(replacement);
        assertEquals(1, first.closed);
        assertNull(state.acquireService(service));
        Engine next = state.acquireService(replacement);
        state.detachService(service);
        assertSame(next, state.current());
        state.detachService(replacement);
        assertEquals(1, next.closed);
        assertNull(state.current());
    }
    @Test public void roleShutdownDoesNotInterruptManualUiSpeech() {
        state.attachService(service);
        Engine manual = state.acquireUi(ui);
        state.detachService(service);
        assertSame(manual, state.current());
        assertEquals(0, manual.closed);
        assertNull(state.acquireService(service));
    }
    @Test public void invalidationRevokesEngineButNotRegisteredService() {
        state.attachService(service);
        Engine old = state.acquireService(service);
        state.invalidate();
        state.invalidate();
        assertEquals(1, old.closed);
        assertNull(state.ownedBy(service));
        assertNotNull(state.acquireService(service));
    }
    @Test public void cleanupCannotReentrantlyCreateACompetingEngine() {
        @SuppressWarnings("unchecked") NovaSpeechOwnership<Engine>[] holder = new NovaSpeechOwnership[1];
        holder[0] = new NovaSpeechOwnership<>(Engine::new, e -> {
            assertNull(holder[0].current());
            assertNull(holder[0].acquireUi(new Object()));
            e.closed++;
        });
        Engine old = holder[0].acquireUi(ui);
        holder[0].release(ui);
        assertEquals(1, old.closed);
        assertNotNull(holder[0].acquireUi(ui));
    }
    @Test public void unregisteredServiceCannotAcquireOrStealUiLease() {
        assertNull(state.acquireService(service));
        state.attachService(service);
        assertNull(state.acquireUi(service));
        assertNull(state.acquireService(new Object()));
        assertNull(state.current());
    }
}
