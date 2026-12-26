import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { buildContextualSuggestion, type ContextTask } from "./contextualAssistance";
import type { DeadlineAlertSettings } from "./taskDeadlineNotifications";

type SuggestionLog = { day: string; keys: string[] };
const fallbackLogs = new Map<string, SuggestionLog>();

type ContextSuggestionNotificationAdapter = Pick<typeof LocalNotifications,
  "getPending" | "cancel" | "getDeliveredNotifications" | "removeDeliveredNotificationsById">;
export type ContextSuggestionCleanupDependencies = { isNative?: boolean; notifications?: ContextSuggestionNotificationAdapter };

export async function cancelOtherAccountContextSuggestions(accountId: string, dependencies: ContextSuggestionCleanupDependencies = {}) {
  if (!accountId || !(dependencies.isNative ?? Capacitor.isNativePlatform())) return;
  const notifications = dependencies.notifications ?? LocalNotifications;
  try {
    const pending = await notifications.getPending();
    const stalePending = pending.notifications.filter(item => item.extra?.skarContextSuggestion === true && item.extra?.skarAccountId !== accountId);
    if (stalePending.length) await notifications.cancel({ notifications: stalePending.map(item => ({ id: item.id })) });
  } catch { /* Continue to delivered cleanup even if pending cleanup fails. */ }
  try {
    const delivered = await notifications.getDeliveredNotifications();
    const staleDelivered = delivered.notifications.filter(item => item.extra?.skarContextSuggestion === true && item.extra?.skarAccountId !== accountId);
    if (staleDelivered.length) await notifications.removeDeliveredNotificationsById({ ids: staleDelivered.map(item => item.id) });
  } catch { /* Account switching should not make dashboard startup fail. */ }
}

export async function deliverContextualSuggestion(input: {
  accountId: string;
  event: "sync" | "focus-completed";
  tasks: ContextTask[];
  settings: DeadlineAlertSettings;
  focusTaskId?: string | null;
  now?: number;
}) {
  if (!Capacitor.isNativePlatform()) return { delivered: false, reason: "Suggestions are device notifications and are unavailable on this platform." };
  if (!input.settings.suggestionsEnabled) return { delivered: false, reason: "Context suggestions are disabled." };
  const now = input.now ?? Date.now();
  if (isQuiet(now, input.settings)) return { delivered: false, reason: "Quiet hours are active." };
  const suggestion = buildContextualSuggestion({ event: input.event, tasks: input.tasks, timeZone: input.settings.timeZone, now, focusTaskId: input.focusTaskId });
  if (!suggestion) return { delivered: false, reason: "No timely suggestion is available." };
  const day = localDayKey(now, input.settings.timeZone);
  const key = `karma:context-suggestions:${input.accountId}`;
  const log = readLog(key, day);
  if (log.keys.includes(suggestion.key)) return { delivered: false, reason: "This suggestion was already shown." };
  if (log.keys.length >= 3) return { delivered: false, reason: "The daily suggestion limit has been reached." };
  const permission = await LocalNotifications.checkPermissions();
  if (permission.display !== "granted") return { delivered: false, reason: "Notification permission is disabled." };
  try {
    await LocalNotifications.schedule({ notifications: [{ id: notificationId(input.accountId, suggestion.key), title: suggestion.title,
      body: suggestion.body, schedule: { at: new Date(now + 1_000) }, autoCancel: true,
      extra: { skarContextSuggestion: true, skarAccountId: input.accountId, skarSuggestionKey: suggestion.key } }] });
    const nextLog = { day, keys: [...log.keys, suggestion.key].slice(-3) } satisfies SuggestionLog;
    fallbackLogs.set(key, nextLog);
    try { localStorage.setItem(key, JSON.stringify(nextLog)); } catch { /* In-memory dedupe still protects this app session. */ }
    return { delivered: true, suggestion };
  } catch { return { delivered: false, reason: "Android could not show this suggestion." }; }
}

function readLog(key: string, day: string): SuggestionLog {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<SuggestionLog> | null;
    return value?.day === day && Array.isArray(value.keys) ? { day, keys: value.keys.filter(item => typeof item === "string").slice(-3) } : { day, keys: [] };
  } catch {
    const fallback = fallbackLogs.get(key);
    return fallback?.day === day ? fallback : { day, keys: [] };
  }
}

function notificationId(accountId: string, key: string) {
  let hash = 2166136261;
  for (const char of `${accountId}:${key}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return 2_050_000_000 + ((hash >>> 0) % 40_000_000);
}

function isQuiet(timestamp: number, settings: DeadlineAlertSettings) {
  const current = new Intl.DateTimeFormat("en", { timeZone: settings.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(timestamp));
  const value = Number(current.slice(0, 2)) * 60 + Number(current.slice(3));
  const start = Number(settings.quietHoursStart.slice(0, 2)) * 60 + Number(settings.quietHoursStart.slice(3));
  const end = Number(settings.quietHoursEnd.slice(0, 2)) * 60 + Number(settings.quietHoursEnd.slice(3));
  return start === end ? false : start < end ? value >= start && value < end : value >= start || value < end;
}

function localDayKey(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(timestamp));
  const value = Object.fromEntries(parts.map(item => [item.type, item.value]));
  return `${value.year}-${value.month}-${value.day}`;
}
