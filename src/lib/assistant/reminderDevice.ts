import { Capacitor } from "@capacitor/core";
import { LocalNotifications, Weekday } from "@capacitor/local-notifications";
import { REVIEWED_REMINDER_ID_MIN, REVIEWED_REMINDER_ID_MAX, validReviewedScheduleIds, validateNotificationIds } from "./reminderNotificationIds";
export { validateNotificationIds } from "./reminderNotificationIds";
import type { ReviewedSchedulePort } from "./reminderScheduleHandoff";

export function supportsDeviceReminders() { return Capacitor.isNativePlatform(); }

export type ReminderDeviceResult = { ok: true; notificationId: number; notificationIds: number[]; deviceId: string } |
  { ok: false; error: string; notificationId: number; notificationIds: number[]; deviceId: string };

type ReminderNotificationAdapter = Pick<typeof LocalNotifications,
  "getPending" | "cancel" | "getDeliveredNotifications" | "removeDeliveredNotificationsById">;
export type ReminderNotificationCleanupDependencies = { isNative?: boolean; notifications?: ReminderNotificationAdapter; current?: () => boolean };

/** Remove only Karma reminders explicitly tagged for a different signed-in account. */
export async function cancelOtherAccountReminderNotifications(accountId: string, dependencies: ReminderNotificationCleanupDependencies = {}) {
  if (!accountId || !(dependencies.isNative ?? Capacitor.isNativePlatform())) return;
  const notifications = dependencies.notifications ?? LocalNotifications;
  try {
    const pending = await notifications.getPending();
    const stale = pending.notifications.filter(item => item.extra?.skarReminder === true && item.extra?.skarAccountId !== accountId);
    if (stale.length) await notifications.cancel({ notifications: stale.map(item => ({ id: item.id })) });
  } catch { /* Continue to delivered cleanup even if pending lookup/cancellation fails. */ }
  try {
    const delivered = await notifications.getDeliveredNotifications();
    const stale = delivered.notifications.filter(item => item.extra?.skarReminder === true && item.extra?.skarAccountId !== accountId);
    if (stale.length) await notifications.removeDeliveredNotificationsById({ ids: stale.map(item => item.id) });
  } catch { /* Account switching must not block app startup. */ }
}

const REMINDER_ACTION_TYPE = "karma-reminder-actions";
let actionTypesRegistered: Promise<void> | null = null;

function registerReminderActions() {
  actionTypesRegistered ??= LocalNotifications.registerActionTypes({ types: [{ id: REMINDER_ACTION_TYPE, actions: [
    { id: "snooze-10m", title: "Snooze 10 min" }, { id: "dismiss", title: "Dismiss" },
  ] }] }).then(() => {}).catch(error => { actionTypesRegistered = null; throw error; });
  return actionTypesRegistered;
}

export function reminderDeviceId() {
  const key = "karma-reminder-device-id";
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}

function notificationId() {
  const bytes = crypto.getRandomValues(new Uint32Array(1))[0];
  return (bytes % 2_000_000_000) + 1;
}

export async function scheduleDeviceReminder(input: { accountId: string; reminderId: string; title: string; scheduledAt: string; repeatDays?: string; notificationIds?: number[] }): Promise<ReminderDeviceResult> {
  if (!Capacitor.isNativePlatform()) return { ok: false, error: "Timed reminders are currently supported in the Android app only.", notificationId: 1, notificationIds: [1], deviceId: reminderDeviceId() };
  const when = new Date(input.scheduledAt);
  const requiredIds = (input.repeatDays?.split(",") ?? [""]).length + 1;
  if (input.notificationIds && !validateNotificationIds(input.notificationIds, requiredIds)) {
    return { ok: false, error: "That reminder has invalid local notification identifiers.", notificationId: 1, notificationIds: [1], deviceId: reminderDeviceId() };
  }
  const notificationIds = input.notificationIds
    ? [...input.notificationIds] : (input.repeatDays?.split(",") ?? [""]).map(() => notificationId());
  let snoozeNotificationId = input.notificationIds ? notificationIds.pop()! : notificationId();
  while (notificationIds.includes(snoozeNotificationId)) snoozeNotificationId = notificationId();
  notificationIds.push(snoozeNotificationId);
  const id = notificationIds[0];
  const deviceId = reminderDeviceId();
  if (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now()) return { ok: false, error: "That reminder time has passed. Choose a future time.", notificationId: id, notificationIds, deviceId };
  try {
    await registerReminderActions();
    let permission = await LocalNotifications.checkPermissions();
    if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
    if (permission.display !== "granted") return { ok: false, error: "Allow Karma notifications in Android settings before scheduling reminders.", notificationId: id, notificationIds, deviceId };
    const repeatDays = input.repeatDays === undefined ? undefined : input.repeatDays.split(",").map(Number);
    if (repeatDays?.some(day => !Number.isInteger(day) || day < 0 || day > 6) || new Set(repeatDays ?? []).size !== (repeatDays?.length ?? 0)) {
      return { ok: false, error: "That weekly reminder day is invalid.", notificationId: id, notificationIds, deviceId };
    }
    await LocalNotifications.schedule({ notifications: notificationIds.slice(0, repeatDays?.length ?? 1).map((notificationId, index) => ({
      id: notificationId,
      title: "Karma reminder",
      body: input.title,
      schedule: repeatDays === undefined ? { at: when } : {
        on: { weekday: ((repeatDays[index] ?? 0) + 1) as Weekday, hour: when.getHours(), minute: when.getMinutes() },
      },
      actionTypeId: REMINDER_ACTION_TYPE,
      extra: { reminderId: input.reminderId, skarReminder: true, skarAccountId: input.accountId, snoozeNotificationId },
      autoCancel: true,
    })) });
    return { ok: true, notificationId: id, notificationIds, deviceId };
  } catch {
    try { await LocalNotifications.cancel({ notifications: notificationIds.map(id => ({ id })) }); } catch { /* best-effort cleanup after partial plugin failure */ }
    return { ok: false, error: "Android could not schedule this notification. Check notification access and try again.", notificationId: id, notificationIds, deviceId };
  }
}

export async function snoozeDeviceReminder(input: { accountId: string; reminderId: string; title: string; notificationId: number; snoozedUntil: string }): Promise<boolean> {
  if (!Capacitor.isNativePlatform() || !input.reminderId || !Number.isSafeInteger(input.notificationId) || input.notificationId < 1) return false;
  const when = new Date(input.snoozedUntil);
  if (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now()) return false;
  try {
    await registerReminderActions();
    await LocalNotifications.schedule({ notifications: [{ id: input.notificationId, title: "Karma reminder",
      body: input.title, schedule: { at: when }, actionTypeId: REMINDER_ACTION_TYPE,
      extra: { reminderId: input.reminderId, skarReminder: true, skarAccountId: input.accountId, snoozeNotificationId: input.notificationId }, autoCancel: true }] });
    return true;
  } catch { return false; }
}

export type ReminderCancellationInput = { accountId: string; reminderId: string; deviceId: string; notificationIds: number[] };
export async function cancelDeviceReminder(input: ReminderCancellationInput,
  dependencies: ReminderNotificationCleanupDependencies = {}): Promise<boolean> {
  if (!(dependencies.isNative ?? Capacitor.isNativePlatform()) || !input.accountId || !input.reminderId ||
      !input.deviceId || input.deviceId !== reminderDeviceId() || !Array.isArray(input.notificationIds) ||
      input.notificationIds.length < 1 || input.notificationIds.length > 8 ||
      !validateNotificationIds(input.notificationIds, input.notificationIds.length)) return false;
  const notifications = dependencies.notifications ?? LocalNotifications;
  try {
    // Recheck caller-owned account/lease authority across each async native boundary.
    const current = dependencies.current ?? (() => true);
    if (!current()) return false;
    const requested = new Set(input.notificationIds);
    const pending = await notifications.getPending();
    if (!current()) return false;
    const delivered = await notifications.getDeliveredNotifications();
    if (!current()) return false;
    const matchingPending = pending.notifications.filter(item => requested.has(item.id));
    const matchingDelivered = delivered.notifications.filter(item => requested.has(item.id));
    const owned = (item: { extra?: Record<string, unknown> }) => item.extra?.skarReminder === true &&
      item.extra?.skarAccountId === input.accountId && item.extra?.reminderId === input.reminderId;
    if ([...matchingPending, ...matchingDelivered].some(item => !owned(item))) return false;
    if (matchingPending.length) {
      if (!current()) return false;
      await notifications.cancel({ notifications: matchingPending.map(item => ({ id: item.id })) });
      if (!current()) return false;
    }
    if (matchingDelivered.length) {
      if (!current()) return false;
      await notifications.removeDeliveredNotificationsById({ ids: matchingDelivered.map(item => item.id) });
    }
    return current();
  } catch { return false; }
}

/** Dedicated non-reusing ID range for reviewed schedules. Foreground only;
 * legacy reminder, Focus, contextual and deadline IDs use other ranges. */
export const reviewedReminderSchedulePort:ReviewedSchedulePort = {
  async allocate() {
    if(!Capacitor.isNativePlatform()) throw new Error("Android required");
    const key="karma-reviewed-reminder-notification-next-v1", raw=localStorage.getItem(key);
    const first=raw===null ? REVIEWED_REMINDER_ID_MIN : Number(raw);
    if(!Number.isSafeInteger(first) || first<REVIEWED_REMINDER_ID_MIN || first+1>REVIEWED_REMINDER_ID_MAX) throw new Error("Reviewed notification IDs unavailable");
    // Synchronous allocation in the active foreground runtime; gaps are safe.
    localStorage.setItem(key,String(first+2));
    return {deviceId:reminderDeviceId(),notificationIds:[first,first+1]};
  },
  async schedule(input,current) {
    const when=new Date(input.scheduledAt);
    const live=()=>current() && Capacitor.isNativePlatform() && reminderDeviceId()===input.deviceId && Number.isFinite(when.getTime()) && when.getTime()>Date.now();
    if(!validReviewedScheduleIds(input.notificationIds) || !live()) return false;
    try {
      await registerReminderActions();
      if(!live()) return false;
      let permission=await LocalNotifications.checkPermissions();
      if(!live()) return false;
      if(permission.display!=="granted") permission=await LocalNotifications.requestPermissions();
      if(permission.display!=="granted" || !live()) return false;
      const pending=await LocalNotifications.getPending();
      if(!live() || pending.notifications.some((n:{id:number})=>input.notificationIds.includes(n.id))) return false;
      const delivered=await LocalNotifications.getDeliveredNotifications();
      if(!live() || delivered.notifications.some((n:{id:number})=>input.notificationIds.includes(n.id))) return false;
      const [id,snoozeNotificationId]=input.notificationIds;
      const result=await LocalNotifications.schedule({notifications:[{id,title:"Karma reminder",body:input.title,schedule:{at:when},actionTypeId:REMINDER_ACTION_TYPE,
        extra:{reminderId:input.reminderId,skarReminder:true,skarAccountId:input.accountId,snoozeNotificationId},autoCancel:true}]});
      // No replay or blind cancellation if the native acknowledgement was lost.
      return live() && result.notifications.length===1 && result.notifications[0].id===id;
    } catch { return false; }
  },
};
