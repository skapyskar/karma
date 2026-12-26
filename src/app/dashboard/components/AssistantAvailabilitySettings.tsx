"use client";

import { useEffect, useState } from "react";
import type { WeeklyAvailabilityProfile } from "@/lib/assistant/weeklyAvailability";

type Window = { start: string; end: string };
type Override = { date: string; windows: Window[] };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const emptyWeek = () => DAYS.map(() => [] as Window[]);
function today(timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${value.year}-${value.month}-${value.day}`;
  } catch { return new Date().toISOString().slice(0, 10); }
}

export default function AssistantAvailabilitySettings({ userId }: { userId: string }) {
  const [timeZone, setTimeZone] = useState("UTC");
  const [week, setWeek] = useState<Window[][]>(emptyWeek);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
    try {
      const response = await fetch("/api/assistant/availability", { headers: { "X-Karma-Account": userId }, cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error ?? "Could not load availability.");
      const profile = data.profile as WeeklyAvailabilityProfile | null;
      if (profile) {
        setTimeZone(profile.timeZone);
        const next = emptyWeek();
        for (const rule of profile.weeklyWindows) for (const day of rule.days) next[day].push({ start: rule.start, end: rule.end });
        setWeek(next);
        setOverrides(profile.dateOverrides.map(item => ({ date: item.date, windows: item.windows.map(window => ({ ...window })) })));
      } else {
        setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
      }
      setFeedback("");
    } catch (error) { if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : "Could not load availability."); }
    }
    void load();
    return () => controller.abort();
  }, [userId]);

  function updateWeekly(day: number, index: number, key: keyof Window, value: string) {
    setWeek(current => current.map((windows, dayIndex) => dayIndex !== day ? windows : windows.map((window, itemIndex) => itemIndex !== index ? window : { ...window, [key]: value })));
  }

  function updateOverride(overrideIndex: number, windowIndex: number, key: keyof Window, value: string) {
    setOverrides(current => current.map((item, index) => index !== overrideIndex ? item : ({ ...item, windows: item.windows.map((window, wi) => wi !== windowIndex ? window : { ...window, [key]: value }) })));
  }

  async function save() {
    setBusy(true); setFeedback("");
    const weeklyWindows = week.flatMap((windows, day) => windows.map(window => ({ days: [day], ...window })));
    const profile: WeeklyAvailabilityProfile = { version: 1, timeZone: timeZone.trim(), weeklyWindows, dateOverrides: overrides };
    try {
      const response = await fetch("/api/assistant/availability", { method: "PUT", headers: {
        "Content-Type": "application/json", "X-Karma-Account": userId,
      }, body: JSON.stringify({ profile }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not save availability.");
      setFeedback("Weekly availability saved. Skar will use it when planning schedules.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not save availability."); }
    finally { setBusy(false); }
  }

  return <section className="mt-4 border-t border-line pt-4 text-sm">
    <h3 className="font-semibold">Weekly availability</h3>
    <p className="my-2 text-xs text-ink2">Set when Skar may schedule flexible tasks. Class periods and existing tasks stay fixed. Leave a day empty to make it unavailable; date overrides can add a holiday or replace that day’s hours. Overnight windows are supported.</p>
    <label className="grid gap-1 text-xs">Time zone
      <input className="chip r-md min-h-10 px-2 text-sm" value={timeZone} onChange={event => setTimeZone(event.target.value)} placeholder="Asia/Kolkata" maxLength={80} />
    </label>
    <div className="mt-3 grid gap-2">
      {week.map((windows, day) => <fieldset key={DAYS[day]} className="chip r-md grid gap-2 p-2">
        <legend className="px-1 text-xs font-semibold">{DAYS[day]}</legend>
        {windows.map((window, index) => <div key={index} className="flex flex-wrap items-center gap-2">
          <input aria-label={`${DAYS[day]} start time`} className="chip r-md min-h-9 px-2 text-xs" type="time" value={window.start} onChange={event => updateWeekly(day, index, "start", event.target.value)} />
          <span className="text-ink2">to</span>
          <input aria-label={`${DAYS[day]} end time`} className="chip r-md min-h-9 px-2 text-xs" type="time" value={window.end} onChange={event => updateWeekly(day, index, "end", event.target.value)} />
          <button type="button" className="text-rosy underline" onClick={() => setWeek(current => current.map((list, i) => i === day ? list.filter((_, wi) => wi !== index) : list))}>Remove</button>
        </div>)}
        <button type="button" className="justify-self-start text-xs underline" onClick={() => setWeek(current => current.map((list, i) => i === day ? [...list, { start: "09:00", end: "17:00" }] : list))}>+ Add window</button>
      </fieldset>)}
    </div>
    <div className="mt-4 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2"><h4 className="font-semibold">Date overrides</h4>
        <button type="button" className="chip r-md min-h-9 px-2 text-xs" onClick={() => setOverrides(current => [...current, { date: today(timeZone), windows: [] }])}>Add date</button>
      </div>
      <p className="my-2 text-xs text-ink2">An override with no windows blocks that date; add one or more periods to replace the regular hours.</p>
      <div className="grid max-h-44 gap-2 overflow-y-auto">
        {overrides.map((item, index) => <fieldset key={`${index}-${item.date}`} className="chip r-md grid gap-2 p-2">
          <div className="flex items-center justify-between gap-2">
            <input aria-label="Override date" className="chip r-md min-h-9 px-2 text-xs" type="date" value={item.date} onChange={event => setOverrides(current => current.map((row, i) => i === index ? { ...row, date: event.target.value } : row))} />
            <button type="button" className="text-rosy underline" onClick={() => setOverrides(current => current.filter((_, i) => i !== index))}>Remove date</button>
          </div>
          {item.windows.map((window, wi) => <div key={wi} className="flex flex-wrap items-center gap-2">
            <input aria-label="Override start time" className="chip r-md min-h-9 px-2 text-xs" type="time" value={window.start} onChange={event => updateOverride(index, wi, "start", event.target.value)} />
            <span className="text-ink2">to</span>
            <input aria-label="Override end time" className="chip r-md min-h-9 px-2 text-xs" type="time" value={window.end} onChange={event => updateOverride(index, wi, "end", event.target.value)} />
            <button type="button" className="text-rosy underline" onClick={() => setOverrides(current => current.map((row, i) => i === index ? { ...row, windows: row.windows.filter((_, j) => j !== wi) } : row))}>Remove</button>
          </div>)}
          <button type="button" className="justify-self-start text-xs underline" onClick={() => setOverrides(current => current.map((row, i) => i === index ? { ...row, windows: [...row.windows, { start: "09:00", end: "17:00" }] } : row))}>+ Add replacement window</button>
        </fieldset>)}
      </div>
    </div>
    <button type="button" className="chip r-md mt-3 min-h-10 px-3 text-xs font-semibold" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save availability"}</button>
    {feedback && <p role="status" className="mt-2 text-xs text-ink2">{feedback}</p>}
  </section>;
}
