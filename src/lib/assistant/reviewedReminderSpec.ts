import { reviewedBatchTitleOK } from "./compoundEdit";
import { validOffsetDateTime } from "./reminderPolicy";

export type ReviewedReminder = { title: string; scheduledAt: string; timeZone: "UTC" };
/** Absolute one-time UTC time; no relative-time recalculation at confirmation or dispatch. */
export function parseReviewedReminder(text: string): ReviewedReminder | null {
  const m = text.match(/^save reminder (.+) at (\d{4}-\d{2}-\d{2}) ([01]\d|2[0-3])([0-5]\d) UTC$/i);
  if (!m || !reviewedBatchTitleOK(m[1]) || /\b(?:remind|reminder|at|every|repeat|daily|weekly)\b/i.test(m[1])) return null;
  const scheduledAt = `${m[2]}T${m[3]}:${m[4]}:00.000Z`;
  if (!validOffsetDateTime(scheduledAt)) return null;
  return { title: m[1], scheduledAt, timeZone: "UTC" };
}
export function reviewedReminderSuffix(spec: ReviewedReminder): string {
  return ` and then save reminder ${spec.title} at ${spec.scheduledAt.slice(0,10)} ${spec.scheduledAt.slice(11,13)}${spec.scheduledAt.slice(14,16)} UTC`;
}
export function validReviewedReminder(raw: unknown): raw is ReviewedReminder {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  if (Object.keys(p).sort().join(",") !== "scheduledAt,timeZone,title" || typeof p.title !== "string" || typeof p.scheduledAt !== "string" || p.timeZone !== "UTC") return false;
  const parsed = parseReviewedReminder(reviewedReminderSuffix(p as ReviewedReminder).slice(" and then ".length));
  return !!parsed && parsed.title === p.title && parsed.scheduledAt === p.scheduledAt;
}
