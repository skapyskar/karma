import { calendarDateKeyInTimeZone, calendarDaysBetween } from "../dates";
import type { UpdateTaskInput } from "../services/taskService";

type Target = { type: string; isCompleted: boolean; templateId?: string | null };
type Outcome = { valid: true; input: UpdateTaskInput } | { valid: false; error: string };

type TimedScheduleFields = {
  type?: unknown; scheduledDate?: unknown; plannedDate?: unknown; repeatDays?: unknown;
  plannedStartTime?: unknown; plannedEndTime?: unknown; timeZone?: unknown;
};

/** A missing date is derivable only from an explicit, ordered, one-local-day pair. */
export function deriveBacklogTimedScheduleDate(input: TimedScheduleFields): string | null {
  if (input.type !== undefined || input.scheduledDate !== undefined ||
      input.plannedDate !== undefined || input.repeatDays !== undefined) return null;
  const explicitTimestamp = (value: unknown): Date | null => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
    try { calendarDaysBetween(value.slice(0, 10), value.slice(0, 10)); }
    catch { return null; }
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant : null;
  };
  const start = explicitTimestamp(input.plannedStartTime);
  const end = explicitTimestamp(input.plannedEndTime);
  const zone = input.timeZone ?? "UTC";
  if (!start || !end || start >= end || typeof zone !== "string") return null;
  try {
    const day = calendarDateKeyInTimeZone(start, zone);
    return calendarDateKeyInTimeZone(end, zone) === day ? day : null;
  } catch { return null; }
}

/**
 * The app's existing Dump scheduling action moves a backlog task into
 * Today's Ops (DAILY). A registered assistant update can express that same
 * operation via a concrete scheduledDate without restating the destination.
 * A complete timestamp pair on one local day can supply an omitted date.
 * This transformation must be applied at preview creation, not on approval:
 * the confirmed, version-bound preview must include every actual field change.
 */
export function canonicalizeAssistantTaskScheduleUpdate(target: Target, input: UpdateTaskInput): Outcome {
  if (target.type !== "BACKLOG" || input.type !== undefined) return { valid: true, input };
  // An explicit clear, tentative planned date or recurrence must never be
  // reinterpreted as a one-off scheduling request.
  if (input.scheduledDate === undefined && input.plannedDate === undefined &&
      input.repeatDays === undefined && input.plannedStartTime && input.plannedEndTime) {
    const day = deriveBacklogTimedScheduleDate(input);
    if (!day) return { valid: false, error: "Choose a valid start and end time on one local calendar day or specify the scheduled date before scheduling." };
    input = { ...input, scheduledDate: day };
  }
  if (!input.scheduledDate) return { valid: true, input };
  if (target.isCompleted || target.templateId) return { valid: false, error: "The selected task cannot be scheduled as a new one-off task. Review its status first." };
  if (input.repeatDays) return { valid: false, error: "Choose whether to schedule this task once or convert it to a recurring habit." };
  const zone = input.timeZone ?? "UTC";
  const calendarKey = (value: string | Date | null): string | null => {
    try {
      if (!value) return null;
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        calendarDaysBetween(value, value);
        return value;
      }
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? calendarDateKeyInTimeZone(date, zone) : null;
    } catch { return null; }
  };
  const day = calendarKey(input.scheduledDate);
  if (!day || input.plannedDate !== undefined && calendarKey(input.plannedDate) !== day ||
      input.plannedStartTime && calendarKey(input.plannedStartTime) !== day) {
    return { valid: false, error: "The task's scheduled date and time disagree. Choose one calendar day before scheduling." };
  }
  const start = input.plannedStartTime, end = input.plannedEndTime;
  if (Boolean(start) !== Boolean(end) || start && end &&
      (!Number.isFinite(new Date(start).getTime()) || !Number.isFinite(new Date(end).getTime()) || new Date(start) >= new Date(end))) {
    return { valid: false, error: "Choose a valid start and end time together." };
  }
  return { valid: true, input: { ...input, type: "DAILY" } };
}
