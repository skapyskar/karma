import { ASSISTANT_ADMISSION_MS } from "./requestDeadline";
import { conversationContextDomains } from "./contextPolicy";
import { assistantRequestNeedsTaskState, flushTaskStateBeforeOnlinePlanning, taskSyncBlocksOnlinePlanning, waitForSyncOrAbort } from "./effectiveState";
import type { ValidatedAssistantRequest } from "./requestValidation";

type SyncSnapshot = { pendingCount: number; conflicts: number | readonly unknown[] };
export interface OnlineTurnInput {
  userId: string;
  requestId: string;
  message: string;
  sourceLanguageCode?: string;
  history: ValidatedAssistantRequest["history"];
  /** Server-advertised planner mode, used only to make the client sync gate conservative. */
  v2PlannerEnabled?: boolean;
  conversationId?: string;
  clarificationId?: string;
  attachment?: ValidatedAssistantRequest["attachment"];
  screen: string;
  selectedTaskId?: string;
  availableFrom: string;
  availableUntil: string;
  signal: AbortSignal;
}
interface OnlineTurnAdapters<T extends SyncSnapshot> {
  activeAccount: () => string | null;
  activeEpoch?: () => number;
  /** Optional authenticated GET of current server rollout; never a mode setter. */
  readPlannerMode?: () => Promise<boolean | undefined>;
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
  pendingSyncCount: number | undefined, now: Date, timeZone: string, taskStateChecked = false) {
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
    availability: availabilityWindows[0], availabilityWindows, timeZone, pendingSyncCount,
    ...(taskStateChecked && { taskStateChecked: true }) };
}

/** Shared online transport. Never retries a possibly executed turn. UI owns cancellation and receipt recovery. */
export async function sendOnlineAssistantRequest<T extends SyncSnapshot>(input: OnlineTurnInput,
  adapters: OnlineTurnAdapters<T>): Promise<OnlineTurnResult> {
  const { signal, userId } = input;
  signal.throwIfAborted();
  const uid = adapters.activeAccount();
  const epoch = adapters.activeEpoch?.();
  const accountChanged = () => adapters.activeAccount() !== uid || (uid !== null && uid !== userId) ||
    (epoch !== undefined && adapters.activeEpoch?.() !== epoch);
  const accountBlocked = (): OnlineTurnResult => ({ kind: "blocked",
    message: "The active account changed. Sign in again before sending this request." });
  if (accountChanged()) return accountBlocked();
  // V2 interprets scope in the planner. Do not use an English-centric
  // classification to skip its account-local outbox check. Legacy retains
  // its existing narrow task/schedule gate. A non-initialized offline account
  // cannot attest freshness; server V2 task operations must fail closed.
  const conservative = input.v2PlannerEnabled !== false;
  let requireV2 = input.v2PlannerEnabled === true;
  const needsTaskState = conservative || assistantRequestNeedsTaskState(conversationContextDomains(input.history, input.message));
  let pendingSyncCount = conservative ? undefined : 0;
  let taskStateChecked = false;
  const checkedSnapshot = (snapshot: T): T => {
    if (conservative && (!Number.isSafeInteger(snapshot.pendingCount) || snapshot.pendingCount < 0 ||
        !(Array.isArray(snapshot.conflicts) || typeof snapshot.conflicts === "number" &&
          Number.isSafeInteger(snapshot.conflicts) && snapshot.conflicts >= 0))) {
      throw new Error("Task sync state is unavailable.");
    }
    return snapshot;
  };
  const conflictCount = (snapshot: T) => typeof snapshot.conflicts === "number" ? snapshot.conflicts : snapshot.conflicts.length;
  if (uid && conservative) {
    try {
      const read = async () => checkedSnapshot(await waitForSyncOrAbort(adapters.readSync(uid), signal));
      const first = await read();
      signal.throwIfAborted();
      if (accountChanged()) return accountBlocked();
      // Conflicts require explicit resolution: do not suppress the online
      // sync-inspection/resolution route by stopping the conversation here.
      if (first.pendingCount > 0 && conflictCount(first) === 0) {
        try { await waitForSyncOrAbort(adapters.synchronize(uid), signal); }
        catch (error) { if (signal.aborted) throw error; }
      }
      signal.throwIfAborted();
      if (accountChanged()) return accountBlocked();
      // Fresh proof of the locally observed state, clean or dirty. The server
      // gates only plans requiring task state, not unrelated questions.
      const latest = await read();
      signal.throwIfAborted();
      if (accountChanged()) return accountBlocked();
      pendingSyncCount = Math.max(latest.pendingCount, conflictCount(latest));
      taskStateChecked = true;
    } catch (error) {
      if (signal.aborted) throw error;
      if (accountChanged()) return accountBlocked();
      // Unknown is not zero. The server can answer unrelated questions but
      // cannot admit a task-state plan on a missing attestation.
      pendingSyncCount = undefined;
      taskStateChecked = false;
    }
  } else if (uid && needsTaskState) {
    try {
      // Keep the two existing checks: initial flush and a fresh gate immediately before dispatch.
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        if (accountChanged()) return accountBlocked();
        const status = await flushTaskStateBeforeOnlinePlanning(async () => checkedSnapshot(await adapters.readSync(uid)),
          () => {
            signal.throwIfAborted();
            if (accountChanged()) throw new Error("Account changed during task sync");
            return adapters.synchronize(uid).then(checkedSnapshot);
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
      taskStateChecked = true;
    } catch (error) {
      if (signal.aborted) throw error;
      if (accountChanged()) return accountBlocked();
      return { kind: "blocked", message: "I couldn’t sync your latest task changes, so I haven’t planned or changed anything. Check your connection and sync status, then try again." };
    }
  }
  if (input.v2PlannerEnabled === undefined && (!taskStateChecked || pendingSyncCount !== 0)) {
    // Unknown rollout must not rely on V2's server-side task-state guard:
    // the connected server might still be legacy. Refresh the authenticated
    // flag only when needed. Never infer safe scope from request wording.
    let verifiedV2 = false;
    try {
      if (adapters.readPlannerMode) {
        signal.throwIfAborted();
        if (accountChanged()) return accountBlocked();
        verifiedV2 = await waitForSyncOrAbort(adapters.readPlannerMode(), signal) === true;
      }
    } catch (error) { if (signal.aborted) throw error; }
    signal.throwIfAborted();
    if (accountChanged()) return accountBlocked();
    if (!verifiedV2) return { kind: "blocked",
      message: "I couldn’t verify a clean task sync or the current online planner. No assistant request was sent. Check sync and Assistant settings, then try again." };
    requireV2 = true;
  }
  const scene = buildOnlineScene(input, pendingSyncCount, adapters.now?.() ?? new Date(),
    adapters.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone, taskStateChecked);
  const body = JSON.stringify({ message: input.message, requestId: input.requestId, startBefore: Date.now() + ASSISTANT_ADMISSION_MS,
    // Refusal-only assertion: a stale rollout flag may not fall back to
    // legacy execution when the server has disabled V2.
    ...(requireV2 && { requireV2: true }),
    ...(input.conversationId && { conversationId: input.conversationId }),
    ...(input.conversationId && input.clarificationId && { clarificationId: input.clarificationId }),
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
