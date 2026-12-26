/** Deliberately small, tool-free interpretation contract. A plan is NOT an authorization. */
export const COMPLETION_SYSTEM = "Interpret only a single request to mark an existing named task or habit complete. Return JSON only: {\"kind\":\"task\"|\"habit\",\"title\":\"exact words from the user\",\"day\":null|\"today\"|\"yesterday\"|\"tomorrow\"|\"YYYY-MM-DD\"}, or {\"kind\":\"none\"} if the request is ambiguous, negated, conditional, asks a question rather than requests an action, has multiple actions, requires time credit or another capability, or does not name a task or habit. Use kind task only for ordinary tasks, habit only for explicitly named habits. Day must be explicitly stated, and must be null for habits. Never invent a title, date, duration or target. Do not perform actions. No app data or tools are available.";
export type CompletionPlan = { kind: "task" | "habit"; title: string; day: string | null } | { kind: "none" };
const titlePattern = /^[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}$/;
const dayPattern = /^(?:today|yesterday|tomorrow|\d{4}-\d{2}-\d{2})$/;
const literal = (source: string, value: string) => new RegExp("(?:^|[^a-z0-9])" + value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:$|[^a-z0-9])").test(source);
const validDay = (day: string) => dayPattern.test(day) && (!/^\d/.test(day) || (Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day));
const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export function isBackgroundCompletionRequest(text: string): boolean {
  return text.length <= 4000 && /\b(?:task|habit)\b/i.test(text) &&
    /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:complete|finish|mark|tick|check|log|i(?: have|'ve|’ve| just)? (?:finished|completed|done)|i(?: am|'m|’m) done with)\b[\s\S]+$/i.test(text.trim()) &&
    !/\b(?:not|never|don't|dont|unless|except|if|then|also|and|without|duration|minutes?|hours?)\b/i.test(text) && !/[;\n]/.test(text);
}
/** Require literal evidence and reject compound/conditional requests instead of
 * interpreting a partial action. Native repeats the strict grammar before admission. */
export function parseBackgroundCompletionPlan(content: string, request: string): CompletionPlan | null {
  if (content.length > 1000 || !isBackgroundCompletionRequest(request)) return null;
  let value: unknown;
  try { value = JSON.parse(content); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  if (p.kind === "none" && Object.keys(p).length === 1) return { kind: "none" };
  if (Object.keys(p).sort().join(",") !== "day,kind,title" || (p.kind !== "task" && p.kind !== "habit") || typeof p.title !== "string" ||
      !titlePattern.test(p.title) || p.title.trim() !== p.title || /\s{2,}/.test(p.title) || /[. '’_-]$/.test(p.title)) return null;
  const source = normalized(request), title = normalized(p.title);
  if (!literal(source, title) || !literal(source, p.kind) || /\b(?:not|never|don't|dont|unless|except|if|then|also|and|without|duration|minutes?|hours?)\b/.test(source) || /[;\n]/.test(request)) return null;
  if (p.day !== null && (typeof p.day !== "string" || p.kind !== "task" || !validDay(p.day) || !literal(source, p.day))) return null;
  const days = new Set(source.match(/\b(?:today|tomorrow|yesterday|\d{4}-\d{2}-\d{2})\b/g) ?? []);
  if (days.size > 1 || (days.size === 1 && (typeof p.day !== "string" || !days.has(p.day)))) return null;
  // Relative date suffixes belong to the date field, never the title.
  if (/\s(?:today|tomorrow|yesterday|on \d{4}-\d{2}-\d{2})$/i.test(p.title)) return null;
  return { kind: p.kind, title: p.title, day: p.day as string | null };
}
