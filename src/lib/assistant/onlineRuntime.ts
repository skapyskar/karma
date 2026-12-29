import { ASSISTANT_ADMISSION_MS } from "./requestDeadline";
import { conversationContextDomains } from "./contextPolicy";
import { assistantRequestNeedsTaskState, flushTaskStateBeforeOnlinePlanning, taskSyncBlocksOnlinePlanning } from "./effectiveState";
import type { ValidatedAssistantRequest } from "./requestValidation";

type SyncSnapshot = { pendingCount: number; conflicts: number | readonly unknown[] };
export interface OnlineTurnInput {
  userId: string;
  requestId: string;
  message: string;
  sourceLanguageCode?: string;
  history: ValidatedAssistantRequest["history"];
  attachment?: ValidatedAssistantRequest["attachment"];
  screen: string;
  selectedTaskId?: string;
  availableFrom: string;
  availableUntil: string;
  signal: AbortSignal;
}
interface OnlineTurnAdapters<T extends SyncSnapshot> {
  activeAccount: () => string | null;
  readSync: (userId: string) => Promise<T>;
  synchronize: (userId: string) => Promise<T>;
  onDispatch: () => void;
  request?: typeof fetch;
  now?: () => Date;
  timeZone?: () => string;
}
type OnlineTurnResult = { kind: "blocked"; message: string } |
  { kind: "response"; response: Response; data: unknown };

/** Construct all scene timestamps from one clock reading; overnight windows end on the next day. */
export function buildOnlineScene(input: Pick<OnlineTurnInput, "screen" | "selectedTaskId" | "availableFrom" | "availableUntil">,
  pendingSyncCount: number, now: Date, timeZone: string) {
  const availabilityWindows = Array.from({ length: 14 }, (_, offset) => {
    const start = new Date(now);
    start.setDate(start.getDate() + offset);
    const [startHour, startMinute] = input.availableFrom.split(":").map(Number);
    start.setHours(startHour, startMinute, 0, 0);
    const end = new Date(start);
    const [endHour, endMinute] = input.availableUntil.split(":").map(Number);
    end.setHours(endHour, endMinute, 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);
    return { start: start.toISOString(), end: end.toISOString() };
  });
  return { screen: input.screen, selectedTaskId: input.selectedTaskId, activeDate: now.toISOString(),
    availability: availabilityWindows[0], availabilityWindows, timeZone, pendingSyncCount };
}

/** Shared online transport. Never retries a possibly executed turn. UI owns cancellation and receipt recovery. */
export async function sendOnlineAssistantRequest<T extends SyncSnapshot>(input: OnlineTurnInput,
  adapters: OnlineTurnAdapters<T>): Promise<OnlineTurnResult> {
  const { signal, userId } = input;
  signal.throwIfAborted();
  const uid = adapters.activeAccount();
  const accountChanged = () => adapters.activeAccount() !== uid || (uid !== null && uid !== userId);
  const accountBlocked = (): OnlineTurnResult => ({ kind: "blocked",
    message: "The active account changed. Sign in again before sending this request." });
  if (accountChanged()) return accountBlocked();
  const domains = conversationContextDomains(input.history, input.message);
  let pendingSyncCount = 0;
  if (uid && assistantRequestNeedsTaskState(domains)) {
    try {
      // Keep the two existing checks: initial flush and a fresh gate immediately before dispatch.
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        if (accountChanged()) return accountBlocked();
        const status = await flushTaskStateBeforeOnlinePlanning(() => adapters.readSync(uid),
          () => {
            signal.throwIfAborted();
            if (accountChanged()) throw new Error("Account changed during task sync");
            return adapters.synchronize(uid);
          }, signal);
        signal.throwIfAborted();
        if (accountChanged()) return accountBlocked();
        if (taskSyncBlocksOnlinePlanning(status)) {
          const conflicts = typeof status.conflicts === "number" ? status.conflicts : status.conflicts.length;
          return { kind: "blocked", message: conflicts > 0
            ? `Your task changes still have ${conflicts} sync conflict${conflicts === 1 ? "" : "s"}. I haven’t planned or changed anything; resolve the conflict and try again.`
            : "Your task changes are still waiting to sync. I haven’t planned or changed anything; try again when sync finishes." };
        }
        pendingSyncCount = status.pendingCount;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (accountChanged()) return accountBlocked();
      return { kind: "blocked", message: "I couldn’t sync your latest task changes, so I haven’t planned or changed anything. Check your connection and sync status, then try again." };
    }
  }
  const scene = buildOnlineScene(input, pendingSyncCount, adapters.now?.() ?? new Date(),
    adapters.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const body = JSON.stringify({ message: input.message, requestId: input.requestId, startBefore: Date.now() + ASSISTANT_ADMISSION_MS,
    ...(input.sourceLanguageCode && { sourceLanguageCode: input.sourceLanguageCode }),
    ...(input.attachment && { attachment: { name: input.attachment.name, text: input.attachment.text } }), scene, history: input.history });
  signal.throwIfAborted();
  if (accountChanged()) return accountBlocked();
  adapters.onDispatch();
  const response = await (adapters.request ?? fetch)("/api/assistant/chat", {
    signal, method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body,
  });
  const data: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (accountChanged()) throw new Error("Account changed after online dispatch");
  return { kind: "response", response, data };
}
