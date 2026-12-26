import { BACKGROUND_TEXT_DISCLOSURE } from "./backgroundTextHistory";

export const BACKGROUND_ANSWER_KEY = "backgroundAnswerV1";
export const BACKGROUND_ANSWER_WINDOW_MS = 86_400_000;
const REQUEST_ID = /^[a-zA-Z0-9_-]{8,100}$/;
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function validAnswer(value: unknown): value is string {
  return typeof value === "string" && value.length <= 5000 && value.endsWith(BACKGROUND_TEXT_DISCLOSURE) &&
    !!value.slice(0, -BACKGROUND_TEXT_DISCLOSURE.length).trim();
}
/** Only successful tool-free text, never an action plan or a transcript. */
export function makeBackgroundAnswer(requestId: string, response: unknown, now: number) {
  const value = object(response);
  if (!REQUEST_ID.test(requestId) || !Number.isSafeInteger(now) || now <= 0 || !value ||
      value.issue !== undefined || !Array.isArray(value.toolResults) || value.toolResults.length !== 0 || !validAnswer(value.reply)) return null;
  return { mode: "background-text-v1", requestId, savedAt: now, reply: value.reply };
}
/** Account/ID binding is performed by the caller's authenticated unique lookup.
 * This is a read-only projection, not a new assistant turn or local delivery receipt. */
export function readBackgroundAnswer(outcome: unknown, status: string, requestId: string, now: number) {
  const summary = object(outcome), receipt = object(summary?.[BACKGROUND_ANSWER_KEY]);
  if (status !== "COMPLETED" || summary?.issue !== null || !receipt || Object.keys(receipt).length !== 4 ||
      receipt.mode !== "background-text-v1" || receipt.requestId !== requestId || !REQUEST_ID.test(requestId) ||
      typeof receipt.savedAt !== "number" || !Number.isSafeInteger(receipt.savedAt) || receipt.savedAt <= 0 ||
      !Number.isSafeInteger(now) || now < receipt.savedAt || now - receipt.savedAt > BACKGROUND_ANSWER_WINDOW_MS || !validAnswer(receipt.reply)) return null;
  return { mode: "background-text-v1", requestId, reply: receipt.reply };
}

/** The workflow event is diagnostic metadata, not a second answer store. */
export function backgroundAnswerEventDetails(details: Record<string, unknown>) {
  const metadata = { ...details };
  delete metadata[BACKGROUND_ANSWER_KEY];
  return metadata;
}
