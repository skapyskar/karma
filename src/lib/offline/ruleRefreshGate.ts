// One account-scoped gate. Invalidations supersede in-flight reads; failures do not replace data.
export function createRuleRefreshGate<T>(now = Date.now, ttlMs = 60_000) {
  let generation = 0;
  let cached: { value: T; at: number; generation: number } | undefined;
  let pending: { generation: number; promise: Promise<T | null> } | undefined;
  let retryAt = 0;
  return {
    invalidate() { generation++; retryAt = 0; },
    async read(fetcher: () => Promise<T | null>): Promise<T | null> {
      const ticket = generation;
      if (cached?.generation === ticket && now() - cached.at < ttlMs) return cached.value;
      if (pending?.generation === ticket) return pending.promise;
      if (now() < retryAt) return null;
      const promise = Promise.resolve().then(fetcher).catch(() => null).then(value => {
        if (ticket !== generation) return null;
        if (value !== null) { cached = { value, at: now(), generation: ticket }; retryAt = 0; }
        else retryAt = now() + 5000;
        return value;
      }).finally(() => { if (pending?.generation === ticket) pending = undefined; });
      pending = { generation: ticket, promise };
      return promise;
    },
  };
}
