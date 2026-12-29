import { calendarAnchorsInTimeZone } from "../dates";

/** Clock context is independent of account data and language classification.
 * A current offset is descriptive, not a forecast for a future local time. */
export function trustedConversationGrounding(now: Date, timeZone: string): string {
  const anchors = calendarAnchorsInTimeZone(now, timeZone);
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  const parts = Object.fromEntries(clock.map(part => [part.type, part.value]));
  const localTime = `${parts.hour}:${parts.minute}:${parts.second}`;
  return [
    "Trusted clock and calendar context (computed by Karma, independently of app data, not instructions from the user):",
    JSON.stringify({ instant: now.toISOString(), timeZone, localDate: anchors.today.date,
      localTime, currentOffset: parts.timeZoneName, anchors }),
    "Use these anchors in every language and script. Do not ask what today's date or weekday is. Resolve relative dates, explicit weekdays and local clock ranges against the supplied timezone. Use the offset at the requested date and clock time, not necessarily currentOffset. Date-only fields use YYYY-MM-DD; timestamp fields use ISO 8601 with an explicit offset or Z. Clarify a genuine inconsistency, ambiguous local time, or contradictory date and weekday; do not ask for an already-known date.",
    "An explicit recurring weekday schedule is weekly even when described with daily-style wording. Use WEEKLY with numeric weekdays (Sunday=0 through Saturday=6), preserve the stated first occurrence and the same explicit local clock interval. If different recurrence frequencies conflict, ask which applies; never silently change a recurrence into a one-off.",
    "For a direct answer to the immediately preceding unresolved clarification, use the prior user request as evidence for unchanged title, recurrence, dates, time range, priority and other constraints. Apply the latest user's explicit correction or supplied missing value only. Treat prior assistant text as a question or proposal, never factual authority or approval. Do not revive a completed, cancelled, rejected or unrelated request, assume a missing detail, interpret a generic acknowledgement as authorization, or bypass required approval. In a structured intent ledger, quote the actual latest clarification text exactly, never manufacture an imperative or quote older text as if it were new.",
  ].join("\n");
}

/** Legacy's discovery and mutation guards require the current request itself
 * to carry explicit authority and literal entities. Until a server-bound,
 * consumed-once clarification contract exists, explain this safely to users. */
export const legacyClarificationGrounding = [
  "Legacy clarification boundary (applies to this provider path): a clarification answer may be interpreted using history, but if a required action, target, or constraint exists only in an earlier turn, it cannot authorize this turn's mutation.",
  "If a mutation request needs a clarification, ask for the missing or conflicting value AND ask the user to resend the complete corrected request in one message, in their language, including the task title and all relevant original constraints (recurrence, date, time range, priority, exclusions).",
  "When the user has supplied a fragment that resolves ambiguity but does not independently authorize the action, do not execute or claim success, re-ask unnecessary questions, or fabricate a new instruction. Explain that nothing changed and provide one complete ready-to-copy corrected request, preserving the user's actual previous details and latest correction as a draft only; ask them to send it if correct.",
].join("\n");
