// A subscription is only a hint; a durable pull is always authoritative.
// Clear a queued catch-up only when a new pull starts AFTER the subscription.
// Events during a pull or a later reconnection must still be reconciled.
export function createRealtimeInvalidations() {
  let connected = false;
  let pending = false;
  return {
    connected: () => connected,
    joined() {
      if (!connected) pending = true;
      connected = true;
    },
    disconnected() { connected = false; },
    invalidate() { pending = true; },
    beginBaseline() { if (connected) pending = false; },
    takePending() { const result = pending; pending = false; return result; },
    hasPending: () => pending,
  };
}
