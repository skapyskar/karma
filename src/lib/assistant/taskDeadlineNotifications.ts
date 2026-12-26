import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { deadlineFor } from "./schedule";

export type DeadlineAlertSettings = {
  enabled: boolean;
  leadMinutes: number[];
  overdue: boolean;
  overdueAfterMinutes: number;
  quietHoursStart: string;
  quietHoursEnd: string;
  timeZone: string;
  suggestionsEnabled: boolean;
};

export type DeadlineTask = {
  id: string;
  title: string;
  type?: string;
  deadline?: string | Date | null;
  deadlineTime?: string | Date | null;
  isCompleted?: boolean;
  isSkipped?: boolean;
};

export type DeadlineAlert = { id: number; taskId: string; title: string; body: string; at: Date; kind: "deadline" | "overdue"; leadMinutes: number };
type DeadlineNotificationAdapter = Pick<typeof LocalNotifications,
  "getPending" | "cancel" | "checkPermissions" | "getDeliveredNotifications" | "removeDeliveredNotificationsById" | "schedule">;
type DeadlineAlertStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type DeadlineAlertReconcileDependencies = {
  isNative?: boolean;
  notifications?: DeadlineNotificationAdapter;
  storage?: DeadlineAlertStorage;
};

export const DEFAULT_DEADLINE_ALERT_SETTINGS: DeadlineAlertSettings = {
  enabled: false,
  leadMinutes: [60, 15],
  overdue: false,
  overdueAfterMinutes: 60,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
  timeZone: "UTC",
  suggestionsEnabled: false,
};

export function readDeadlineAlertSettings(accountId: string): DeadlineAlertSettings {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(`karma:deadline-alerts:${accountId}`) ?? "null");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return DEFAULT_DEADLINE_ALERT_SETTINGS;
    const row = stored as Partial<DeadlineAlertSettings>;
    const leadMinutes = Array.isArray(row.leadMinutes)
      ? [...new Set(row.leadMinutes.filter(value => Number.isInteger(value) && value >= 0 && value <= 10_080))].slice(0, 4)
      : DEFAULT_DEADLINE_ALERT_SETTINGS.leadMinutes;
    return {
      enabled: row.enabled === true,
      suggestionsEnabled: row.suggestionsEnabled === true,
      leadMinutes,
      overdue: row.overdue === true,
      overdueAfterMinutes: Number.isInteger(row.overdueAfterMinutes) && row.overdueAfterMinutes! >= 15 && row.overdueAfterMinutes! <= 1_440
        ? row.overdueAfterMinutes! : DEFAULT_DEADLINE_ALERT_SETTINGS.overdueAfterMinutes,
      quietHoursStart: validClock(row.quietHoursStart) ? row.quietHoursStart! : DEFAULT_DEADLINE_ALERT_SETTINGS.quietHoursStart,
      quietHoursEnd: validClock(row.quietHoursEnd) ? row.quietHoursEnd! : DEFAULT_DEADLINE_ALERT_SETTINGS.quietHoursEnd,
      timeZone: validTimeZone(row.timeZone) ? row.timeZone! : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    };
  } catch { return DEFAULT_DEADLINE_ALERT_SETTINGS; }
}

export function writeDeadlineAlertSettings(accountId: string, value: DeadlineAlertSettings) {
  if (!accountId || !validClock(value.quietHoursStart) || !validClock(value.quietHoursEnd) || !validTimeZone(value.timeZone)) {
    throw new Error("Deadline alert settings are invalid");
  }
  const leadMinutes = [...new Set(value.leadMinutes)].filter(item => Number.isInteger(item) && item >= 0 && item <= 10_080).slice(0, 4);
  localStorage.setItem(`karma:deadline-alerts:${accountId}`, JSON.stringify({ ...value, leadMinutes }));
}

export function buildDeadlineAlerts(input: {
  accountId: string;
  tasks: DeadlineTask[];
  settings: DeadlineAlertSettings;
  now?: number;
}): DeadlineAlert[] {
  const { accountId, tasks, settings } = input;
  const now = input.now ?? Date.now();
  if (!settings.enabled || !accountId || !validTimeZone(settings.timeZone)) return [];
  const alerts: DeadlineAlert[] = [];
  for (const task of tasks) {
    if (!task.id || task.isCompleted || task.isSkipped || !task.deadline && !task.deadlineTime) continue;
    const deadlineDate = task.deadlineTime ? new Date(task.deadlineTime) : task.deadline ? new Date(task.deadline) : null;
    if (!deadlineDate || !Number.isFinite(deadlineDate.getTime())) continue;
    const dueAt = deadlineFor({ id: task.id, title: task.title, tier: "C", deadline: task.deadlineTime ? null : deadlineDate,
      deadlineTime: task.deadlineTime ? deadlineDate : null, allocatedDuration: null }, settings.timeZone);
    if (!Number.isFinite(dueAt)) continue;
    for (const lead of settings.leadMinutes) {
      const requestedAt = dueAt - lead * 60_000;
      if (requestedAt <= now) continue;
      const at = outsideQuietHours(requestedAt, settings);
      if (at <= dueAt && at > now) alerts.push(makeAlert(accountId, task, dueAt, lead, "deadline", at));
    }
    if (settings.overdue) {
      const requestedAt = dueAt + settings.overdueAfterMinutes * 60_000;
      const overdueAt = requestedAt > now ? requestedAt : now + 60_000;
      const at = outsideQuietHours(overdueAt, settings);
      alerts.push(makeAlert(accountId, task, dueAt, settings.overdueAfterMinutes, "overdue", at));
    }
  }
  return alerts.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, 100);
}

export async function reconcileTaskDeadlineAlerts(accountId: string, tasks: DeadlineTask[], settings: DeadlineAlertSettings,
  dependencies: DeadlineAlertReconcileDependencies = {}) {
  if (!accountId) return { ok: false, scheduled: 0, cancelled: 0, reason: "An active account is required to reconcile task deadline alerts." };
  if (!(dependencies.isNative ?? Capacitor.isNativePlatform())) return { ok: false, scheduled: 0, cancelled: 0, reason: "Android device notifications are unavailable on this platform." };
  const notifications = dependencies.notifications ?? LocalNotifications;
  try {
    const storage = dependencies.storage ?? localStorage;
    const wanted = settings.enabled ? buildDeadlineAlerts({ accountId, tasks, settings }) : [];
    const wantedIds = new Set(wanted.map(alert => alert.id));
    let pending: Awaited<ReturnType<typeof notifications.getPending>>;
    try {
      pending = await notifications.getPending();
    } catch {
      // Pending state is required before scheduling, but it must not prevent
      // stale delivered alerts from being removed after task/account changes.
      let deliveredCancelled = 0;
      try {
        const delivered = await notifications.getDeliveredNotifications();
        const staleDelivered = delivered.notifications.filter(item => item.extra && typeof item.extra === "object" &&
          item.extra.skarDeadlineAlert === true && (item.extra.skarAccountId !== accountId || !wantedIds.has(item.id)));
        if (staleDelivered.length) {
          await notifications.removeDeliveredNotificationsById({ ids: staleDelivered.map(item => item.id) });
          deliveredCancelled = staleDelivered.length;
        }
      } catch { /* Preserve the pending-query failure; the next reconciliation retries both collections. */ }
      return { ok: false, scheduled: 0, cancelled: deliveredCancelled, reason: "Android could not reconcile task deadline alerts." };
    }
    const ours = pending.notifications.filter(item => item.extra && typeof item.extra === "object" &&
      (item.extra as Record<string, unknown>).skarDeadlineAlert === true);
    const stale = ours.filter(item => item.extra?.skarAccountId !== accountId || !wantedIds.has(item.id));
    let pendingCancelled = 0;
    let pendingCleanupFailed = false;
    if (stale.length) {
      try {
        await notifications.cancel({ notifications: stale.map(item => ({ id: item.id })) });
        pendingCancelled = stale.length;
      } catch { pendingCleanupFailed = true; }
    }
    const delivered = await notifications.getDeliveredNotifications();
    const deliveredOurs = delivered.notifications.filter(item => item.extra && typeof item.extra === "object" &&
      item.extra.skarDeadlineAlert === true);
    const staleDelivered = deliveredOurs.filter(item => item.extra?.skarAccountId !== accountId || !wantedIds.has(item.id));
    const manifestKey = `karma:deadline-alert-manifest:${accountId}`;
    if (!settings.enabled) {
      if (staleDelivered.length) await notifications.removeDeliveredNotificationsById({ ids: staleDelivered.map(item => item.id) });
      try { storage.removeItem(manifestKey); } catch { /* Re-enabling still relies on native pending notification inspection. */ }
      return { ok: !pendingCleanupFailed, scheduled: 0, cancelled: pendingCancelled + staleDelivered.length,
        ...(pendingCleanupFailed ? { reason: "Android could not reconcile task deadline alerts." } : {}) };
    }
    const permission = await notifications.checkPermissions();
    if (permission.display !== "granted") {
      const cancelledIds = new Set(stale.map(item => item.id));
      const remaining = ours.filter(item => item.extra?.skarAccountId === accountId && !cancelledIds.has(item.id));
      if (remaining.length) {
        try {
          await notifications.cancel({ notifications: remaining.map(item => ({ id: item.id })) });
          pendingCancelled += remaining.length;
        } catch { pendingCleanupFailed = true; }
      }
      const deliveredForAccount = deliveredOurs.filter(item => item.extra?.skarAccountId === accountId);
      const deliveredToRemove = [...new Map([...staleDelivered, ...deliveredForAccount].map(item => [item.id, item])).values()];
      if (deliveredToRemove.length) await notifications.removeDeliveredNotificationsById({ ids: deliveredToRemove.map(item => item.id) });
      try { storage.removeItem(manifestKey); } catch { /* Permission recovery is best effort. */ }
      return { ok: false, scheduled: 0, cancelled: pendingCancelled + deliveredToRemove.length,
        reason: "Notification permission is disabled on this device." };
    }
    const pendingIds = new Set(ours.filter(item => item.extra?.skarAccountId === accountId).map(item => item.id));
    const deliveredIds = new Set(deliveredOurs.flatMap(item => item.extra?.skarAccountId === accountId ? [item.id] : []));
    const knownIds = readManifest(manifestKey, storage);
    if (pendingCleanupFailed) {
      if (staleDelivered.length) await notifications.removeDeliveredNotificationsById({ ids: staleDelivered.map(item => item.id) });
      return { ok: false, scheduled: 0, cancelled: pendingCancelled + staleDelivered.length,
        reason: "Android could not reconcile task deadline alerts." };
    }
    if (staleDelivered.length) await notifications.removeDeliveredNotificationsById({ ids: staleDelivered.map(item => item.id) });
    const missing = wanted.filter(alert => !pendingIds.has(alert.id) && !deliveredIds.has(alert.id) && !knownIds.has(alert.id));
    if (missing.length) await notifications.schedule({ notifications: missing.map(alert => ({
      id: alert.id,
      title: alert.kind === "overdue" ? "Task overdue" : "Task deadline",
      body: alert.kind === "overdue" ? `“${alert.title}” is still open.` : `“${alert.title}” is due in ${formatLead(alert.leadMinutes)}.`,
      schedule: { at: alert.at },
      autoCancel: true,
      extra: { skarDeadlineAlert: true, skarAccountId: accountId, skarTaskId: alert.taskId, skarAlertKind: alert.kind },
    })) });
    const nextManifest = new Set([...wantedIds].filter(id => pendingIds.has(id) || deliveredIds.has(id) || knownIds.has(id) || missing.some(alert => alert.id === id)));
    storage.setItem(manifestKey, JSON.stringify([...nextManifest]));
    return { ok: true, scheduled: missing.length, cancelled: pendingCancelled + staleDelivered.length };
  } catch {
    return { ok: false, scheduled: 0, cancelled: 0, reason: "Android could not reconcile task deadline alerts." };
  }
}

function makeAlert(accountId: string, task: DeadlineTask, dueAt: number, amount: number, kind: DeadlineAlert["kind"], at: number): DeadlineAlert {
  const identity = `${accountId}:${task.id}:${task.title.normalize("NFKC").trim()}:${dueAt}:${kind}:${amount}`;
  let hash = 2166136261;
  for (const char of identity) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return { id: 2_100_000_000 + ((hash >>> 0) % 47_000_000), taskId: task.id, title: task.title, body: "", at: new Date(at), kind, leadMinutes: amount };
}

function outsideQuietHours(timestamp: number, settings: DeadlineAlertSettings) {
  const start = clockMinutes(settings.quietHoursStart);
  const end = clockMinutes(settings.quietHoursEnd);
  if (start === end) return timestamp;
  const local = zonedParts(new Date(timestamp), settings.timeZone);
  const current = local.hour * 60 + local.minute;
  const quiet = start < end ? current >= start && current < end : current >= start || current < end;
  if (!quiet) return timestamp;
  const nextDay = start > end && current >= start;
  let day = Date.UTC(local.year, local.month - 1, local.day + (nextDay ? 1 : 0));
  for (let attempt = 0; attempt < 2; attempt++) {
    const date = new Date(day);
    const result = zonedInstant({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: Math.floor(end / 60), minute: end % 60 }, settings.timeZone);
    if (result !== null) return result;
    day += 86_400_000;
  }
  return timestamp;
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const value = Object.fromEntries(parts.map(item => [item.type, item.value]));
  return { year: Number(value.year), month: Number(value.month), day: Number(value.day), hour: Number(value.hour), minute: Number(value.minute) };
}

function zonedInstant(target: { year: number; month: number; day: number; hour: number; minute: number }, timeZone: string): number | null {
  const wanted = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute);
  let guess = wanted;
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = zonedParts(new Date(guess), timeZone);
    const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const delta = wanted - actual;
    if (!delta) return guess;
    guess += delta;
  }
  return null;
}

function validClock(value: unknown): value is string { return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value); }
function clockMinutes(value: string) { return Number(value.slice(0, 2)) * 60 + Number(value.slice(3)); }
function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}
function readManifest(key: string, storage: DeadlineAlertStorage) {
  try {
    const values: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return new Set(Array.isArray(values) ? values.filter(Number.isSafeInteger) as number[] : []);
  } catch { return new Set<number>(); }
}
function formatLead(minutes: number) {
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;
}
