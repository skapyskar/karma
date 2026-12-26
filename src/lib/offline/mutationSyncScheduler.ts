/** Schedule only on a mutation. No idle timer or polling. */
export function createMutationSyncScheduler(
  now: () => number,
  schedule: (delay: number, run: () => void) => () => void,
  quietMs = 750,
  maxWaitMs = 3000,
) {
  const pending = new Map<string, { first: number; cancel: () => void }>();
  return {
    request(account: string, flush: () => void) {
      const previous = pending.get(account);
      const current = now();
      const first = previous?.first ?? current;
      previous?.cancel();
      const delay = Math.max(0, Math.min(quietMs, maxWaitMs - (current - first)));
      const entry = { first, cancel: () => {} };
      pending.set(account, entry);
      entry.cancel = schedule(delay, () => {
        if (pending.get(account) !== entry) return;
        pending.delete(account);
        flush();
      });
    },
    cancel(account: string) {
      const entry = pending.get(account);
      pending.delete(account);
      entry?.cancel();
    },
  };
}
