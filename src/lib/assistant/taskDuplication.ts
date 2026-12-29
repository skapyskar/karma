import type { CreateTaskInput } from "../services/taskService";
import { calendarDaysBetween } from "../dates";
import { localDateKey } from "./bulkTaskMove";
import { copyTaskText, prepareTaskPaste, type TaskCopySource } from "../taskClipboard";

type CopySource = TaskCopySource & { version: number };

export function normalizedCopyTitle(title: string) {
  return title.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/** Explicit, bounded admission for copying a named task into Dump. This is
 * independent of model-selected domains and does not authorize scheduled copies. */
export function explicitBacklogCopyTitle(clause: string): string | null {
  const text = clause.trim();
  if (/\b(?:if|unless|when|after|before|do not|don't|never|instead of|and|then|also|but|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(text)) return null;
  const english = /^(?:please\s+)?(?:copy|duplicate)\s+(?:(?:my|the|a)\s+)?(?:task|quest|habit)\s+(?:called\s+|named\s+)?(.+?)\s+(?:to|into)\s+(?:(?:my|the)\s+)?(?:dump|backlog)(?:\s+please)?[.!]?$/iu.exec(text);
  const hinglish = /^(?:please\s+)?(.+?)\s+(?:task|quest|habit)?\s*ko\s+(?:(?:my|the)\s+)?(?:dump|backlog)\s+me(?:in)?\s+(?:copy|duplicate)\s+(?:kar\s+do|karo)[.!]?$/iu.exec(text);
  const hindi = /^(?:please\s+)?(.+?)\s+(?:task|quest|habit)?\s*को\s+(?:डंप|बैकलॉग)\s+में\s+(?:कॉपी|डुप्लिकेट)\s+कर\s+दो[.!]?$/u.exec(text);
  const match = english ?? hinglish ?? hindi;
  if (!match) return null;
  const title = match[1].trim().replace(/\s+(?:task|quest|habit)$/iu, "").replace(/^["“']|["”']$/g, "").trim();
  return title && title.length <= 120 ? title : null;
}

/** Accept a compound request only when every clause is an explicit, standalone
 * copy-to-backlog action. Mixed, conditional, or partially understood requests
 * stay out of the mutation path and can be clarified by the planner. */
export function explicitBacklogCopyTitles(message: string): string[] {
  const requests = explicitTaskCopyRequests(message);
  const clauses = splitTaskCopyClauses(message);
  return requests.length === clauses.length && requests.every(request => request.destination === "BACKLOG") ? requests.map(request => request.title) : [];
}

export type ExplicitTaskCopyRequest = { title: string; destination: TaskCopyDestination };

function copyDestination(value: string): TaskCopyDestination | null {
  const target = value.trim().replace(/[.!?]+$/g, "").toLocaleLowerCase("en-US").replace(/[’]/g, "'");
  if (/^(?:dump|backlog|डंप|बैकलॉग)$/.test(target)) return "BACKLOG";
  if (/^(?:today|daily|today'?s\s+(?:ops|tasks|list)|daily\s+(?:ops|tasks|list)|aaj\s+ke\s+(?:kaam|tasks?)|आज\s+के\s+काम|आज\s+की\s+सूची|दैनिक\s+काम)$/.test(target)) return "DAILY";
  if (/^(?:habits?|weekly(?:\s+habits?)?|आदत(?:ें|ों)?|साप्ताहिक\s+आदत(?:ें|ों)?)$/.test(target)) return "WEEKLY";
  return null;
}

export function explicitTaskCopyRequest(clause: string): ExplicitTaskCopyRequest | null {
  const backlogTitle = explicitBacklogCopyTitle(clause);
  if (backlogTitle) return { title: backlogTitle, destination: "BACKLOG" };
  const text = clause.trim();
  if (/\b(?:if|unless|when|after|before|do not|don't|never|instead of|and|then|also|but|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(text)) return null;
  const english = /^(?:please\s+)?(?:copy|duplicate)\s+(?:(?:my|the|a)\s+)?(?:task|quest|habit)\s+(?:called\s+|named\s+)?(.+?)\s+(?:to|into)\s+(.+?)[.!]?$/iu.exec(text);
  const hinglish = /^(.+?)\s+(?:task|quest|habit)?\s*ko\s+(aaj\s+ke\s+(?:kaam|tasks?)|daily|habits?|weekly(?:\s+habits?)?)\s+me(?:in)?\s+(?:copy|duplicate)\s+(?:kar\s+do|karo)[.!]?$/iu.exec(text);
  const hindi = /^(.+?)\s+(?:task|quest|habit)?\s*को\s+(आज\s+के\s+काम|आज\s+की\s+सूची|दैनिक\s+काम|आदतें|आदतों|साप्ताहिक\s+आदतें)\s+में\s+(?:कॉपी|डुप्लिकेट)\s+कर\s+दो[.!]?$/u.exec(text);
  const match = english ?? hinglish ?? hindi;
  if (!match) return null;
  const title = match[1].trim().replace(/\s+(?:task|quest|habit)$/iu, "").replace(/^['"“]|['"”]$/g, "").trim();
  const destination = copyDestination(match[2]);
  return title && title.length <= 120 && destination ? { title, destination } : null;
}

export function explicitTaskCopyRequests(message: string): ExplicitTaskCopyRequest[] {
  const single = explicitTaskCopyRequest(message);
  if (single) return [single];
  const clauses = splitTaskCopyClauses(message);
  if (clauses.length < 2) return [];
  const requests: ExplicitTaskCopyRequest[] = [];
  for (const clause of clauses) {
    const request = explicitTaskCopyRequest(clause);
    if (request) requests.push(request);
    else if (/\b(?:copy|duplicate)\b|(?:कॉपी|डुप्लिकेट)/iu.test(clause)) return [];
  }
  return requests;
}

/** Offline composition accepts only clauses that are all explicit task-copy
 * requests. Mixed commands remain for the full planner or clarification. */
export function explicitTaskCopyBatch(message: string): ExplicitTaskCopyRequest[] {
  const clauses = splitTaskCopyClauses(message);
  if (clauses.length < 2) return [];
  const requests = clauses.map(explicitTaskCopyRequest);
  return requests.every((request): request is ExplicitTaskCopyRequest => request !== null) ? requests : [];
}

function splitTaskCopyClauses(message: string) {
  return message.split(/\s+(?:and then|then|but|instead|however|also|and|aur|phir)\s+|\s+(?:और|फिर)\s+|[;.!?]+/iu)
    .map(clause => clause.trim()).filter(Boolean);
}

/** Copy only reusable task fields. A copy is a fresh backlog item, not a
 * relocated source, a completed occurrence, a linked template, or a reminder. */
export function backlogCopyInput(source: CopySource, expectedVersion: number): CreateTaskInput | null {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || source.version !== expectedVersion) return null;
  const copy = prepareTaskPaste(copyTaskText(source), { type: "BACKLOG" });
  return { title: copy.title, description: copy.description, venue: copy.venue, type: copy.type,
    tier: copy.tier, category: copy.category, ...(copy.plannedDate && { plannedDate: copy.plannedDate }), scheduledDate: copy.scheduledDate,
    plannedStartTime: copy.plannedStartTime, plannedEndTime: copy.plannedEndTime,
    deadline: copy.deadline, deadlineTime: copy.deadlineTime, repeatDays: copy.repeatDays,
    allocatedDuration: copy.allocatedDuration, frequency: copy.frequency };
}

export type TaskCopyDestination = "BACKLOG" | "DAILY" | "WEEKLY";
export type TaskCopyResult = { ok: true; input: CreateTaskInput; pasteTimeZone?: string } | { ok: false; error: string };

function localParts(value: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(value).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

function localInstant(parts: { year: number; month: number; day: number; hour: number; minute: number; second: number }, timeZone: string) {
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  let guess = wall;
  for (let attempt = 0; attempt < 5; attempt++) {
    const actual = localParts(new Date(guess), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    const correction = wall - represented;
    guess += correction;
    if (!correction) return new Date(guess);
  }
  return null;
}

function addCalendarDays(key: string, offset: number) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}

/** Create a fresh copy using the same date-shift rules as the manual paste control. */
export function taskCopyForDestination(source: CopySource, expectedVersion: number, destination: TaskCopyDestination,
  timeZone = "UTC", referenceDate = new Date(), requestedRepeatDays?: string): TaskCopyResult {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || source.version !== expectedVersion) {
    return { ok: false, error: "The source task changed. Search again before copying." };
  }
  if (destination === "BACKLOG") {
    const input = backlogCopyInput(source, expectedVersion);
    return input ? { ok: true, input } : { ok: false, error: "The source task changed. Search again before copying." };
  }
  try {
    const todayKey = localDateKey(referenceDate, timeZone);
    const todayWeekday = new Date(`${todayKey}T00:00:00.000Z`).getUTCDay();
    let repeatDays: string | null = null;
    let targetKey = todayKey;
    if (destination === "WEEKLY") {
      repeatDays = requestedRepeatDays ?? (source.type === "WEEKLY" ? source.repeatDays ?? undefined : undefined) ?? String(todayWeekday);
      const selected = repeatDays.split(",").map(Number);
      if (!/^[0-6](?:,[0-6]){0,6}$/.test(repeatDays) || new Set(selected).size !== selected.length) {
        return { ok: false, error: "Choose distinct weekdays from Sunday (0) through Saturday (6) before copying this task to Habits." };
      }
      const offset = Math.min(...selected.map(day => (day - todayWeekday + 7) % 7));
      targetKey = addCalendarDays(todayKey, offset);
    }
    new Intl.DateTimeFormat("en", { timeZone }).format(referenceDate);
    const targetNoon = localInstant({ year: Number(targetKey.slice(0, 4)), month: Number(targetKey.slice(5, 7)),
      day: Number(targetKey.slice(8, 10)), hour: 12, minute: 0, second: 0 }, timeZone);
    if (!targetNoon) return { ok: false, error: "Could not resolve the destination date in the account timezone." };
    const anchor = source.plannedStartTime ?? source.scheduledDate ?? source.plannedDate ?? source.deadlineTime ?? source.deadline;
    const anchorKey = anchor ? localDateKey(anchor, timeZone) : todayKey;
    const shiftDays = calendarDaysBetween(anchorKey, targetKey);
    const shift = (value: Date | null | undefined) => {
      if (!value) return null;
      const original = localParts(value, timeZone);
      const shiftedKey = addCalendarDays(`${original.year}-${String(original.month).padStart(2, "0")}-${String(original.day).padStart(2, "0")}`, shiftDays);
      const result = localInstant({ year: Number(shiftedKey.slice(0, 4)), month: Number(shiftedKey.slice(5, 7)),
        day: Number(shiftedKey.slice(8, 10)), hour: original.hour, minute: original.minute, second: original.second }, timeZone);
      return result?.toISOString() ?? null;
    };
    if (!!source.plannedStartTime !== !!source.plannedEndTime) {
      return { ok: false, error: "This task has an incomplete time slot. Fix its schedule before copying." };
    }
    const plannedStartTime = shift(source.plannedStartTime);
    const plannedEndTime = shift(source.plannedEndTime);
    if (source.plannedStartTime && (!plannedStartTime || !plannedEndTime || Date.parse(plannedEndTime) <= Date.parse(plannedStartTime))) {
      return { ok: false, error: "This task’s time slot cannot be shifted safely across the destination date." };
    }
    return { ok: true, pasteTimeZone: timeZone, input: {
      title: source.title, description: source.description, venue: source.venue,
      type: destination, tier: source.tier, category: source.category, plannedDate: targetNoon.toISOString(),
      scheduledDate: destination === "DAILY" ? targetNoon.toISOString() : null,
      plannedStartTime, plannedEndTime, deadline: shift(source.deadline), deadlineTime: shift(source.deadlineTime),
      repeatDays, allocatedDuration: source.allocatedDuration, frequency: source.frequency,
    } };
  } catch {
    return { ok: false, error: "Could not safely resolve the destination date or account timezone." };
  }
}
