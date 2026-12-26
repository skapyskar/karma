import { makeBackgroundChat, type BackgroundChat, type SaveBackgroundResult } from "./backgroundChatJournal";
import { bindWorkerSnapshot, type CachedSnapshot, type WorkerBindingFailure } from "./workerReadiness";

type Result = WorkerBindingFailure | { status: SaveBackgroundResult | "reply_too_large" } | { status: "read_complete"; text: string };
/** Save only a native-verified text answer, not a provider-supplied action or approval. */
export async function saveWorkerText(scope: string, transcript: string, turnId: string, answer: string,
  storage: Pick<Storage, "getItem">, readSnapshot: (account: string) => Promise<CachedSnapshot>,
  authorization: { account: string; current: () => boolean },
  save: (account: string, current: () => boolean, chat: BackgroundChat) => Promise<SaveBackgroundResult>): Promise<Result> {
  try {
    if (!authorization.current()) return { status: "binding_mismatch" };
    const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
    if (binding.status !== "bound") return binding;
    const current = () => binding.account === authorization.account && binding.current() && authorization.current();
    if (!current()) return { status: "binding_mismatch" };
    const chat = makeBackgroundChat(turnId, transcript, answer);
    if (!chat) return { status: "reply_too_large" };
    const result = await save(binding.account, current, chat);
    if (!current()) return { status: "binding_mismatch" };
    return result === "saved" ? { status: "read_complete", text: answer } : { status: result };
  } catch { return { status: "storage_failed" }; }
}
