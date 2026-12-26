export interface FocusSessionSnapshot {
  durationSeconds: number;
  remainingSeconds: number;
  endsAt: number | null;
  paused: boolean;
  taskId?: string | null;
  taskTitle?: string | null;
}

const MIN_DURATION = 60;
const MAX_DURATION = 180 * 60;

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
  const expired = endsAt !== null && endsAt <= now;
  const session: FocusSessionSnapshot = expired
    ? { durationSeconds, remainingSeconds: 0, endsAt: null, paused: false }
    : endsAt !== null
    ? { durationSeconds, remainingSeconds: Math.min(remainingSeconds, Math.ceil((endsAt - now) / 1000)), endsAt, paused: false }
    : { durationSeconds, remainingSeconds, endsAt: null, paused: input.paused };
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
    const next={durationSeconds:duration,remainingSeconds:duration,endsAt:now+duration*1000,paused:false,taskId:null,taskTitle:null};
    const encoded=JSON.stringify(next);
    storage.setItem(key,encoded);
    return storage.getItem(key)===encoded ? next : null;
  } catch {return null;}
}
