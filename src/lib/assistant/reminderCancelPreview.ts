export function normalizedReminderTitle(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
export type ReminderCancelPreview = { id: string; title: string; scheduledAt: string; repeatDays: string | null };

/** No device IDs, notification IDs, or mutation authority in the provider response. */
export function reminderCancelPreview<T extends { id: string; title: string; scheduledAt: Date; repeatDays: string | null }>(
  rows: T[], title: string): ReminderCancelPreview | null {
  const key = normalizedReminderTitle(title);
  if (!key || rows.length >= 100) return null;
  const matches = rows.filter(row => normalizedReminderTitle(row.title) === key);
  if (matches.length !== 1) return null;
  const row = matches[0];
  return { id: row.id, title: row.title, scheduledAt: row.scheduledAt.toISOString(), repeatDays: row.repeatDays || null };
}

export function matchesReminderCancelPreview(current: { id: string; title: string; scheduledAt: string; repeatDays?: string | null },
  preview: ReminderCancelPreview): boolean {
  return current.id === preview.id && current.title === preview.title && current.scheduledAt === preview.scheduledAt &&
    (current.repeatDays || null) === preview.repeatDays;
}
