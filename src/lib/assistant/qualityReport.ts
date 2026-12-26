// The reporting boundary accepts counts only: no text, timestamps, identifiers or audio.
const KINDS = ["wake", "recognition", "chat", "workflow", "sync"] as const;
const OUTCOMES = ["started", "succeeded", "failed", "pending", "cancelled", "unknown", "unsupported"] as const;
const CODES = ["permission", "timeout", "no-speech", "network", "provider", "other", "none"] as const;
export const QUALITY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const QUALITY_MAX_EVENTS = 200;
export const QUALITY_MIN_REPORTERS = 3;
export type QualityCount = { kind: typeof KINDS[number]; outcome: typeof OUTCOMES[number]; code: typeof CODES[number]; count: number };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function member<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === "string" && choices.includes(value as T);
}
function key(row: Pick<QualityCount, "kind" | "outcome" | "code">) { return `${row.kind}:${row.outcome}:${row.code}`; }
export function validateQualityCounts(value: unknown): QualityCount[] | null {
  if (!Array.isArray(value) || !value.length || value.length > QUALITY_MAX_EVENTS) return null;
  const seen = new Set<string>(); const rows: QualityCount[] = []; let total = 0;
  for (const row of value) {
    if (!isObject(row) || Object.keys(row).length !== 4 || !member(KINDS, row.kind) || !member(OUTCOMES, row.outcome) ||
      !member(CODES, row.code) || typeof row.count !== "number" || !Number.isSafeInteger(row.count) || row.count < 1 || row.count > QUALITY_MAX_EVENTS) return null;
    const safe = { kind: row.kind, outcome: row.outcome, code: row.code, count: row.count };
    if (seen.has(key(safe)) || (total += safe.count) > QUALITY_MAX_EVENTS) return null;
    seen.add(key(safe)); rows.push(safe);
  }
  return rows.sort((a,b) => key(a).localeCompare(key(b)));
}
export function summarizeQualityEvents(events: readonly unknown[]): QualityCount[] {
  const rows = new Map<string, QualityCount>();
  for (const event of events.slice(-QUALITY_MAX_EVENTS)) {
    if (!isObject(event) || !member(KINDS, event.kind) || !member(OUTCOMES, event.outcome)) continue;
    const row = { kind: event.kind, outcome: event.outcome, code: member(CODES, event.code) ? event.code : "none" as const, count: 1 };
    const previous = rows.get(key(row));
    if (previous) previous.count++; else rows.set(key(row), row);
  }
  return [...rows.values()].sort((a,b) => key(a).localeCompare(key(b)));
}
// Each input is the latest snapshot from a different account. Rare buckets are suppressed.
export function aggregateQualityReports(snapshots: readonly unknown[]) {
  const buckets = new Map<string, { row: QualityCount; reporters: number }>(); let reporters = 0;
  for (const snapshot of snapshots) {
    const rows = validateQualityCounts(snapshot); if (!rows) continue;
    reporters++;
    for (const row of rows) {
      const previous = buckets.get(key(row));
      if (previous) { previous.row.count += row.count; previous.reporters++; }
      else buckets.set(key(row), { row: { ...row }, reporters: 1 });
    }
  }
  return { reporters, counts: [...buckets.values()].filter(bucket => bucket.reporters >= QUALITY_MIN_REPORTERS).map(bucket => bucket.row).sort((a,b) => key(a).localeCompare(key(b))) };
}
export function isQualityAdmin(userId: string, allowlist: string | undefined): boolean {
  return !!userId && (allowlist ?? "").split(",").map(id => id.trim()).filter(Boolean).includes(userId);
}
