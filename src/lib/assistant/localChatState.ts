/** Local chat updates are independent of remote transcript-sync consent. */
export interface LocalChatSession<M> { id: string; starred: boolean; messages: M[]; updatedAt: string; backgroundSessionId?: string; backgroundRecordedAt?: string }
/** Record an uncertain outcome before dispatch. Storage failure must stop dispatch. */
export function persistPendingChatMessage<M, S extends LocalChatSession<M>>(
  storage: Pick<Storage, "setItem" | "getItem">, key: string, sessions: S[], sessionId: string, original: M, pending: M,
): S[] {
  const session = sessions.find(item => item.id === sessionId);
  if (!session || !session.messages.includes(original)) throw new Error("Chat message no longer available");
  const next = updateLocalChatMessages(sessions, sessionId, previous => previous.map(item => item === original ? pending : item));
  const encoded = JSON.stringify(next);
  storage.setItem(key, encoded);
  if (storage.getItem(key) !== encoded) throw new Error("Chat save failed");
  return next;
}
export function updateLocalChatMessages<M, S extends LocalChatSession<M>>(
  sessions: S[], id: string, update: M[] | ((previous: M[]) => M[]), now = Date.now(),
): S[] {
  const session = sessions.find(item => item.id === id);
  if (!session) return sessions;
  const messages = typeof update === "function" ? update(session.messages) : update;
  if (messages === session.messages) return sessions;
  const stamp = new Date(Math.max(now, Date.parse(session.updatedAt) + 1 || now)).toISOString();
  return sessions.map(item => item.id === id ? { ...item, messages, updatedAt: stamp } : item);
}

/** Starting a chat must never discard previously imported or ordinary conversations. */
export function startLocalChatSession<M, S extends LocalChatSession<M>>(sessions: S[], next: S, limit = 100): S[] | null {
  if (sessions.length >= limit || sessions.some(session => session.id === next.id)) return null;
  return [next, ...sessions];
}

/** One presentation entry, with explicit wake-session boundaries; old turns have no recoverable group. */
export function backgroundChatGroups<M, S extends LocalChatSession<M>>(sessions: readonly S[], knownIds: readonly string[]): S[][] {
  const known = new Set(knownIds);
  const groups = new Map<string, S[]>();
  const timestamp = (session: S) => Date.parse(session.backgroundRecordedAt ?? session.updatedAt) || 0;
  const ordered = sessions.filter(s => known.has(s.id) || !!s.backgroundSessionId)
    .sort((a, b) => timestamp(a) - timestamp(b) || a.id.localeCompare(b.id));
  for (const session of ordered) {
    const key = session.backgroundSessionId || session.id;
    const group = groups.get(key) ?? [];
    group.push(session); groups.set(key, group);
  }
  return [...groups.values()];
}
export function isVoiceStopCommand(value: string): boolean {
  return ["stop", "stop listening", "end conversation"].includes(value.trim().toLowerCase().replace(/[.!?]+$/, "").trim().replace(/\s+/g, " "));
}
