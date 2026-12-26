import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";

type RuleSchedule = { id: string; accountId: string; triggerType: "DAY_START" | "DAY_END" | "WEEK_REVIEW"; title: string; body: string; renderBody?: (occursAt: Date) => string; triggerTime: string; weekdays: number[]; timeZone: string; quietHoursStart: string | null; quietHoursEnd: string | null; enabled: boolean; expiresAt: string | null };
type RuleNotice = { ruleId: string; eventKey: string; title: string; body: string };
type RuleNotificationCleanupAdapter = Pick<typeof LocalNotifications, "getPending" | "cancel" | "getDeliveredNotifications" | "removeDeliveredNotificationsById">;
export type RuleNotificationCleanupDependencies = { isNative?: boolean; notifications?: RuleNotificationCleanupAdapter };
const NOTIFICATION_BASE = 1_300_000_000;

export function supportsAssistantRuleNotifications() { return Capacitor.isNativePlatform(); }

function notificationId(ruleId: string, weekday: number, slot = 0) {
  let hash = 2166136261;
  for (const char of `${ruleId}:${weekday}:${slot}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return NOTIFICATION_BASE + ((hash >>> 0) % 700_000_000);
}

export async function synchronizeScheduledRule(rule: RuleSchedule): Promise<{ ok: boolean; error?: string }> {
  if (!Capacitor.isNativePlatform()) return { ok: false, error: "Scheduled notifications are supported in the Android app only." };
  try {
    await LocalNotifications.cancel({ notifications: Array.from({ length: 28 }, (_, index) => ({ id: notificationId(rule.id, Math.floor(index / 4), index % 4) })) });
    if (!rule.enabled || rule.expiresAt && new Date(rule.expiresAt).getTime() <= Date.now()) return { ok: true };
    const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    if (deviceTimeZone !== rule.timeZone) return { ok: false, error: `Rule timezone (${rule.timeZone}) differs from this device (${deviceTimeZone}).` };
    let permission = await LocalNotifications.checkPermissions();
    if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
    if (permission.display !== "granted") return { ok: false, error: "Notification permission is not enabled on this device." };
    const [hour, minute] = rule.triggerTime.split(":").map(Number);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || rule.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
      return { ok: false, error: "The saved schedule is invalid." };
    }
    const expiry = rule.expiresAt ? new Date(rule.expiresAt).getTime() : Infinity;
    const quietStart = rule.quietHoursStart ? clockMinutes(rule.quietHoursStart) : null;
    const quietEnd = rule.quietHoursEnd ? clockMinutes(rule.quietHoursEnd) : null;
    const isQuiet = (value: number) => quietStart !== null && quietEnd !== null &&
      (quietStart < quietEnd ? value >= quietStart && value < quietEnd : value >= quietStart || value < quietEnd);
    const notifications = rule.weekdays.flatMap(day => nextOccurrences(day, hour, minute, 4)
      .filter(date => date.getTime() <= expiry && !isQuiet(hour * 60 + minute))
      .map((date, slot) => {
        const eventKey = `${rule.triggerType}:${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}:${day}`;
        return { id: notificationId(rule.id, day, slot), title: rule.title, body: rule.renderBody?.(date) ?? rule.body,
          schedule: { at: date }, autoCancel: true, extra: { skarRuleId: rule.id, skarAccountId: rule.accountId, skarEventKey: eventKey, skarTriggerType: rule.triggerType, day } };
      }));
    if (notifications.length) await LocalNotifications.schedule({ notifications });
    return { ok: true };
  } catch { return { ok: false, error: "Android could not schedule this rule. Check notification and battery settings." }; }
}

export async function cancelStaleRuleNotifications(accountId: string, activeRuleIds: Set<string>, dependencies: RuleNotificationCleanupDependencies = {}) {
  if (!accountId || !(dependencies.isNative ?? Capacitor.isNativePlatform())) return;
  const notifications = dependencies.notifications ?? LocalNotifications;
  const isStaleRuleNotification = (item: { extra?: unknown }) => {
    const extra = item.extra && typeof item.extra === "object" ? item.extra as Record<string, unknown> : {};
    return typeof extra.skarRuleId === "string" && (extra.skarAccountId !== accountId || !activeRuleIds.has(extra.skarRuleId));
  };
  try {
    const pending = await notifications.getPending();
    const stale = pending.notifications.filter(isStaleRuleNotification).map(item => ({ id: item.id }));
    if (stale.length) await notifications.cancel({ notifications: stale });
  } catch { /* Continue delivered cleanup when pending reconciliation is temporarily unavailable. */ }
  try {
    const delivered = await notifications.getDeliveredNotifications();
    const stale = delivered.notifications.filter(isStaleRuleNotification).map(item => ({ id: item.id }));
    if (stale.length) await notifications.removeDeliveredNotificationsById({ ids: stale.map(item => item.id) });
  } catch { /* Rule cleanup is retried on the next sync or app resume. */ }
}

function clockMinutes(value: string) { return Number(value.slice(0, 2)) * 60 + Number(value.slice(3)); }

function nextOccurrences(weekday: number, hour: number, minute: number, count: number) {
  const date = new Date();
  const days = (weekday - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + days); date.setHours(hour, minute, 0, 0);
  if (date.getTime() <= Date.now()) date.setDate(date.getDate() + 7);
  return Array.from({ length: count }, (_, index) => { const result = new Date(date); result.setDate(result.getDate() + index * 7); return result; });
}

export async function deliverRuleNotices(notices: RuleNotice[], account: string) {
  if (!notices.length) return;
  let permission = await LocalNotifications.checkPermissions();
  if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
  for (const notice of notices) {
    let state: "SCHEDULED" | "FAILED" = "FAILED";
    let outcome = "Notification permission is not enabled on this device.";
    if (permission.display === "granted") {
      try {
        await LocalNotifications.schedule({ notifications: [{ id: notificationId(notice.ruleId, 7), title: notice.title,
          body: notice.body, schedule: { at: new Date(Date.now() + 1000) }, autoCancel: true,
          extra: { skarRuleId: notice.ruleId, skarAccountId: account, skarEventKey: notice.eventKey } }] });
        state = "SCHEDULED"; outcome = "Scheduled on this device; delivery is not confirmed by Android.";
      } catch { outcome = "Android could not schedule this notification."; }
    }
    await fetch("/api/assistant/rules/events/receipt", { method: "POST", headers: {
      "Content-Type": "application/json", "X-Karma-Account": account,
    }, body: JSON.stringify({ ruleId: notice.ruleId, eventKey: notice.eventKey, state, outcome }) }).catch(() => {});
  }
}
