export type SnapshotDomain = "tasks" | "profile" | "logs" | "fams" | "reminders";

export function affectsSnapshot(event: Event, account: string, domains: readonly SnapshotDomain[]) {
  const detail = (event as CustomEvent<{ userId?: string; domains?: SnapshotDomain[] }>).detail;
  if (detail?.userId && detail.userId !== account) return false;
  // Manual refreshes and older clients invalidate everything.
  return !Array.isArray(detail?.domains) || detail.domains.some(domain => domains.includes(domain));
}

// Fold same-turn events together. A later invalidation supersedes in-flight reads.
export function observeSnapshot(account: string, domains: readonly SnapshotDomain[],
  reload: (current: () => boolean) => Promise<void>, failed?: () => void) {
  let active = true;
  let queued = false;
  let revision = 0;
  function refresh(event: Event) {
    if (!affectsSnapshot(event, account, domains)) return;
    revision++;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!active) return;
      const expected = revision;
      const current = () => active && revision === expected;
      void reload(current).catch(() => { if (current()) failed?.(); });
    });
  }
  window.addEventListener("karma:sync-updated", refresh);
  return () => {
    active = false;
    window.removeEventListener("karma:sync-updated", refresh);
  };
}
