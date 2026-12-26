/** Pure notification identifier policy shared by native scheduling and durable receipts. */
export function validateNotificationIds(ids: number[] | undefined, requiredCount: number) {
  return Array.isArray(ids) && ids.length === requiredCount && new Set(ids).size === ids.length &&
    ids.every(id => Number.isSafeInteger(id) && id >= 1 && id <= 2_147_483_647);
}

// Dedicated range, distinct from legacy reminders, Focus, contextual and task deadlines.
export const REVIEWED_REMINDER_ID_MIN = 2_001_000_000;
export const REVIEWED_REMINDER_ID_MAX = 2_049_999_999;
export function validReviewedScheduleIds(ids:unknown):ids is [number,number] {
  return Array.isArray(ids) && ids.length===2 && ids[0]!==ids[1] && ids.every(id=>typeof id === "number" && Number.isSafeInteger(id) && id>=REVIEWED_REMINDER_ID_MIN && id<=REVIEWED_REMINDER_ID_MAX);
}
