/** Poll the non-consuming native wake-state peek only while visible. The native
 * acknowledgement remains the sole admission authority. One flight per effect;
 * visibility changes invalidate its presentation result, not the native ticket. */
export function createVisibleWakePoll<T>(options: {
  visible: () => boolean;
  read: () => Promise<T>;
  receive: (value: T) => void;
  schedule: (run: () => void, delayMs: number) => () => void;
}) {
  let stopped = false, inFlight = false, generation = 0;
  let cancel: (() => void) | undefined;
  const clear = () => { cancel?.(); cancel = undefined; };
  const eligible = () => !stopped && options.visible();
  const poll = async () => {
    if (!eligible() || inFlight) return;
    clear();
    inFlight = true;
    const captured = generation;
    try {
      const result = await options.read();
      if (eligible() && generation === captured) options.receive(result);
    } catch { /* Preserve the next bounded refresh after a failed bridge read. */ }
    finally {
      inFlight = false;
      if (eligible()) {
        // A visibility round trip during a pending read needs a fresh peek.
        if (captured !== generation) void poll();
        else cancel = options.schedule(() => { cancel = undefined; void poll(); }, 1000);
      }
    }
  };
  return {
    visibilityChanged() { generation++; clear(); if (eligible()) void poll(); },
    stop() { stopped = true; generation++; clear(); },
  };
}
