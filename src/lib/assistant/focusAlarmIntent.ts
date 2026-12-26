import type { FocusSessionSnapshot } from "./focusSession";

const TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type FocusAlarmIntent = { token: string; deadline: number; persistent: boolean; routine: boolean };
export type FocusCueTransition = { kind: "set-focus-cue"; enabled: boolean; mode: "persistent" } |
  { kind: "set-focus-cue"; enabled: true; mode: "routine"; expectedDeadline: number };
export type FocusAlarmOutcome = "SCHEDULED" | "CANCELLED" | "STALE" | "UNCERTAIN";
/** Adapter must bind every operation to the same captured native account/session
 * scope. A reservation is exclusive until finalized or lifecycle-reconciled. */
export interface FocusAlarmPort {
  reserve(): Promise<string | null>;
  finish(token: string, deadline: number): Promise<FocusAlarmOutcome>;
  repair(token: string, deadline: number): Promise<FocusAlarmOutcome>;
}
export function validFocusAlarmToken(value: unknown): value is string { return typeof value === "string" && TOKEN.test(value); }
export function decodeFocusAlarmIntent(value: unknown): FocusAlarmIntent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v=value as Record<string,unknown>;
  if (!validFocusAlarmToken(v.token) || typeof v.deadline!=="number" || !Number.isSafeInteger(v.deadline) || v.deadline<0 ||
      typeof v.persistent!=="boolean" || typeof v.routine!=="boolean" || (v.deadline>0 && !v.persistent && !v.routine)) return null;
  return {token:v.token,deadline:v.deadline,persistent:v.persistent,routine:v.routine};
}
/** No asynchronous operation inside the IndexedDB transaction. The exact
 * committed timer and both cue preferences determine the native intent. */
export function makeFocusAlarmIntent(token: string, previous: FocusAlarmIntent | null, before: FocusSessionSnapshot, after: FocusSessionSnapshot,
  command: {kind:string} | FocusCueTransition, now: number): FocusAlarmIntent | null {
  if (!validFocusAlarmToken(token) || !Number.isSafeInteger(now) || now<=0) return null;
  let persistent=previous?.persistent??false, routine=previous?.routine??false;
  if (command.kind==="set-focus-cue") {
    const cue=command as FocusCueTransition;
    if (cue.mode==="persistent" && typeof cue.enabled==="boolean") {persistent=cue.enabled;if(!persistent)routine=false;}
    else if (cue.mode==="routine" && cue.enabled===true && Number.isSafeInteger(cue.expectedDeadline) && before.endsAt===cue.expectedDeadline && cue.expectedDeadline>now) routine=true;
    else return null;
  } else if (["start","start-current","stop","select-duration"].includes(command.kind) || (before.endsAt===null && !before.paused)) routine=false;
  const deadline=(persistent||routine) && after.endsAt!==null && after.endsAt>now ? after.endsAt : 0;
  return {token,deadline,persistent,routine};
}
