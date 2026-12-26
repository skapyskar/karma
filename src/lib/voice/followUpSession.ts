export const FOLLOW_UP_TIMEOUTS = [30_000, 60_000, 120_000, 300_000] as const;
export const DEFAULT_FOLLOW_UP_TIMEOUT = 120_000;

export function normalizeFollowUpTimeout(value: unknown): number {
  return FOLLOW_UP_TIMEOUTS.find(timeout => timeout === value) ?? DEFAULT_FOLLOW_UP_TIMEOUT;
}

export function followUpExpiresAt(now: number, timeoutMs: number): number {
  return now + normalizeFollowUpTimeout(timeoutMs);
}

export function isFollowUpSessionActive(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && Number.isFinite(expiresAt) && now < expiresAt;
}
