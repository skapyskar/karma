import { parseRoutineDeviceAction, type RoutineDeviceAction } from "./routineDeviceAction";

export type FocusCompletionEvidence = { sessionId: string; endedAt: number };
export type FocusWaitStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST = /^[a-zA-Z0-9_-]{8,100}$/;
const WAIT_PREFIX = "karma:assistant:focus-wait:v1:";
const DONE_PREFIX = "karma:assistant:focus-ended:v1:";
const safePart = (value: string) => encodeURIComponent(value);

export type PendingFocusWait = { userId: string; requestId: string; action: RoutineDeviceAction };

export function validFocusCompletionEvidence(value: unknown, now = Date.now()): value is FocusCompletionEvidence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return typeof event.sessionId === "string" && UUID.test(event.sessionId) &&
    Number.isSafeInteger(event.endedAt) && Number(event.endedAt) > 0 && Number(event.endedAt) <= now;
}

export function rememberFocusWait(storage: FocusWaitStorage, userId: string, requestId: string, action: RoutineDeviceAction): boolean {
  if (!userId || !REQUEST.test(requestId) || action.capabilityId !== "focus.wait_for_completion" ||
      typeof action.input.sessionId !== "string" || !UUID.test(action.input.sessionId)) return false;
  const key = `${WAIT_PREFIX}${safePart(userId)}:${safePart(requestId)}:${safePart(action.actionId)}`;
  const value = JSON.stringify({ userId, requestId, action });
  try {
    const saved = storage.getItem(key);
    if (saved !== null && saved !== value) return false;
    storage.setItem(key, value);
    return storage.getItem(key) === value;
  } catch { return false; }
}

export function pendingFocusWaits(storage: FocusWaitStorage, userId: string): PendingFocusWait[] {
  if (!userId) return [];
  const prefix = `${WAIT_PREFIX}${safePart(userId)}:`;
  const out: PendingFocusWait[] = [];
  try {
    for (let index = 0; index < storage.length && out.length < 64; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const value = JSON.parse(raw) as Record<string, unknown>;
        const action = parseRoutineDeviceAction(value.action);
        if (value.userId === userId && typeof value.requestId === "string" && REQUEST.test(value.requestId) &&
            action?.capabilityId === "focus.wait_for_completion") {
          out.push({ userId, requestId: value.requestId, action });
        }
      } catch { /* An invalid record is ignored and never dispatched. */ }
    }
  } catch { return []; }
  return out;
}

export function rememberFocusCompletion(storage: FocusWaitStorage, userId: string, evidence: FocusCompletionEvidence): boolean {
  if (!userId || !validFocusCompletionEvidence(evidence)) return false;
  const key = `${DONE_PREFIX}${safePart(userId)}:${safePart(evidence.sessionId)}`;
  const value = JSON.stringify(evidence);
  try {
    storage.setItem(key, value);
    return storage.getItem(key) === value;
  } catch { return false; }
}

export function readFocusCompletion(storage: FocusWaitStorage, userId: string, sessionId: string): FocusCompletionEvidence | null {
  if (!userId || !UUID.test(sessionId)) return null;
  try {
    const raw = storage.getItem(`${DONE_PREFIX}${safePart(userId)}:${safePart(sessionId)}`);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return validFocusCompletionEvidence(value) && value.sessionId === sessionId ? value : null;
  } catch { return null; }
}

export function forgetFocusWait(storage: FocusWaitStorage, userId: string, requestId: string, actionId: string): void {
  if (!userId || !REQUEST.test(requestId) || !UUID.test(actionId)) return;
  try { storage.removeItem(`${WAIT_PREFIX}${safePart(userId)}:${safePart(requestId)}:${safePart(actionId)}`); } catch { /* Storage cleanup is best effort after a confirmed terminal receipt. */ }
}

export function forgetFocusCompletion(storage: FocusWaitStorage, userId: string, sessionId: string): void {
  if (!userId || !UUID.test(sessionId)) return;
  try { storage.removeItem(`${DONE_PREFIX}${safePart(userId)}:${safePart(sessionId)}`); } catch { /* Storage cleanup is best effort. */ }
}
