import { validRoutineGraphSnapshot, type RoutineGraphSnapshot } from "./routineGraphSnapshot";
import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction, type OutboxMutation } from "../offline/db";
import { dependencyOrder, dependencyClosed } from "./dependencyGraph";

// Internal persistence primitive. Only a trusted, capability-validating review
// adapter may install a graph or authorize a claim. No dispatch is exposed here.
export const LOCAL_GRAPH_PREFIX = "nova.local-graph.v1:";
export const LOCAL_GRAPH_ARCHIVE_PREFIX = "nova.local-graph-archive.v1:";
const MAX_GRAPHS = 256;
const MAX_ARCHIVED_GRAPHS = 4096;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const nodeId = /^[A-Za-z0-9_-]{1,64}$/;
const capabilityId = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).sort().join(",") === [...expected].sort().join(",");
// Only bounded ordinary JSON, never executable values, references or special keys.
function json(value: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return value.length <= 2000;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 32 && Array.from(value).every(v => json(v, depth + 1));
  return obj(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.keys(value).length <= 32 && Object.entries(value).every(([k, v]) => k.length <= 100 && !["__proto__", "constructor", "prototype", "$result"].includes(k) && json(v, depth + 1));
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (obj(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export type LocalGraphNode = { id: string; capabilityId: string; input: Record<string, unknown>; dependsOn: string[]; operationId: string };
export type LocalGraphReview = { id: string; account: string; nonce: string; reviewedAt: number; expires: number; nodes: LocalGraphNode[]; continuation?: "foreground" | "background"; routineSnapshot?: RoutineGraphSnapshot };
type Claim = { token: string; at: number };
export type LocalGraphProgress = { state: "waiting" | "cancelled" } | { state: "claimed"; claim: Claim } |
  { state: "applied" | "rejected" | "uncertain"; claim: Claim; recordedAt: number; evidenceId: string };
export type LocalGraphJournal = { review: LocalGraphReview; progress: LocalGraphProgress[] };
export type GraphAuthorization = (review: LocalGraphReview, node: LocalGraphNode) => boolean;

function validReview(v: unknown): v is LocalGraphReview {
  if (!obj(v) || !keys(v, ["id", "account", "nonce", "reviewedAt", "expires", "nodes", ...((v.continuation === "foreground" || v.continuation === "background") ? ["continuation"] : []), ...(v.routineSnapshot !== undefined ? ["routineSnapshot"] : [])]) || !uuid(v.id) || !uuid(v.nonce) || (v.routineSnapshot !== undefined && (!validRoutineGraphSnapshot(v.routineSnapshot) || v.continuation === "background")) ||
      typeof v.account !== "string" || !v.account || v.account.length > 200 || !int(v.reviewedAt) || !int(v.expires) ||
      v.expires <= v.reviewedAt || v.expires - v.reviewedAt > 600_000 || !Array.isArray(v.nodes) || v.nodes.length < 1 || v.nodes.length > 8) return false;
  for (const n of v.nodes) {
    if (!obj(n) || !keys(n, ["id", "capabilityId", "input", "dependsOn", "operationId"]) || typeof n.id !== "string" || !nodeId.test(n.id) ||
        typeof n.capabilityId !== "string" || !capabilityId.test(n.capabilityId) || !uuid(n.operationId) || !obj(n.input) || !json(n.input) ||
        canonical(n.input).length > 8192 || !Array.isArray(n.dependsOn) || n.dependsOn.length >= v.nodes.length || n.dependsOn.some(d => typeof d !== "string")) return false;
  }
  return new Set(v.nodes.map(n => n.operationId)).size === v.nodes.length && !!dependencyOrder(v.nodes as LocalGraphNode[]);
}
function validClaim(v: unknown, review: LocalGraphReview): v is Claim {
  return obj(v) && keys(v, ["token", "at"]) && uuid(v.token) && int(v.at) && v.at >= review.reviewedAt && v.at < review.expires;
}
export function decodeLocalGraphJournal(raw: unknown): LocalGraphJournal | null {
  if (!obj(raw) || !keys(raw, ["review", "progress"]) || !validReview(raw.review) || !Array.isArray(raw.progress) || raw.progress.length !== raw.review.nodes.length) return null;
  const review = raw.review, progress = raw.progress;
  const tokens = new Set<string>();
  for (const p of progress) {
    if (!obj(p)) return null;
    if (p.state === "waiting" || p.state === "cancelled") { if (!keys(p, ["state"])) return null; continue; }
    if (!validClaim(p.claim, review) || tokens.has(p.claim.token)) return null;
    tokens.add(p.claim.token);
    if (p.state === "claimed") { if (!keys(p, ["state", "claim"])) return null; continue; }
    if (!["applied", "rejected", "uncertain"].includes(String(p.state)) || !keys(p, ["state", "claim", "recordedAt", "evidenceId"]) ||
        !int(p.recordedAt) || p.recordedAt < p.claim.at || typeof p.evidenceId !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(p.evidenceId)) return null;
  }
  const completed = new Set(review.nodes.filter((_, i) => progress[i].state === "applied").map(n => n.id));
  if (!dependencyClosed(review.nodes, completed)) return null;
  // Every admitted effect, not just successful effects, needed confirmed parents.
  if (review.nodes.some((n, i) => !["waiting", "cancelled"].includes(progress[i].state) && n.dependsOn.some(d => {
    const parent = progress[review.nodes.findIndex(x => x.id === d)];
    return parent.state !== "applied" || parent.recordedAt > progress[i].claim.at;
  }))) return null;
  return { review, progress: progress as LocalGraphProgress[] };
}
/** An archive contains the complete immutable journal, not just a replay marker.
 * Expired unclaimed nodes may be frozen, but never move unresolved effects. */
function archivableLocalGraph(journal: LocalGraphJournal, at: number): boolean {
  return int(at) && at >= journal.review.expires && journal.progress.every(p =>
    p.state === "waiting" || p.state === "cancelled" || (p.state === "applied" && p.recordedAt <= at && !p.evidenceId.endsWith(":UNCERTAIN")));
}
export function selectLocalGraphJournal(active: unknown, archived: unknown): LocalGraphJournal | null {
  if (active !== undefined && archived !== undefined) return null;
  if (archived !== undefined) {
    if (!obj(archived) || !keys(archived, ["archivedAt", "journal"]) || !int(archived.archivedAt)) return null;
    const j = decodeLocalGraphJournal(archived.journal);
    return j && archivableLocalGraph(j, archived.archivedAt) ? j : null;
  }
  return decodeLocalGraphJournal(active);
}
/** Exact account-scoped status lookup, with no authorization to dispatch. */
// Distinguish an absent key from a corrupt row with no value.
export const localGraphRowValue = (row: { value?: unknown } | undefined): unknown => row === undefined ? undefined : row?.value ?? null;
export async function readLocalGraph(account: string, id: string, current: () => boolean): Promise<{ journal: LocalGraphJournal; archived: boolean } | null> {
  if (!uuid(id) || !current()) return null;
  return localTransaction(account, ["meta"], "readonly", tx => {
    const meta = tx.objectStore("meta"), active = meta.get(LOCAL_GRAPH_PREFIX + id), archived = meta.get(LOCAL_GRAPH_ARCHIVE_PREFIX + id), profile = meta.get("userProfile");
    return () => {
      if (!current() || profile.result?.value?.id !== account) return null;
      const j = selectLocalGraphJournal(localGraphRowValue(active.result), localGraphRowValue(archived.result));
      return j?.review.id === id && j.review.account === account ? { journal: j, archived: archived.result !== undefined } : null;
    };
  });
}
export function readyLocalGraphNodes(journal: LocalGraphJournal): string[] {
  const live = decodeLocalGraphJournal(journal);
  if (!live) return [];
  const completed = new Set(live.review.nodes.filter((_, i) => live.progress[i].state === "applied").map(n => n.id));
  return live.review.nodes.filter((n, i) => live.progress[i].state === "waiting" && n.dependsOn.every(d => completed.has(d))).map(n => n.id);
}
const fresh = (r: LocalGraphReview, now: number) => int(now) && now >= r.reviewedAt && now < r.expires;

/** The supplied review must originate from explicit, capability-validating UI
 * approval, not from model output. Never treat persistence as authorization. */
async function change<T>(review: LocalGraphReview, current: () => boolean, action: (live: LocalGraphJournal | null, now: number) => { journal?: LocalGraphJournal; result: T } | null, install = false): Promise<T | null> {
  if (!validReview(review) || !current()) return null;
  const expected = structuredClone(review), identity = canonical(expected);
  assertDeviceWritable(expected.account);
  return localTransaction(expected.account, install ? ["meta", "outbox"] : ["meta"], "readwrite", tx => {
    let result: T | null = null;
    const meta = tx.objectStore("meta"), key = LOCAL_GRAPH_PREFIX + expected.id;
    const row = meta.get(key), archived = meta.get(LOCAL_GRAPH_ARCHIVE_PREFIX + expected.id), profile = meta.get("userProfile");
    profile.onsuccess = () => { try {
      if (!current() || profile.result?.value?.id !== expected.account) return;
      assertDeviceWritable(expected.account);
      const stored = localGraphRowValue(row.result), history = localGraphRowValue(archived.result);
      const live = selectLocalGraphJournal(stored, history);
      if ((stored !== undefined || history !== undefined) && (!live || canonical(live.review) !== identity)) return;
      if (history !== undefined && install) return; // An archived review can never be reinstalled.
      const next = action(live, Date.now());
      if (!next) return;
      if (next.journal) {
        if (history !== undefined) return; // Archive is immutable.
        if (!current() || !decodeLocalGraphJournal(next.journal) || canonical(next.journal.review) !== identity) return;
        assertDeviceWritable(expected.account);
        const journal = next.journal;
        const persist = () => {
          if (!current() || (install && !fresh(expected, Date.now()))) return;
          assertDeviceWritable(expected.account);
          meta.put({ key, value: journal });
          result = next.result;
        };
        if (!live) {
          const count = meta.count(IDBKeyRange.bound(LOCAL_GRAPH_PREFIX, LOCAL_GRAPH_PREFIX + "\uffff"));
          count.onsuccess = () => { try {
            if (count.result < MAX_GRAPHS) { persist(); return; }
            if (!install || count.result !== MAX_GRAPHS) return;
            // Capacity pressure only: preserve one expired graph with no unresolved effects in
            // the bounded archive and install the new review in the same transaction.
            const rows = meta.getAll(IDBKeyRange.bound(LOCAL_GRAPH_PREFIX, LOCAL_GRAPH_PREFIX + "\uffff"), MAX_GRAPHS + 1);
            const pending = tx.objectStore("outbox").getAll();
            const archiveCount = meta.count(IDBKeyRange.bound(LOCAL_GRAPH_ARCHIVE_PREFIX, LOCAL_GRAPH_ARCHIVE_PREFIX + "\uffff"));
            archiveCount.onsuccess = () => { try {
              if (!current() || archiveCount.result >= MAX_ARCHIVED_GRAPHS || rows.result.length !== MAX_GRAPHS || !fresh(expected, Date.now())) return;
              const candidates = (rows.result as { key: string; value: unknown }[]).flatMap(row => {
                const j = decodeLocalGraphJournal(row.value);
                if (!j || row.key !== LOCAL_GRAPH_PREFIX + j.review.id || j.review.account !== expected.account || !archivableLocalGraph(j, Date.now())) return [];
                const ids = new Set(j.review.nodes.map(n => n.operationId));
                if ((pending.result as OutboxMutation[]).some(m => ids.has(m.clientMutationId) || (m.workflowProposalId !== undefined && ids.has(m.workflowProposalId)))) return [];
                return [j];
              }).sort((a,b) => a.review.expires - b.review.expires || a.review.id.localeCompare(b.review.id));
              const candidate = candidates[0];
              if (!candidate) return;
              const archiveKey = LOCAL_GRAPH_ARCHIVE_PREFIX + candidate.review.id, existing = meta.get(archiveKey);
              existing.onsuccess = () => { try {
                const archivedAt = Date.now();
                if (existing.result !== undefined || !current() || !fresh(expected, archivedAt) || !archivableLocalGraph(candidate, archivedAt)) return;
                assertDeviceWritable(expected.account);
                meta.add({ key: archiveKey, value: { archivedAt, journal: candidate } });
                meta.delete(LOCAL_GRAPH_PREFIX + candidate.review.id);
                meta.put({ key, value: journal });
                result = next.result;
              } catch { tx.abort(); } };
            } catch { tx.abort(); } };
          } catch { tx.abort(); } };
        } else persist();
        return;
      }
      result = next.result;
    } catch { tx.abort(); } };
    return () => result;
  });
}
export async function installReviewedLocalGraph(review: LocalGraphReview, current: () => boolean, authorize: GraphAuthorization): Promise<boolean> {
  if (!validReview(review)) return false;
  const pinned = structuredClone(review);
  return (await change(pinned, current, (live, now) => {
    if (!fresh(pinned, now) || !pinned.nodes.every(n => authorize(structuredClone(pinned), structuredClone(n)))) return null;
    if (live) return { result: true }; // Never reset progress on repeat installation.
    return { journal: { review: pinned, progress: pinned.nodes.map(() => ({ state: "waiting" })) }, result: true };
  }, true)) === true;
}
export async function claimLocalGraphNode(review: LocalGraphReview, id: string, current: () => boolean, authorize: GraphAuthorization) {
  return change(review, current, (live, now) => {
    if (!live || !fresh(live.review, now) || !readyLocalGraphNodes(live).includes(id)) return null;
    const i = live.review.nodes.findIndex(n => n.id === id), node = live.review.nodes[i];
    if (!authorize(structuredClone(live.review), structuredClone(node))) return null;
    const claim = { token: crypto.randomUUID(), at: now };
    const progress = [...live.progress]; progress[i] = { state: "claimed", claim };
    return { journal: { ...live, progress }, result: { node, claim } };
  });
}
// A trusted adapter supplies evidence for the exact admitted operation. A claim
// without evidence remains uncertain; there is deliberately no reclaim/retry API.
export async function recordLocalGraphNode(review: LocalGraphReview, evidence: { id: string; operationId: string; token: string; state: "applied" | "rejected" | "uncertain"; evidenceId: string }, current: () => boolean): Promise<boolean> {
  const pinned = { ...evidence };
  return (await change(review, current, (live, now) => {
    if (!live) return null;
    const i = live.review.nodes.findIndex(n => n.id === pinned.id && n.operationId === pinned.operationId), old = live.progress[i];
    if (!old || !("claim" in old) || old.claim.token !== pinned.token || !int(now) || now < old.claim.at || !["applied", "rejected", "uncertain"].includes(pinned.state)) return null;
    if (old.state !== "claimed") return old.state === pinned.state && old.evidenceId === pinned.evidenceId ? { result: true } : null;
    const progress = [...live.progress]; progress[i] = { state: pinned.state, claim: old.claim, recordedAt: now, evidenceId: pinned.evidenceId };
    return { journal: { ...live, progress }, result: true };
  })) === true;
}
export async function cancelWaitingLocalGraphNodes(review: LocalGraphReview, current: () => boolean): Promise<number | null> {
  return change(review, current, live => {
    if (!live) return null;
    const count = live.progress.filter(p => p.state === "waiting").length;
    return { journal: { ...live, progress: live.progress.map(p => p.state === "waiting" ? { state: "cancelled" } : p) }, result: count };
  });
}
export async function inspectLocalGraph(review: LocalGraphReview, current: () => boolean): Promise<LocalGraphJournal | null> {
  return change(review, current, live => live ? { result: live } : null);
}
