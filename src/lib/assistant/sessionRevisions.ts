import type { SyncedAssistantMessage, SyncedAssistantSession } from "./sessionSync";

// Canonicalize JSON, including nested approval inputs: PostgreSQL JSONB can reorder keys.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).filter(key => row[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(row[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export type SessionRevisions = Record<string, string>;
export function revisionInput(session: SyncedAssistantSession): string {
  // A revision identifies content, not the client clock.
  return canonical({ id: session.id, starred: session.starred, messages: session.messages });
}
export function parseSessionRevisions(value: unknown): SessionRevisions | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 100 || entries.some(([id, revision]) => !/^[A-Za-z0-9_-]{8,80}$/.test(id) || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))) return null;
  return Object.fromEntries(entries);
}
export function getRevision(revisions: SessionRevisions, id: string): string | undefined {
  return Object.hasOwn(revisions, id) ? revisions[id] : undefined;
}
export function legacyAppendOnly(previous: SyncedAssistantSession, incoming: SyncedAssistantSession): boolean {
  return previous.starred === incoming.starred && incoming.messages.length > previous.messages.length &&
    previous.messages.every((message, index) => canonical(message) === canonical(incoming.messages[index]));
}
export function canWriteSession(existing: SyncedAssistantSession | undefined, incoming: SyncedAssistantSession,
  revision: string | undefined, base: SessionRevisions | null): boolean {
  if (!existing) return base === null || getRevision(base, incoming.id) === undefined;
  if (revisionInput(existing) === revisionInput(incoming)) return true;
  // Old clients may append an unchanged prefix, but may not replace a changed history.
  return base === null ? legacyAppendOnly(existing, incoming) : getRevision(base, incoming.id) === revision;
}
export type SessionDecision = "local" | "remote" | "remove" | "conflict";
export function reconcileRevision(local: string | undefined, remote: string | undefined, base: string | undefined): SessionDecision {
  if (local === remote) return local ? "local" : "remove";
  if (local === undefined) return "remote"; // session absent locally, not a whole-session deletion API
  // The sync API has no per-chat deletion operation. Missing remote data (including
  // older servers pruning working sessions) must never erase the device copy.
  if (remote === undefined) return "local";
  if (remote === base) return "local";
  if (local === base) return "remote";
  return "conflict";
}
export async function browserSessionRevisions(sessions: SyncedAssistantSession[]): Promise<SessionRevisions> {
  const entries = await Promise.all(sessions.map(async session => {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(revisionInput(session)));
    return [session.id, Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")];
  }));
  return Object.fromEntries(entries);
}

/** Compare content, not timestamp-only changes or rendering order. */
export function chatSyncContentKey(sessions: SyncedAssistantSession[]): string {
  return JSON.stringify([...sessions].sort((a, b) => a.id.localeCompare(b.id)).map(revisionInput));
}
export function equalSessionRevisions(a: SessionRevisions, b: SessionRevisions): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(id => getRevision(a, id) === getRevision(b, id));
}

/** Only the unchanged contiguous prefix of the last acknowledged remote snapshot is known synced. */
export function confirmedChatPrefix(local: readonly SyncedAssistantMessage[], remote: readonly SyncedAssistantMessage[]): number {
  let count = 0;
  while (count < local.length && count < remote.length && canonical(local[count]) === canonical(remote[count])) count++;
  return count;
}
