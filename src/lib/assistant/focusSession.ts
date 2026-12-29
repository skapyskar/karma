export interface FocusSessionSnapshot {
  durationSeconds: number;
  remainingSeconds: number;
  endsAt: number | null;
  paused: boolean;
  /** Stable across pause/resume/adjust and cleared by stop or completion. */
  sessionId?: string | null;
  /** Present only on an in-memory expired snapshot, derived from endsAt. */
  completedAt?: number | null;
  taskId?: string | null;
  taskTitle?: string | null;
}

const MIN_DURATION = 60;
const MAX_DURATION = 180 * 60;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ASSISTANT_FOCUS_SESSION_PREFIX = "karma-assistant-focus-session-v1";
const ASSISTANT_FOCUS_SESSION_EVENT = "karma:assistant-focus-session-storage";

export function assistantFocusSessionStorageKey(userId: string) {
  if (typeof userId !== "string" || !userId.trim() || userId.length > 128) return null;
  return `${ASSISTANT_FOCUS_SESSION_PREFIX}:${encodeURIComponent(userId)}`;
}

/** Account-scoped desktop assistant timer recovery; mobile continues using its native Focus runtime key. */
export function readAssistantFocusSession(storage: Pick<Storage, "getItem">, userId: string, now = Date.now()) {
  const key = assistantFocusSessionStorageKey(userId);
  if (!key) return null;
  try {
    const raw = storage.getItem(key);
    return raw === null ? null : normalizeFocusSession(JSON.parse(raw), now);
  } catch { return null; }
}

export function readAssistantFocusSessionRaw(storage: Pick<Storage, "getItem">, userId: string) {
  const key = assistantFocusSessionStorageKey(userId);
  if (!key) return "";
  try { return storage.getItem(key) ?? ""; } catch { return ""; }
}

export function subscribeAssistantFocusSession(userId: string, onChange: () => void) {
  const key = assistantFocusSessionStorageKey(userId);
  if (!key || typeof window === "undefined") return () => {};
  const onStorage = (event: Event) => {
    if (event instanceof StorageEvent && event.key !== null && event.key !== key) return;
    onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(ASSISTANT_FOCUS_SESSION_EVENT, onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(ASSISTANT_FOCUS_SESSION_EVENT, onStorage);
  };
}

export function persistAssistantFocusSession(storage: Pick<Storage, "getItem" | "setItem">, userId: string,
  session: FocusSessionSnapshot, now = Date.now()) {
  const key = assistantFocusSessionStorageKey(userId);
  if (!key || !normalizeFocusSession(session, now) || !session.sessionId || !SESSION_ID.test(session.sessionId)) return false;
  try {
    const encoded = JSON.stringify(session);
    if (storage.getItem(key) === encoded) return true;
    storage.setItem(key, encoded);
    const saved = storage.getItem(key) === encoded;
    if (saved && typeof window !== "undefined") window.dispatchEvent(new Event(ASSISTANT_FOCUS_SESSION_EVENT));
    return saved;
  } catch { return false; }
}

export function clearAssistantFocusSession(storage: Pick<Storage, "getItem" | "removeItem">, userId: string) {
  const key = assistantFocusSessionStorageKey(userId);
  if (!key) return false;
  try {
    const existed = storage.getItem(key) !== null;
    storage.removeItem(key);
    if (existed && typeof window !== "undefined") window.dispatchEvent(new Event(ASSISTANT_FOCUS_SESSION_EVENT));
    return true;
  } catch { return false; }
}

export function normalizeFocusSession(value: unknown, now = Date.now()): FocusSessionSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (!Number.isSafeInteger(input.durationSeconds) || !Number.isSafeInteger(input.remainingSeconds) ||
      typeof input.paused !== "boolean" || (input.endsAt !== null && !Number.isSafeInteger(input.endsAt))) return null;
  const durationSeconds = Number(input.durationSeconds);
  const remainingSeconds = Number(input.remainingSeconds);
  const endsAt = input.endsAt === null ? null : Number(input.endsAt);
  if (durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION || remainingSeconds < 0 ||
      remainingSeconds > durationSeconds || (endsAt !== null && input.paused)) return null;
  const taskId = typeof input.taskId === "string" && input.taskId.length > 0 && input.taskId.length <= 128 ? input.taskId : null;
  const taskTitle = typeof input.taskTitle === "string" && input.taskTitle.trim().length > 0 && input.taskTitle.length <= 240
    ? input.taskTitle.trim() : null;
  const sessionId = typeof input.sessionId === "string" && SESSION_ID.test(input.sessionId) ? input.sessionId : null;
  const expired = endsAt !== null && endsAt <= now;
  const session: FocusSessionSnapshot = expired
    ? { durationSeconds, remainingSeconds: 0, endsAt: null, paused: false, ...(sessionId && { sessionId }), completedAt: endsAt }
    : endsAt !== null
    ? { durationSeconds, remainingSeconds: Math.min(remainingSeconds, Math.ceil((endsAt - now) / 1000)), endsAt, paused: false, ...(sessionId && { sessionId }) }
    : { durationSeconds, remainingSeconds, endsAt: null, paused: input.paused, ...(sessionId && { sessionId }) };
  if (taskId) session.taskId = taskId;
  if (taskTitle) session.taskTitle = taskTitle;
  return session;
}

export function remainingFocusSeconds(session: FocusSessionSnapshot, now = Date.now()) {
  if (session.endsAt === null) return session.remainingSeconds;
  return Math.max(0, Math.min(session.durationSeconds, Math.ceil((session.endsAt - now) / 1000)));
}

export function adjustFocusSession(session: FocusSessionSnapshot, seconds: number, now = Date.now()): FocusSessionSnapshot | null {
  if (!Number.isSafeInteger(seconds) || seconds === 0 || (session.endsAt === null && !session.paused)) return null;
  const durationSeconds = Math.max(MIN_DURATION, Math.min(MAX_DURATION, session.durationSeconds + seconds));
  const appliedDelta = durationSeconds - session.durationSeconds;
  if (!appliedDelta) return null;
  const remainingSeconds = Math.max(0, Math.min(durationSeconds, remainingFocusSeconds(session, now) + appliedDelta));
  const active = session.endsAt !== null && remainingSeconds > 0;
  return { ...session, durationSeconds, remainingSeconds, endsAt: active ? now + remainingSeconds * 1000 : null,
    paused: !active && session.paused && remainingSeconds > 0 };
}

/** Distinguish a live session from an elapsed deadline without discarding a paused timer. */
export function focusStartBlock(session: FocusSessionSnapshot, requestedDuration: number, now = Date.now()): "running" | "paused" | "invalid-duration" | null {
  if (!Number.isSafeInteger(requestedDuration) || requestedDuration < MIN_DURATION || requestedDuration > MAX_DURATION) return "invalid-duration";
  if (session.endsAt !== null && session.endsAt > now) return "running";
  if (session.paused && session.remainingSeconds > 0) return "paused";
  return null;
}

/** Persist the exact reviewed unlinked timer before returning start evidence.
 * The caller still owns its account/session checks and mounted UI updates. */
export function persistReviewedFocusStart(storage:Pick<Storage,"getItem"|"setItem">, key:string, current:FocusSessionSnapshot, minutes:number, now=Date.now()):FocusSessionSnapshot|null {
  const duration=minutes*60;
  if(focusStartBlock(current,duration,now) || !Number.isSafeInteger(now) || now<=0) return null;
  try {
    const raw=storage.getItem(key), previous=raw ? normalizeFocusSession(JSON.parse(raw),now) : null;
    if(raw && !previous || previous && focusStartBlock(previous,duration,now)) return null;
    const next={durationSeconds:duration,remainingSeconds:duration,endsAt:now+duration*1000,paused:false,sessionId:crypto.randomUUID(),taskId:null,taskTitle:null};
    const encoded=JSON.stringify(next);
    storage.setItem(key,encoded);
    return storage.getItem(key)===encoded ? next : null;
  } catch {return null;}
}
