"use client";

import { useCallback, useEffect, useState } from "react";
import { TODAY_BRIEFING_TOKEN } from "@/lib/assistant/dailyBriefing";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { readDeadlineAlertSettings, writeDeadlineAlertSettings, type DeadlineAlertSettings } from "@/lib/assistant/taskDeadlineNotifications";

type RuleEvent = { id: string; state: string; outcome: string | null; occurredAt: string; completedAt: string | null };
type Rule = { id: string; name: string; triggerType: "DAY_START" | "DAY_END" | "WEEK_REVIEW" | "FOCUS_STARTED" | "FOCUS_ENDED"; notificationTitle: string; notificationBody: string;
  timeZone: string; triggerTime: string | null; weekdays: number[]; quietHoursStart: string | null; quietHoursEnd: string | null;
  maxPerDay: number; enabled: boolean; expiresAt: string | null; version: number; events: RuleEvent[] };
type Draft = { name: string; triggerType: Rule["triggerType"]; notificationTitle: string; notificationBody: string;
  timeZone: string; triggerTime: string; weekdays: number[]; quietHoursStart: string; quietHoursEnd: string; maxPerDay: number; expiresAt: string };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const scheduled = (trigger: Rule["triggerType"]) => trigger === "DAY_START" || trigger === "DAY_END" || trigger === "WEEK_REVIEW";
const triggerName = (trigger: Rule["triggerType"]) => ({ DAY_START: "Morning briefing", DAY_END: "Evening review", WEEK_REVIEW: "Weekly review", FOCUS_STARTED: "Focus start", FOCUS_ENDED: "Focus end" })[trigger];
const initialDraft = (): Draft => ({ name: "", triggerType: "DAY_START", notificationTitle: "Good morning", notificationBody: "Your day is ready. Check today's tasks when you have a moment.",
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", triggerTime: "08:00", weekdays: [1, 2, 3, 4, 5], quietHoursStart: "22:00", quietHoursEnd: "07:00", maxPerDay: 1, expiresAt: "" });

export default function AssistantRuleSettings({ userId }: { userId: string }) {
  return <AccountRuleSettings key={userId} userId={userId} />;
}

function AccountRuleSettings({ userId }: { userId: string }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [editing, setEditing] = useState<{ id: string; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [deviceFeedback, setDeviceFeedback] = useState("");
  const [deadlineAlerts, setDeadlineAlerts] = useState<DeadlineAlertSettings>(() => readDeadlineAlertSettings(userId));



  const request = useCallback(async (method = "GET", body?: Record<string, unknown>) => {
    const response = await fetch("/api/assistant/rules", { method, cache: "no-store", headers: {
      "Content-Type": "application/json", "X-Karma-Account": userId,
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? "Could not complete this rule action.");
    return data;
  }, [userId]);

  const reload = useCallback(async () => {
    const data = await request();
    setRules(Array.isArray(data.rules) ? data.rules : []);
  }, [request]);

  useEffect(() => {
    const refresh = (event?: Event) => {
      const kinds = (event as CustomEvent<{ kinds?: string[] }> | undefined)?.detail?.kinds ?? ["*"];
      if (event && !kinds.some(kind => kind === "*" || kind.startsWith("AssistantRule"))) return;
      void reload().catch(error => setFeedback(error instanceof Error ? error.message : "Could not refresh rules."));
    };
    refresh();
    window.addEventListener("karma:shared-state-invalidated", refresh);
    return () => window.removeEventListener("karma:shared-state-invalidated", refresh);
  }, [reload]);
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ ok: boolean; message: string }>).detail;
      if (!detail || typeof detail.message !== "string") return;
      setDeviceFeedback(detail.ok ? "Android schedules are refreshed on this device." : detail.message);
    };
    window.addEventListener("karma:assistant-rule-schedule-status", receive);
    return () => window.removeEventListener("karma:assistant-rule-schedule-status", receive);
  }, []);

  function beginEdit(rule: Rule) {
    setEditing({ id: rule.id, version: rule.version });
    setDraft({ name: rule.name, triggerType: rule.triggerType, notificationTitle: rule.notificationTitle, notificationBody: rule.notificationBody,
      timeZone: scheduled(rule.triggerType) ? (Intl.DateTimeFormat().resolvedOptions().timeZone || rule.timeZone) : rule.timeZone, triggerTime: rule.triggerTime ?? "08:00", weekdays: rule.weekdays, quietHoursStart: rule.quietHoursStart ?? "",
      quietHoursEnd: rule.quietHoursEnd ?? "", maxPerDay: rule.maxPerDay, expiresAt: rule.expiresAt ? rule.expiresAt.slice(0, 10) : "" });
    setFeedback("");
  }

  function definition() {
    return { ...draft, triggerTime: scheduled(draft.triggerType) ? draft.triggerTime : null,
      weekdays: scheduled(draft.triggerType) ? draft.weekdays : [],
      quietHoursStart: draft.quietHoursStart || null, quietHoursEnd: draft.quietHoursEnd || null,
      expiresAt: draft.expiresAt ? new Date(`${draft.expiresAt}T23:59:59`).toISOString() : null };
  }

  function insertTodayBriefing() {
    setDraft(value => ({ ...value, notificationBody: value.notificationBody.includes(TODAY_BRIEFING_TOKEN)
      ? value.notificationBody : `${value.notificationBody.trim()} ${TODAY_BRIEFING_TOKEN}`.trim() }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setFeedback("");
    try {
      const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      if (scheduled(draft.triggerType) && draft.timeZone !== deviceTimeZone) {
        throw new Error(`Scheduled notifications currently use this device's time zone (${deviceTimeZone}). Update the time zone to match before saving.`);
      }
      if (editing) await request("PUT", { ...editing, definition: definition(), confirmed: true });
      else await request("POST", { definition: definition(), confirmed: true });
      setEditing(null); setDraft(initialDraft()); await reload(); window.dispatchEvent(new Event("karma:assistant-rules-updated")); setFeedback("Rule saved with your notification message and schedule.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not save this rule."); }
    finally { setBusy(false); }
  }

  async function toggle(rule: Rule) {
    setBusy(true); setFeedback("");
    try { await request("PATCH", { id: rule.id, expectedVersion: rule.version, enabled: !rule.enabled }); await reload(); window.dispatchEvent(new Event("karma:assistant-rules-updated")); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Could not change this rule."); }
    finally { setBusy(false); }
  }

  async function remove(rule: Rule) {
    if (!window.confirm(`Remove “${rule.name}”? Existing audit history will be retained.`)) return;
    setBusy(true); setFeedback("");
    try { await request("DELETE", { id: rule.id, expectedVersion: rule.version, confirmed: true }); await reload(); window.dispatchEvent(new Event("karma:assistant-rules-updated")); setFeedback("Rule removed and disabled. Its audit history is retained."); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Could not remove this rule."); }
    finally { setBusy(false); }
  }

  return <section className="mt-4 border-t border-line pt-4 text-sm">
    <section className="mb-4 border-b border-line pb-4">
      <h3 className="font-semibold">Task deadline alerts</h3>
      <p className="my-2 text-xs text-ink2">Opt in on this Android device to schedule alerts for open tasks with deadlines. Alerts reconcile from this account’s synced task list and are cancelled when a task is completed, deleted, or its deadline changes. This is separate from the morning briefing.</p>
      <label className="flex min-h-10 items-center gap-2 text-xs">
        <input type="checkbox" checked={deadlineAlerts.enabled} onChange={event => setDeadlineAlerts(value => ({ ...value, enabled: event.target.checked }))} />
        Enable deadline alerts on this device
      </label>
      <label className="flex min-h-10 items-center gap-2 text-xs"><input type="checkbox" checked={deadlineAlerts.suggestionsEnabled}
        onChange={event => setDeadlineAlerts(value => ({ ...value, suggestionsEnabled: event.target.checked }))} />
        Allow up to 3 timely task and Focus suggestions per local day</label>
      <div className="grid gap-2 sm:grid-cols-2">
        <fieldset className="grid gap-1 text-xs"><legend>Notify before deadline</legend>
          {[15, 60, 1440].map(minutes => <label key={minutes} className="flex items-center gap-2"><input type="checkbox" checked={deadlineAlerts.leadMinutes.includes(minutes)} onChange={event => setDeadlineAlerts(value => ({ ...value,
            leadMinutes: event.target.checked ? [...value.leadMinutes, minutes] : value.leadMinutes.filter(item => item !== minutes) }))} />
            {minutes === 1440 ? "1 day" : minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`}</label>)}
        </fieldset>
        <div className="grid gap-2">
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={deadlineAlerts.overdue} onChange={event => setDeadlineAlerts(value => ({ ...value, overdue: event.target.checked }))} />
            Send one overdue alert for each still-open task</label>
          {deadlineAlerts.overdue && <label className="grid gap-1 text-xs">Alert after deadline<select className="chip r-md min-h-10 px-2" value={deadlineAlerts.overdueAfterMinutes} onChange={event => setDeadlineAlerts(value => ({ ...value, overdueAfterMinutes: Number(event.target.value) }))}>
            <option value={15}>15 minutes</option><option value={60}>1 hour</option><option value={180}>3 hours</option><option value={1440}>1 day</option></select></label>}
          <div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-xs">Quiet from<input className="chip r-md min-h-10 px-2" type="time" value={deadlineAlerts.quietHoursStart} onChange={event => setDeadlineAlerts(value => ({ ...value, quietHoursStart: event.target.value }))} /></label>
            <label className="grid gap-1 text-xs">Quiet until<input className="chip r-md min-h-10 px-2" type="time" value={deadlineAlerts.quietHoursEnd} onChange={event => setDeadlineAlerts(value => ({ ...value, quietHoursEnd: event.target.value }))} /></label></div>
        </div>
      </div>
      <button type="button" className="chip r-md mt-2 min-h-10 px-3 text-xs font-semibold" onClick={async () => {
        try {
          const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
          const value = { ...deadlineAlerts, timeZone };
          let permissionDenied = false;
          if (Capacitor.isNativePlatform() && (value.enabled || value.suggestionsEnabled)) {
            let permission = await LocalNotifications.checkPermissions();
            if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
            permissionDenied = permission.display !== "granted";
          }
          writeDeadlineAlertSettings(userId, value); setDeadlineAlerts(value);
          window.dispatchEvent(new Event("karma:task-deadline-settings-changed"));
          setDeviceFeedback(permissionDenied ? "Settings saved, but Android notification permission is off. Enable notifications in Android settings." :
            value.enabled || value.suggestionsEnabled ? "Alerts and suggestions will reconcile from synced tasks on this Android device." : "Task deadline alerts and contextual suggestions are off on this device.");
        } catch { setDeviceFeedback("Could not save task deadline alert settings on this device."); }
      }}>Save deadline alert settings</button>
    </section>
    <h3 className="font-semibold">Proactive rules</h3>
    <p className="my-2 text-xs text-ink2">Rules are opt-in, account-scoped notifications. Android schedules the next four occurrences per selected weekday when the app opens or reconnects, then refreshes on the next sync. Focus rules are checked when the app observes a timer starting or completing. Quiet hours, frequency caps, expiry, and disable controls apply. Web can only evaluate events while open; this is not an always-on AI loop or cross-device push service.</p>
    {deviceFeedback && <p role="status" className="mb-2 text-xs text-ink2">Device schedule: {deviceFeedback}</p>}
    {rules.length > 0 && <ul className="grid max-h-56 gap-2 overflow-y-auto">{rules.map(rule => <li key={rule.id} className="chip r-md grid gap-2 p-2 text-xs">
      <div className="flex items-start justify-between gap-2"><div><strong>{rule.name}</strong><span className="ml-2 text-ink2">{rule.enabled ? "enabled" : "disabled"} · {scheduled(rule.triggerType) ? `${triggerName(rule.triggerType)} · ${rule.triggerTime} ${rule.timeZone}` : rule.triggerType === "FOCUS_STARTED" ? "when focus starts" : "when focus ends"}</span>
        <p className="mt-1 text-ink2">{rule.notificationBody} · cap {rule.maxPerDay}/day{rule.expiresAt ? ` · until ${new Date(rule.expiresAt).toLocaleDateString()}` : ""}</p></div>
        <button type="button" className="underline" disabled={busy} onClick={() => void toggle(rule)}>{rule.enabled ? "Disable" : "Enable"}</button></div>
      <div className="flex flex-wrap gap-3"><button type="button" className="underline" disabled={busy} onClick={() => beginEdit(rule)}>Edit</button>
        <button type="button" className="text-rosy underline" disabled={busy} onClick={() => void remove(rule)}>Remove</button></div>
      {rule.events.length > 0 && <details><summary className="cursor-pointer text-ink2">Recent rule history</summary><ul className="mt-1 grid gap-1">{rule.events.map(item => <li key={item.id}>{new Date(item.occurredAt).toLocaleString()} · {item.state.toLowerCase()} · {item.outcome ?? "No detail"}</li>)}</ul></details>}
    </li>)}</ul>}
    <form onSubmit={event => void save(event)} className="mt-3 grid gap-2 rounded-xl border border-line p-3">
      <h4 className="font-medium">{editing ? `Edit ${draft.name}` : "Create a notification rule"}</h4>
      <label className="grid gap-1 text-xs">Rule name<input className="chip r-md min-h-10 px-2 text-base" maxLength={80} required value={draft.name} onChange={event => setDraft(value => ({ ...value, name: event.target.value }))} placeholder="Weekday morning briefing" /></label>
      <label className="grid gap-1 text-xs">Trigger<select className="chip r-md min-h-10 px-2" value={draft.triggerType} onChange={event => setDraft(value => ({ ...value, triggerType: event.target.value as Draft["triggerType"] }))}>
        <option value="DAY_START">Morning briefing</option><option value="DAY_END">Evening review</option><option value="WEEK_REVIEW">Weekly review</option><option value="FOCUS_STARTED">Focus session started</option><option value="FOCUS_ENDED">Focus session finished</option></select></label>
      {scheduled(draft.triggerType) && <>
        <label className="grid gap-1 text-xs">Local time<input className="chip r-md min-h-10 px-2" type="time" required value={draft.triggerTime} onChange={event => setDraft(value => ({ ...value, triggerTime: event.target.value }))} /></label>
        <fieldset className="grid gap-2"><legend className="text-xs">Days</legend><div className="flex flex-wrap gap-2">{DAYS.map((day, index) => <label key={day} className="chip r-md flex min-h-9 items-center gap-1 px-2 text-xs"><input type="checkbox" checked={draft.weekdays.includes(index)} onChange={event => setDraft(value => ({ ...value, weekdays: event.target.checked ? [...value.weekdays, index].sort() : value.weekdays.filter(item => item !== index) }))} />{day}</label>)}</div></fieldset>
      </>}
      <label className="grid gap-1 text-xs">Time zone<input className="chip r-md min-h-10 px-2" maxLength={80} required value={draft.timeZone} onChange={event => setDraft(value => ({ ...value, timeZone: event.target.value }))} /></label>
      <div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-xs">Quiet from<input className="chip r-md min-h-10 px-2" type="time" value={draft.quietHoursStart} onChange={event => setDraft(value => ({ ...value, quietHoursStart: event.target.value }))} /></label>
        <label className="grid gap-1 text-xs">Quiet until<input className="chip r-md min-h-10 px-2" type="time" value={draft.quietHoursEnd} onChange={event => setDraft(value => ({ ...value, quietHoursEnd: event.target.value }))} /></label></div>
      <label className="grid gap-1 text-xs">Maximum notifications per day<input className="chip r-md min-h-10 px-2" type="number" min={1} max={5} value={draft.maxPerDay} onChange={event => setDraft(value => ({ ...value, maxPerDay: Number(event.target.value) }))} /></label>
      <label className="grid gap-1 text-xs">Notification title<input className="chip r-md min-h-10 px-2" maxLength={80} required value={draft.notificationTitle} onChange={event => setDraft(value => ({ ...value, notificationTitle: event.target.value }))} /></label>
      <label className="grid gap-1 text-xs">Notification message<textarea className="chip r-md min-h-16 p-2" maxLength={240} required value={draft.notificationBody} onChange={event => setDraft(value => ({ ...value, notificationBody: event.target.value }))} /></label>
      {draft.triggerType === "DAY_START" && <div className="grid gap-1 text-xs text-ink2">
        <button type="button" className="justify-self-start underline" onClick={insertTodayBriefing}>Include today’s task summary</button>
        <span>Uses this account’s cached tasks when Android refreshes the schedule. It can be stale until the next successful sync.</span>
      </div>}
      <label className="grid gap-1 text-xs">Expiry (optional)<input className="chip r-md min-h-10 px-2" type="date" value={draft.expiresAt} onChange={event => setDraft(value => ({ ...value, expiresAt: event.target.value }))} /></label>
      <div className="flex flex-wrap gap-2"><button className="chip r-md min-h-10 px-3 text-xs font-semibold" disabled={busy} type="submit">{editing ? "Save rule" : "Confirm and save"}</button>
        {editing && <button type="button" className="chip r-md min-h-10 px-3 text-xs" onClick={() => { setEditing(null); setDraft(initialDraft()); }}>Cancel</button>}</div>
    </form>
    {feedback && <p role="status" className="mt-2 text-xs text-ink2">{feedback}</p>}
  </section>;
}
