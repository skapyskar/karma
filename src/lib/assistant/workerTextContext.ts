import { BACKGROUND_TEXT_DISCLOSURE, validBackgroundTextHistory, type BackgroundTextTurn } from "./backgroundTextHistory";
import type { BackgroundChat } from "./backgroundChatJournal";
import { bindWorkerSnapshot, type CachedSnapshot, type WorkerBindingFailure } from "./workerReadiness";
const ASK = /^ask\s+(?:online\s+)?(?:ai|a\s+i)(?:\s*[:,-]\s*|\s+)([\s\S]+)$/i;
const FOLLOW = /^follow[\s-]+up(?:\s*[:,-]\s*|\s+)([\s\S]+)$/i;
const WINDOW_MS = 15 * 60_000;
type Reader = Pick<Storage, "getItem">;

/** No transcript copy or new retention. Imported chats supersede pending copies. */
export function latestTextContext(storage: Reader, account: string, pending: readonly BackgroundChat[], now = Date.now()): BackgroundTextTurn[] {
  const raw: unknown = JSON.parse(storage.getItem(`karma-assistant-sessions-${account}`) ?? "[]");
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Invalid saved chats");
  const ids = new Set(raw.flatMap(chat => typeof chat?.id === "string" ? [chat.id] : []));
  const candidates: Array<{ at: number; history: BackgroundTextTurn[] }> = [];
  for (const chat of [...raw, ...pending.filter(chat => !ids.has(chat.id))]) {
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length !== 2) continue;
    const [user, assistant] = chat.messages;
    if (user?.role !== "user" || typeof user.text !== "string" || assistant?.role !== "assistant" || typeof assistant.text !== "string") continue;
    const question = ASK.exec(user.text.trim())?.[1]?.trim();
    if (!question || !assistant.text.endsWith(BACKGROUND_TEXT_DISCLOSURE)) continue;
    const history: BackgroundTextTurn[] = [{ role: "user", content: FOLLOW.exec(question)?.[1]?.trim() || question }, { role: "assistant", content: assistant.text }];
    const at = Date.parse(chat.updatedAt);
    if (validBackgroundTextHistory(history) && Number.isFinite(at) && at <= now && now - at <= WINDOW_MS) candidates.push({ at, history });
  }
  candidates.sort((a, b) => b.at - a.at);
  if (!candidates.length || candidates[0].at === candidates[1]?.at) return [];
  return candidates[0].history;
}
export async function bindWorkerTextContext(scope: string, storage: Reader, readSnapshot: (account: string) => Promise<CachedSnapshot>,
  readPending: (account: string) => Promise<BackgroundChat[]>): Promise<WorkerBindingFailure | { status: "bound"; account: string; nonce: string; text: string }> {
  try {
    const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
    if (binding.status !== "bound") return binding;
    const pending = await readPending(binding.account);
    if (!binding.current()) return { status: "binding_mismatch" };
    const history = latestTextContext(storage, binding.account, pending);
    if (!binding.current()) return { status: "binding_mismatch" };
    return { status: "bound", account: binding.account, nonce: binding.nonce, text: JSON.stringify(history) };
  } catch { return { status: "storage_failed" }; }
}
