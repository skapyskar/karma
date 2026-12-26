/** Cursor is local to one journal generation; timestamps are not ordering keys. */
export type DiagnosticCursor = { epoch: string; through: number };
export type DiagnosticSnapshot<T extends { sequence: number }> = DiagnosticCursor & { events: T[] };
export type DiagnosticCopyCheckpoints = { application?: DiagnosticCursor; native?: DiagnosticCursor };
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const key = (account: string) => `karma-skar-diagnostic-copy:${encodeURIComponent(account)}`;
function valid(value: unknown): value is DiagnosticCursor {
  if (!value || typeof value !== "object") return false;
  const cursor = value as Partial<DiagnosticCursor>;
  return typeof cursor.epoch === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(cursor.epoch) &&
    typeof cursor.through === "number" && Number.isSafeInteger(cursor.through) && cursor.through >= 0;
}
export function readCopyCheckpoints(storage: StorageLike, account: string): DiagnosticCopyCheckpoints {
  try {
    const raw = JSON.parse(storage.getItem(key(account)) ?? "{}");
    return { ...(valid(raw.application) ? { application: raw.application } : {}), ...(valid(raw.native) ? { native: raw.native } : {}) };
  } catch { return {}; }
}
export function saveCopyCheckpoints(storage: StorageLike, account: string, value: DiagnosticCopyCheckpoints) {
  storage.setItem(key(account), JSON.stringify(value));
}
export function resetCopyCheckpoints(storage: StorageLike, account: string) { storage.removeItem(key(account)); }
export function selectDiagnosticCopy<T extends { sequence: number }>(snapshot: DiagnosticSnapshot<T>, previous: DiagnosticCursor | undefined, incremental: boolean) {
  if (!valid(snapshot)) throw new Error("Invalid diagnostic journal cursor");
  const reset = Boolean(incremental && previous && (previous.epoch !== snapshot.epoch || previous.through > snapshot.through));
  const after = incremental && previous && !reset ? previous.through : 0;
  const seen = new Set<number>();
  const events = snapshot.events.filter(event => {
    if (!Number.isSafeInteger(event.sequence) || event.sequence <= after || event.sequence > snapshot.through || seen.has(event.sequence)) return false;
    seen.add(event.sequence);
    return true;
  }).sort((a, b) => a.sequence - b.sequence);
  return { events, cursor: { epoch: snapshot.epoch, through: snapshot.through }, after,
    missing: Math.max(0, snapshot.through - after - events.length), reset };
}
