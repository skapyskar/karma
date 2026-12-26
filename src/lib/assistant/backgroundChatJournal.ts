import { localTransaction } from "../offline/db";
import type { LocalChatSession } from "./localChatState";

// A bounded durable inbox, in the existing account database. It is not a task
// outbox and cannot cause any network request. Only the UI owns the chat list.
// Shared durable replay fence for authorized background effects. No eviction without a proven replay horizon.
export const BACKGROUND_EFFECT_RECEIPT_PREFIX = "nova.create-turn.v1:";
export const MAX_BACKGROUND_EFFECT_RECEIPTS = 4096;
export const BACKGROUND_CHAT_KEY = "nova.background-chat.v1";
export const BACKGROUND_CHAT_SIGNAL = "karma-nova-background-chat-signal";
const MAX_PENDING = 32;
const MAX_SEEN = 128;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type BackgroundMessage = { role: "user" | "assistant"; text: string };
export type BackgroundChat = LocalChatSession<BackgroundMessage>;
export type BackgroundInbox = { pending: BackgroundChat[]; seen: string[] };
export type SaveBackgroundResult = "saved" | "duplicate" | "journal_full" | "binding_mismatch" | "journal_invalid";
const empty = (): BackgroundInbox => ({ pending: [], seen: [] });

export function makeBackgroundChat(id: string, transcript: string, reply: string, now = Date.now()): BackgroundChat | null {
  if (!UUID.test(id) || !transcript.trim() || transcript.length > 4000 || !reply.trim() || reply.length > 5000 || !Number.isFinite(now)) return null;
  return { id, starred: false, updatedAt: new Date(now).toISOString(), messages: [
    { role: "user", text: transcript }, { role: "assistant", text: reply },
  ] };
}
export function groupBackgroundTurn(chat: BackgroundChat, group: string): BackgroundChat {
  return UUID.test(group) ? { ...chat, backgroundSessionId: group, backgroundRecordedAt: chat.updatedAt } : chat;
}
function validChat(value: unknown): value is BackgroundChat {
  if (!value || typeof value !== "object") return false;
  const chat = value as BackgroundChat;
  return typeof chat.id === "string" && UUID.test(chat.id) && chat.starred === false &&
    (chat.backgroundSessionId === undefined || (typeof chat.backgroundSessionId === "string" && UUID.test(chat.backgroundSessionId) && chat.backgroundRecordedAt === chat.updatedAt)) &&
    typeof chat.updatedAt === "string" && Number.isFinite(Date.parse(chat.updatedAt)) && Array.isArray(chat.messages) && chat.messages.length === 2 &&
    chat.messages.every((m, i) => !!m && m.role === (i === 0 ? "user" : "assistant") &&
      typeof m.text === "string" && !!m.text.trim() && m.text.length <= (i === 0 ? 4000 : 5000));
}
export function decodeBackgroundInbox(raw: unknown): BackgroundInbox | null {
  if (raw === undefined || raw === null) return empty();
  if (typeof raw !== "object") return null;
  const box = raw as BackgroundInbox;
  if (!Array.isArray(box.pending) || box.pending.length > MAX_PENDING || !box.pending.every(validChat) ||
    !Array.isArray(box.seen) || box.seen.length > MAX_SEEN || !box.seen.every(id => typeof id === "string" && UUID.test(id))) return null;
  const ids = [...box.pending.map(c => c.id), ...box.seen];
  return new Set(ids).size === ids.length ? box : null;
}
export function appendBackgroundChat(inbox: BackgroundInbox, chat: BackgroundChat): { inbox: BackgroundInbox; status: SaveBackgroundResult } {
  if (!validChat(chat)) return { inbox, status: "journal_invalid" };
  if (inbox.seen.includes(chat.id)) return { inbox, status: "duplicate" };
  const existing = inbox.pending.find(c => c.id === chat.id);
  if (existing) return { inbox, status: existing.messages.every((m, i) => m.text === chat.messages[i].text) ? "duplicate" : "journal_invalid" };
  if (inbox.pending.length >= MAX_PENDING) return { inbox, status: "journal_full" };
  return { inbox: { ...inbox, pending: [...inbox.pending, chat] }, status: "saved" };
}
export function acknowledgeBackgroundChats(inbox: BackgroundInbox, ids: readonly string[]): BackgroundInbox {
  const consumed = inbox.pending.filter(c => ids.includes(c.id)).map(c => c.id);
  if (!consumed.length) return inbox;
  return { pending: inbox.pending.filter(c => !consumed.includes(c.id)), seen: [...inbox.seen, ...consumed].slice(-MAX_SEEN) };
}

// Called inside the existing IDB transaction, including the account check at
// the actual write boundary. Completion is reported only after tx.oncomplete.
function editInbox<T>(account: string, current: () => boolean, edit: (box: BackgroundInbox) => { inbox: BackgroundInbox; result: T }): Promise<T> {
  return localTransaction(account, ["meta"], "readwrite", tx => {
    let result: T;
    const store = tx.objectStore("meta"), request = store.get(BACKGROUND_CHAT_KEY);
    request.onsuccess = () => {
      try {
        if (!current()) throw new Error("Background account changed");
        const box = decodeBackgroundInbox(request.result?.value);
        if (!box) throw new Error("Background journal invalid");
        const next = edit(box); result = next.result;
        if (next.inbox !== box) store.put({ key: BACKGROUND_CHAT_KEY, value: next.inbox });
      } catch { tx.abort(); }
    };
    return () => result;
  });
}
export async function saveBackgroundChat(account: string, current: () => boolean, chat: BackgroundChat): Promise<SaveBackgroundResult> {
  if (!current()) return "binding_mismatch";
  try {
    return await editInbox(account, current, box => { const next = appendBackgroundChat(box, chat); return { inbox: next.inbox, result: next.status }; });
  } catch { return current() ? "journal_invalid" : "binding_mismatch"; }
}
export async function readBackgroundInbox(account: string): Promise<BackgroundInbox> {
  const raw = await localTransaction<unknown>(account, ["meta"], "readonly", tx => {
    const req = tx.objectStore("meta").get(BACKGROUND_CHAT_KEY);
    return () => req.result?.value;
  });
  const box = decodeBackgroundInbox(raw);
  if (!box) throw new Error("Background journal invalid");
  return box;
}
export async function readBackgroundChats(account: string): Promise<BackgroundChat[]> {
  return (await readBackgroundInbox(account)).pending;
}
export function markBackgroundChatsImported(account: string, current: () => boolean, ids: readonly string[]): Promise<void> {
  return editInbox(account, current, box => ({ inbox: acknowledgeBackgroundChats(box, ids), result: undefined }));
}

// Never modify the contents or order of an existing conversation. A duplicate
// import after a crash is safe, including if the user has since appended turns.
export function planBackgroundImport<M extends { role: string; text: string }, S extends LocalChatSession<M>>(
  sessions: S[], pending: readonly BackgroundChat[], limit = 100,
): { additions: BackgroundChat[]; acknowledged: string[]; blocked: number } {
  const additions: BackgroundChat[] = [], acknowledged: string[] = [];
  let blocked = 0;
  for (const chat of pending) {
    const existing = sessions.find(s => s.id === chat.id);
    if (existing) {
      if (chat.messages.every((m, i) => existing.messages[i]?.role === m.role && existing.messages[i]?.text === m.text)) acknowledged.push(chat.id);
      else blocked++;
    } else if (sessions.length + additions.length < limit) {
      additions.push(chat); acknowledged.push(chat.id);
    } else blocked++;
  }
  return { additions, acknowledged, blocked };
}
