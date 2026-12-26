// In-memory, account-scoped cache. No member details or persistent storage.
export function createFamClientCache<T>(ttl = 5 * 60_000, now = Date.now) {
  let account: string | undefined;
  let value: { data: T; at: number } | undefined;
  let pending: Promise<T | null> | undefined;
  let generation = 0;
  function activate(id: string) {
    if (account !== id) { account = id; value = undefined; pending = undefined; generation++; }
  }
  return {
    peek(id: string, maxAge = ttl) {
      return account === id && value && now() - value.at <= Math.min(ttl, maxAge) ? value.data : null;
    },
    clear() { account = undefined; value = undefined; pending = undefined; generation++; },
    invalidate(id: string) {
      if (account === id) { value = undefined; pending = undefined; generation++; }
    },
    load(id: string, fetcher: () => Promise<T | null>, force = false): Promise<T | null> {
      activate(id);
      if (pending && !force) return pending;
      const request = ++generation;
      const result = Promise.resolve().then(fetcher).catch(() => null).then(data => {
        if (account !== id || generation !== request) return null;
        if (data !== null) value = { data, at: now() };
        return data;
      }).finally(() => { if (account === id && generation === request) pending = undefined; });
      pending = result;
      return result;
    },
  };
}
