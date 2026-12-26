/** Null represents an account that has never established a sync consent version. */
export function isSessionConsentVersion(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value));
}
export function matchesSessionConsentVersion(expected: unknown, current: string | null): boolean {
  return isSessionConsentVersion(expected) && expected === current;
}
