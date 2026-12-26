import { calendarDaysBetween, dayKey } from "../dates";

export type NamedCompletion = { kind: "task" | "habit"; title: string; day: string | null; literalTitle?: string };
export type CompletionTarget = { taskId: string; title: string; version: number; label: string; occurrence: string; day: string };
export const isCompletionConfirmation = (text: string) => /^confirm action[.!?]*$/i.test(text.trim().replace(/\s+/g, " "));
export const explicitAIQuestion = (text: string) => /^ask\s+(?:online\s+)?(?:ai|a\s+i)(?:\s*[:,-]\s*|\s+)([\s\S]+)$/i.exec(text.trim())?.[1].trim() ?? null;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
const dateWord = "today|tomorrow|yesterday";

/** Only unambiguous single named completion forms; never correct a speech typo into a write. */
export function parseNamedCompletion(input: string): NamedCompletion | null {
  if (input.length > 4000 || /[;\n?]|\b(?:not|never|don['’]t|dont|unless|except|if|then|also|and|or|but|instead|without|duration|minutes?|hours?)\b/i.test(input)) return null;
  const text = input.trim().replace(/[.!]+$/, "").replace(/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, "");
  const action = /^(?:complete|finish|i(?: have|'ve|’ve| just)? (?:finished|completed|done)|i(?: am|'m|’m) done with)\s+(.+)$/i.exec(text) ??
    /^mark\s+(.+?)\s+(?:as\s+)?(?:done|complete)$/i.exec(text) ?? /^(?:tick|check)\s+(.+?)\s+off$/i.exec(text);
  if (!action) return null;
  let target = action[1].replace(/^(?:my|the)\s+/i, "").trim();
  let day: string | null = null;
  const suffix = new RegExp(`\\s+(?:on (\\d{4}-\\d{2}-\\d{2})|(${dateWord}))$`, "i").exec(target);
  if (suffix) { day = (suffix[1] || suffix[2]).toLowerCase(); target = target.slice(0, suffix.index).trim(); }
  const head = /^(task|habit)\s+(.+)$/i.exec(target);
  const tail = /^(.+?)\s+(task|habit)$/i.exec(target);
  // Two explicit type markers are ambiguous, not a license to choose one.
  if (Boolean(head) === Boolean(tail)) return null;
  const kind = (head?.[1] ?? tail?.[2] ?? "").toLowerCase() as NamedCompletion["kind"];
  let title = (head?.[2] ?? tail?.[1] ?? "").trim();
  const literalTitle = title;
  const possessive = new RegExp(`^(${dateWord})['’]s\\s+(.+)$`, "i").exec(title);
  if (possessive) { if (day) return null; day = possessive[1].toLowerCase(); title = possessive[2].trim(); }
  if (day && kind === "habit" && day !== "today") return null;
  if (day && /^\d/.test(day)) { try { calendarDaysBetween(day, day); } catch { return null; } }
  if (!/^[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}$/.test(title) || /[. '’_-]$/.test(title) || /\s{2,}/.test(title) ||
      /^(?:it|this|that|this one|that one|all|everything|one|the one)$/i.test(title) || /\b(?:task|habit)\b/i.test(title)) return null;
  return { kind, title, day, ...(possessive ? { literalTitle } : suffix ? { literalTitle: `${title} ${suffix[0].trim()}` } : {}) };
}
export function completionCommand(plan: NamedCompletion): string {
  return `complete ${plan.kind} ${plan.title}${plan.day && plan.kind === "task" ? ` ${/^\d/.test(plan.day) ? "on " : ""}${plan.day}` : ""}`;
}
const dateOf = (row: Record<string, unknown>) => typeof row.scheduledDate === "string" && Number.isFinite(Date.parse(row.scheduledDate)) ?
  (/^\d{4}-\d{2}-\d{2}$/.test(row.scheduledDate) ? row.scheduledDate : dayKey(new Date(row.scheduledDate))) : null;
export function resolveNamedCompletion(plan: NamedCompletion, rows: readonly Record<string, unknown>[], now = new Date()): { target: CompletionTarget } | { text: string } {
  const today = dayKey(now), date = new Date(now);
  let requestedDay = plan.day;
  if (requestedDay && /^(today|tomorrow|yesterday)$/.test(requestedDay)) {
    date.setDate(date.getDate() + (requestedDay === "tomorrow" ? 1 : requestedDay === "yesterday" ? -1 : 0)); requestedDay = dayKey(date);
  }
  const literalTitle = plan.literalTitle;
  if (literalTitle && rows.some(row => typeof row.title === "string" && normalize(row.title) === normalize(literalTitle))) return { text: "The date wording also matches a literal title. Select the intended entry in Karma. No change was made." };
  const eligible = rows.filter(row => typeof row.title === "string" && normalize(row.title) === normalize(plan.title) && !row.templateId &&
    (plan.kind === "habit" ? row.type === "WEEKLY" : row.type !== "WEEKLY") && (plan.kind === "habit" || !requestedDay || dateOf(row) === requestedDay));
  const occurrenceRows = (row: Record<string, unknown>) => rows.filter(r => r.templateId === row.id && dateOf(r) === today);
  const matches = eligible.filter(row => {
    if (row.type !== "WEEKLY") return row.isCompleted !== true && row.isSkipped !== true;
    const occurrences = occurrenceRows(row);
    return occurrences.length > 1 || ((occurrences[0] ?? row).isCompleted !== true && (occurrences[0] ?? row).isSkipped !== true);
  });
  if (matches.length !== 1) return { text: matches.length ? `More than one eligible ${plan.kind} matches: ${matches.slice(0, 5).map(row => `${String(row.title)} (${dateOf(row) ?? (row.type === "WEEKLY" ? "habit" : "unscheduled")})`).join("; ")}. Specify the exact date or select the entry in Karma. No change was made.` : `No open ${plan.kind} named “${plan.title}”${requestedDay ? ` on ${requestedDay}` : ""} was found. Check its name or sync status. No change was made.` };
  const row = matches[0], occurrences = row.type === "WEEKLY" ? occurrenceRows(row) : [];
  if (occurrences.length > 1) return { text: "Multiple habit occurrences match today. Open Karma to choose the intended one. No change was made." };
  if (row._pendingLocal === true || occurrences.some(r => r._pendingLocal === true) || typeof row.id !== "string" || !row.id || typeof row.title !== "string" || !Number.isSafeInteger(row.version) || Number(row.version) < 0) return { text: "The matching entry has ambiguous occurrences, pending changes or an unavailable version. Open Karma to sync and check it. No change was made." };
  if (row.type === "WEEKLY" && !String(row.repeatDays ?? "").split(",").includes(String(now.getDay()))) return { text: "That habit is not scheduled today. No change was made." };
  const occurrence = occurrences.length ? JSON.stringify([occurrences[0].id, occurrences[0].version, occurrences[0].completedFrequency, occurrences[0].isCompleted, occurrences[0].isSkipped]) : "";
  return { target: { taskId: row.id, title: row.title, version: Number(row.version), label: `${row.title} (${row.type === "WEEKLY" ? `habit today ${today}` : dateOf(row) ?? "unscheduled task"})`, occurrence, day: today } };
}
export const sameCompletionTarget = (a: CompletionTarget, b: CompletionTarget) => a.taskId === b.taskId && a.title === b.title && a.version === b.version && a.occurrence === b.occurrence && a.day === b.day;
