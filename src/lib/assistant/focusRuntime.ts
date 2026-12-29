import { adjustFocusSession, normalizeFocusSession, remainingFocusSeconds, type FocusSessionSnapshot } from "./focusSession";
import type { FocusDeviceSnapshot } from "./focusCommands";

export const FOCUS_SESSION_KEY = "karma-focus-session-v1";
type FocusStorage = Pick<Storage, "getItem" | "setItem">;
export type FocusTransition =
  | { kind: "start"; minutes: number; taskId?: string | null; taskTitle?: string | null }
  | { kind: "adjust"; seconds: number }
  | { kind: "select-task"; taskId: string | null; taskTitle: string | null }
  | { kind: "select-duration"; minutes: number }
  | { kind: "pause" } | { kind: "resume" } | { kind: "stop" } | { kind: "status" } | { kind: "start-current" };
export type FocusTransitionResult = { ok: true; session: FocusSessionSnapshot; state: FocusDeviceSnapshot; appliedSeconds?: number; previousDurationSeconds?: number }
  | { ok: false; reason: "running" | "paused" | "invalid-duration" | "invalid-state" | "storage-unverified" };
export const idleFocus = (): FocusSessionSnapshot => ({ durationSeconds: 1500, remainingSeconds: 1500, endsAt: null, paused: false });
const newFocusSessionId = () => crypto.randomUUID();

/** Only absence, not corrupt or inaccessible storage, creates an idle session. */
export function readFocusRuntime(storage: FocusStorage, key = FOCUS_SESSION_KEY, now = Date.now()): FocusSessionSnapshot | null {
  try {
    const raw = storage.getItem(key);
    return raw === null ? idleFocus() : normalizeFocusSession(JSON.parse(raw), now);
  } catch { return null; }
}
export function focusRuntimeSnapshot(session: FocusSessionSnapshot, now = Date.now()): FocusDeviceSnapshot {
  const remainingSeconds = remainingFocusSeconds(session, now);
  return { state: remainingSeconds === 0 ? "complete" : session.endsAt !== null ? "running" : session.paused ? "paused" : "idle",
    remainingSeconds, durationSeconds: session.durationSeconds, taskId: session.taskId ?? null, taskTitle: session.taskTitle ?? null,
    sessionId: session.sessionId ?? null };
}

/** Synchronous storage-first transition, callable without React or DOM events.
 * This port is only serialized within one JS runtime. Do not expose mutations to
 * a second WebView until the storage authority provides cross-runtime fencing. */
export function executeFocusTransition(storage: FocusStorage, command: FocusTransition, now = Date.now(), key = FOCUS_SESSION_KEY): FocusTransitionResult {
  if (!Number.isSafeInteger(now) || now <= 0) return { ok: false, reason: "invalid-state" };
  const current = readFocusRuntime(storage, key, now);
  if (!current) return { ok: false, reason: "storage-unverified" };
  let next: FocusSessionSnapshot = current;
  const running = current.endsAt !== null;
  const remaining = remainingFocusSeconds(current, now);
  let appliedSeconds: number | undefined;
  if (command.kind === "status") return { ok: true, session: current, state: focusRuntimeSnapshot(current, now) };
  if (command.kind === "start" || command.kind === "select-duration" || command.kind === "start-current") {
    const duration = command.kind === "start-current" ? current.durationSeconds : command.minutes * 60;
    if (!Number.isSafeInteger(duration) || (command.kind !== "start-current" && !Number.isSafeInteger(command.minutes)) || duration < 60 || duration > 10800) return { ok: false, reason: "invalid-duration" };
    if (running) return { ok: false, reason: "running" };
    if (command.kind !== "select-duration" && current.paused && remaining > 0) return { ok: false, reason: "paused" };
    next = { ...current, durationSeconds: duration, remainingSeconds: duration, paused: false,
      endsAt: command.kind !== "select-duration" ? now + duration * 1000 : null };
    if (command.kind === "start") {
      if (command.taskId !== undefined) next.taskId = command.taskId;
      if (command.taskTitle !== undefined) next.taskTitle = command.taskTitle;
    }
    if (command.kind !== "select-duration") next.sessionId = newFocusSessionId();
  } else if (command.kind === "pause") {
    if (!running || remaining === 0) return { ok: false, reason: "invalid-state" };
    next = { ...current, remainingSeconds: remaining, endsAt: null, paused: true };
  } else if (command.kind === "resume") {
    if (running || !current.paused || remaining === 0) return { ok: false, reason: "invalid-state" };
    next = { ...current, remainingSeconds: remaining, endsAt: now + remaining * 1000, paused: false };
  } else if (command.kind === "stop") {
    next = { ...current, remainingSeconds: current.durationSeconds, endsAt: null, paused: false, sessionId: null };
  } else if (command.kind === "adjust") {
    const adjusted = adjustFocusSession(current, command.seconds, now);
    if (!adjusted) return { ok: false, reason: "invalid-state" };
    next = adjusted; appliedSeconds = next.durationSeconds - current.durationSeconds;
  } else if (command.kind === "select-task") {
    if (running) return { ok: false, reason: "running" };
    next = { ...current, taskId: command.taskId, taskTitle: command.taskTitle };
  } else return { ok: false, reason: "invalid-state" };
  if ((command.kind === "start" || command.kind === "select-task") &&
      ((next.taskId != null && (typeof next.taskId !== "string" || !next.taskId.length || next.taskId.length > 128)) ||
       (next.taskTitle != null && (typeof next.taskTitle !== "string" || !next.taskTitle.trim() || next.taskTitle.length > 240)))) return { ok: false, reason: "invalid-state" };
  if (!normalizeFocusSession(next, now)) return { ok: false, reason: "invalid-state" };
  try {
    const encoded = JSON.stringify(next);
    storage.setItem(key, encoded);
    if (storage.getItem(key) !== encoded) return { ok: false, reason: "storage-unverified" };
    return { ok: true, session: next, state: focusRuntimeSnapshot(next, now),
      ...(appliedSeconds !== undefined ? { appliedSeconds, previousDurationSeconds: current.durationSeconds } : {}) };
  } catch { return { ok: false, reason: "storage-unverified" }; }
}
