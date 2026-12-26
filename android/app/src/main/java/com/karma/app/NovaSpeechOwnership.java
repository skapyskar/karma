package com.karma.app;

import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.function.Predicate;

/** Single process-local speech lease; callers serialize access on the main looper. */
final class NovaSpeechOwnership<E> {
    private final Supplier<E> factory;
    private final Consumer<E> disposer;
    private Object service;
    private Object owner;
    private E engine;
    private boolean serviceOwner;
    private boolean closing;

    NovaSpeechOwnership(Supplier<E> factory, Consumer<E> disposer) {
        this.factory = Objects.requireNonNull(factory);
        this.disposer = Objects.requireNonNull(disposer);
    }

    boolean attachService(Object token) {
        Objects.requireNonNull(token);
        if (service == token) return false;
        Object previous = service;
        service = token;
        if (serviceOwner && owner == previous) release(previous);
        return true;
    }

    boolean detachService(Object token) {
        if (token == null || service != token) return false;
        service = null;
        if (serviceOwner && owner == token) release(token);
        return true;
    }

    E acquireUi(Object token) { return acquire(token, false); }
    E acquireService(Object token) {
        if (token == null || token != service) return null;
        return acquire(token, true);
    }
    /** The selected service may retire an idle UI engine, never an active or other service engine.
     * The caller supplies the engine's actual idle predicate; all transitions remain on the main looper. */
    E acquireServiceWhenIdle(Object token, Predicate<E> canYield) {
        if (token == null || token != service || closing) return null;
        if (owner != null && !serviceOwner) {
            if (!canYield.test(engine)) return null;
            release(owner);
        }
        return acquireService(token);
    }
    private E acquire(Object token, boolean fromService) {
        Objects.requireNonNull(token);
        if (closing || (!fromService && token == service)) return null;
        if (owner != null) return owner == token && serviceOwner == fromService ? engine : null;
        E created = Objects.requireNonNull(factory.get());
        owner = token;
        serviceOwner = fromService;
        engine = created;
        return engine;
    }
    E ownedBy(Object token) { return token != null && owner == token ? engine : null; }
    E current() { return engine; }
    boolean serviceAttached() { return service != null; }
    String ownerKind() { return owner == null ? "none" : serviceOwner ? "service" : "ui"; }
    boolean release(Object token) {
        if (token == null || owner != token) return false;
        invalidate();
        return true;
    }
    void invalidate() {
        if (engine == null) return;
        E previous = engine;
        // Revoke before callbacks. A disposer may synchronously deliver terminal callbacks.
        owner = null;
        engine = null;
        serviceOwner = false;
        closing = true;
        try { disposer.accept(previous); }
        finally { closing = false; }
    }
}
