import { dayKey } from "../dates";

/** A narrow compound capability: 2–3 distinct fields of ONE existing task.
 * All clauses bind to the original title, never to a speculative renamed task.
 * The canonical command is an internal proof envelope, not a direct write. */
export type ReviewedBatch = { kind: "reviewedBatch"; target: string; title?: string; tier?: "S" | "A" | "B" | "C"; day?: "today" | "tomorrow" };
const PREFIX = "batch edit ";
const unsafe = /[;,:\r\n\u0000-\u001f\u007f]|\b(?:not|never|don['’]t|dont|unless|except|if|then|also|and|or|but|instead|without|while|after|before|all|every|everything|both|each|delete|remove|skip|create|habit|habits|recurring|repeat|routine|remind|reminder|minutes?|hours?)\b/i;
export const reviewedBatchTitleOK = (s: string) => /^[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}$/.test(s) && !/[. '’_-]$/.test(s) && !/\.\s|\s{2,}/.test(s) && !unsafe.test(s) && !/\b(?:rename|change|update|set|make|give|move|reschedule|push|shift|postpone|defer|delay|undo|complete|finish|find|start|stop|confirm|resume|discard|archive|cancel|schedule|play|open|show|send|sync|pause|notify|check|list|add|mark|record|close|launch|export|sign out|to|until|as)\b/i.test(s) && !/^(?:it|this|that|one|my|the|task)\b/i.test(s);
// Descriptive targets belong to the structured interpreter, not a literal
// lookup of e.g. "DSA's priority" or "priority of DSA".
const targetOK = (s: string) => reviewedBatchTitleOK(s) && !/^(?:name|title|priority|date|schedule) of\b|['’]s (?:name|title|priority|date|schedule)$/i.test(s);
const norm = (s: string) => s.toLowerCase();
const tiers: Record<string, NonNullable<ReviewedBatch["tier"]>> = { urgent: "S", high: "A", medium: "B", low: "C", s: "S", a: "A", b: "B", c: "C" };
const polite = /^(?:(?:can|could|would|will) you\s+|please\s+)+/i;
type Clause = {target: string; title: string} | {target: string; tier: NonNullable<ReviewedBatch["tier"]>} | {target: string; day: NonNullable<ReviewedBatch["day"]>};
function clause(text: string): Clause | null {
  let m = /^(?:rename) (.+?) (?:to|as) (.+)$/i.exec(text) ?? /^(?:change|update) (?:the )?(?:name|title) of (.+?) to (.+)$/i.exec(text);
  if (m) return {target:m[1], title:m[2]};
  m = /^(?:move|reschedule|push|shift|postpone|defer|delay) (.+?) (?:to|until|for) (today|tomorrow)$/i.exec(text);
  if (m) return {target:m[1], day:norm(m[2]) as NonNullable<ReviewedBatch["day"]>};
  m = /^(?:set|change) (.+?) to tier ([SABC])$/i.exec(text) ?? /^(?:set|make|give) (.+?) (?:to |as |a )?(urgent|high|medium|low)(?: priority)?$/i.exec(text) ?? /^(?:change|set|update) (?:the )?priority of (.+?) to (urgent|high|medium|low)(?: priority)?$/i.exec(text);
  if (m) return {target:m[1], tier:tiers[norm(m[2])]};
  return null;
}
export function batchCommand(plan: ReviewedBatch): string {
  return PREFIX + [plan.title !== undefined && `rename ${plan.target} to ${plan.title}`, plan.tier !== undefined && `set ${plan.target} to tier ${plan.tier}`, plan.day !== undefined && `move ${plan.target} to ${plan.day}`].filter(Boolean).join(" and ");
}
export const isBatchEnvelope = (text: string) => text.toLowerCase().startsWith(PREFIX);
export function parseReviewedBatch(input: string): ReviewedBatch | null {
  if (input.length > 400 || input.normalize("NFKC") !== input || /[\r\n\u2028\u2029]/.test(input)) return null;
  const raw = input.trim(), envelope = isBatchEnvelope(raw);
  const politeRequest = polite.test(raw);
  if (/\?/.test(raw) && (!politeRequest || !/^[^?]+\?$/.test(raw))) return null;
  const text = (envelope ? raw.slice(PREFIX.length) : raw.replace(polite, "")).replace(/[.!?]$/, "").trim();
  const parts = text.split(/(?:,?\s+and(?: then| also)?\s+|;\s+)/i);
  if (parts.length < 2 || parts.length > 3 || parts.some(part => unsafe.test(part) || /[^A-Za-z0-9 .'’_-]/.test(part))) return null;
  let plan: ReviewedBatch | null = null;
  for (const part of parts) {
    const item = clause(part);
    if (!item) return null;
    if (!plan) {
      if (!targetOK(item.target)) return null;
      plan = {kind:"reviewedBatch",target:item.target};
    } else if (norm(item.target) !== "it" && (!targetOK(item.target) || norm(item.target) !== norm(plan.target))) return null;
    if ("title" in item) {
      if (plan.title !== undefined || !reviewedBatchTitleOK(item.title) || norm(item.title) === norm(plan.target)) return null;
      plan.title = item.title;
    } else if ("tier" in item) {
      if (plan.tier !== undefined) return null;
      plan.tier = item.tier;
    } else {
      if (plan.day !== undefined) return null;
      plan.day = item.day;
    }
  }
  if (!plan || batchCommand(plan).length > 300 || (envelope && batchCommand(plan) !== raw)) return null;
  return {kind:"reviewedBatch",target:plan.target,...(plan.title !== undefined && {title:plan.title}),...(plan.tier !== undefined && {tier:plan.tier}),...(plan.day !== undefined && {day:plan.day})};
}
/** Match this new bounded request family even if parsing fails; do not fall
 * through to a partial local edit or generic effect-bearing provider path. */
export function reviewedBatchCandidate(text: string): boolean {
  if (isBatchEnvelope(text.trim())) return true;
  const body = text.trim().replace(polite, "");
  return /^(?:rename|change|update|set|make|give|move|reschedule|push|shift|postpone|defer|delay)\b/i.test(body) && /\b(?:and|then)\b|;/.test(body.toLowerCase()) &&
    (!!parseReviewedBatch(text) || /\b(?:move|reschedule|postpone|defer|delay|it|then)\b/i.test(body));
}
export function batchFields(plan: ReviewedBatch, now = new Date()): Record<string, unknown> {
  const date = new Date(now);
  if (plan.day === "tomorrow") date.setDate(date.getDate() + 1);
  return {...(plan.title !== undefined && {title:plan.title}), ...(plan.tier !== undefined && {tier:plan.tier}), ...(plan.day !== undefined && {type:"DAILY",scheduledDate:dayKey(date)})};
}
export function describeBatch(plan: ReviewedBatch): string {
  return [plan.title !== undefined && `rename to “${plan.title}”`,plan.tier !== undefined && `set tier ${plan.tier}`,plan.day !== undefined && `move to ${plan.day}`].filter(Boolean).join(", and ");
}
