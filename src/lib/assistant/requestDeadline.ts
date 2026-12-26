/** Bound late admission separately from provider execution. Old clients remain compatible. */
export const ASSISTANT_ADMISSION_MS = 20_000;
export const ASSISTANT_SERVER_BUDGET_MS = 55_000;
export const ASSISTANT_MAX_CLOCK_AHEAD_MS = 60_000;

export function assistantAdmissionIssue(startBefore: number | undefined, now = Date.now()): "request-expired" | "clock-skew" | null {
  if (startBefore === undefined) return null;
  if (!Number.isSafeInteger(startBefore) || startBefore > now + ASSISTANT_MAX_CLOCK_AHEAD_MS) return "clock-skew";
  return startBefore <= now ? "request-expired" : null;
}
export class AssistantAdmissionExpired extends Error {
  constructor() { super("Assistant request admission expired"); this.name = "AssistantAdmissionExpired"; }
}
