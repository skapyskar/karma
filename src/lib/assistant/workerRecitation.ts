import { isRecitationCommand, latestRecitableReply } from "../voice/recitation";
import { cleanSpokenText } from "../voice/spokenSummary";
import { bindWorkerSnapshot, type CachedSnapshot, type WorkerBindingFailure } from "./workerReadiness";
import type { BackgroundChat } from "./backgroundChatJournal";

type StorageReader = Pick<Storage, "getItem">;
type Result = WorkerBindingFailure | { status: "unsupported" | "recite_empty" | "reply_too_large" } | { status: "recite_complete"; text: string };

// The pending inbox is authoritative until imported. After import the UI's
// account-scoped chat list is authoritative; never write a second transcript.
export function selectRecitationReply(storage: StorageReader, account: string, pending: readonly BackgroundChat[]): string | undefined {
  const key = `karma-assistant-sessions-${account}`;
  const raw: unknown = JSON.parse(storage.getItem(key) ?? "[]");
  if (!Array.isArray(raw)) throw new Error("Invalid saved chats");
  const selected = storage.getItem(`${key}:active`);
  let best: { text: string; at: number } | undefined;
  const persistedIds = new Set<string>();
  for (const chat of raw) {
    if (!chat || typeof chat.id !== "string") continue;
    persistedIds.add(chat.id);
    if ((chat.id !== selected && !chat.backgroundSessionId) || !Array.isArray(chat.messages)) continue;
    const messages = chat.messages.filter((m: unknown): m is { role: string; text: string } =>
      !!m && typeof m === "object" && "role" in m && "text" in m && typeof m.role === "string" && typeof m.text === "string");
    const text = latestRecitableReply(messages);
    const at = Date.parse(chat.backgroundRecordedAt ?? chat.updatedAt) || 0;
    if (text && (!best || at > best.at)) best = { text, at };
  }
  for (const chat of pending) {
    // An imported conversation may still be awaiting acknowledgement. Do not
    // replay its older copy over an edited or selected UI conversation.
    if (persistedIds.has(chat.id)) continue;
    const text = latestRecitableReply(chat.messages);
    const at = Date.parse(chat.updatedAt);
    if (text && Number.isFinite(at) && (!best || at > best.at)) best = { text, at };
  }
  return best?.text;
}

export async function executeWorkerRecitation(scope: string, transcript: string, storage: StorageReader,
  readSnapshot: (account: string) => Promise<CachedSnapshot>, readPending: (account: string) => Promise<BackgroundChat[]>): Promise<Result> {
  try {
    if (!isRecitationCommand(transcript)) return { status: "unsupported" };
    const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
    if (binding.status !== "bound") return binding;
    const pending = await readPending(binding.account);
    if (!binding.current()) return { status: "binding_mismatch" };
    const answer = selectRecitationReply(storage, binding.account, pending);
    const text = answer && cleanSpokenText(answer, Infinity);
    if (!binding.current()) return { status: "binding_mismatch" };
    if (!text) return { status: "recite_empty" };
    if (text.length > 5000) return { status: "reply_too_large" };
    return { status: "recite_complete", text };
  } catch { return { status: "storage_failed" }; }
}
