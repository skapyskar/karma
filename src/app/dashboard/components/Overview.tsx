"use client";

import React, { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { TrendingUp, Plus } from "lucide-react";
import type { Task, DayLog } from "../../../../prisma/generated/client";
import { CopyTaskButton, PasteTaskControl } from "./TaskClipboardControls";
import AccountCredentials from "../../components/AccountCredentials";
import LogoutButton from "../../components/LogoutButton";
import { DeviceSwitchButton } from "../../components/ActiveDeviceGate";
import { MuteToggle, useRewards } from "../../components/RewardLayer";
import ThemePicker from "../../components/ThemePicker";
import AudioDock from "./AudioDock";
import ScheduleTaskModal, { ScheduleValues } from "./ScheduleTaskModal";
import { completeTask, createTask } from "./taskApi";
import { levelProgress, rankForLevel, tierBaseXP } from "@/lib/gamification";
import { dayKey, todayAt } from "@/lib/dates";
import { buildDayMap, trailingDays, smoothPath } from "./momentum";
import SyncStatusBadge from "./SyncStatusBadge";
import Mascot from "../../components/Mascot";
import ThemeArtwork from "../../components/ThemeArtwork";
import ThemeWallpaperToggle from "../../components/ThemeWallpaperToggle";

interface OverviewProps {
  initialDay?: string;
  hydrated?: boolean;
  user: { name: string | null; username: string | null; email: string; xp: number; streakDays: number };
  dayLogs: DayLog[];
  dailyTasks: Task[];
  weeklyTemplates: Task[];
  backlogTasks: Task[];
  userId: string;
  activePage: number;
  onAnalysis: () => void;
  onNavGrind: () => void;
  onNavDump: () => void;
  onNavFam: () => void;
}

function greetingFor(hour: number): string {
  if (hour < 5) return "Late-night grind";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Night shift";
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts.map((w) => w[0]).join("").slice(0, 2) || "P1").toUpperCase();
}

interface Mission {
  id: string;
  name: string;
  xp: number;
  badgeLabel: string;
  badgeColor: string;
}

export default function Overview({
  initialDay,
  hydrated = true,
  user,
  dayLogs,
  dailyTasks,
  weeklyTemplates,
  backlogTasks,
  userId,
  activePage,
  onAnalysis,
  onNavGrind,
  onNavDump,
  onNavFam,
}: OverviewProps) {
  const router = useRouter();
  const { celebrate } = useRewards();

  const [now, setNow] = useState<Date | null>(null);
  const [busyIds, setBusyIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  React.useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const todayK = now ? dayKey(now) : initialDay ?? dayKey();
  const calendarDay = useMemo(() => new Date(todayK + "T12:00:00"), [todayK]);
  const dayMap = useMemo(() => buildDayMap(dayLogs), [dayLogs]);
  const progress = levelProgress(user.xp);
  const rank = rankForLevel(progress.level);
  const xpToday = dayMap.get(todayK) ?? 0;

  const habitCount = weeklyTemplates.length;
  const clearedCount = useMemo(() => dayLogs.reduce((sum, l) => sum + l.tasksDone, 0), [dayLogs]);

  // A task we just created shows here the instant the create call succeeds,
  // rather than waiting for router.refresh()'s full server round trip (which
  // can run several seconds against a remote DB). Self-clears once the real
  // task shows up in the dailyTasks prop below.
  const [pendingMissions, setPendingMissions] = useState<Mission[]>([]);
  // Same idea in reverse: hide a mission the instant its completion call
  // succeeds, instead of leaving it visible until the page refetches.
  const [optimisticallyDone, setOptimisticallyDone] = useState<string[]>([]);
  const [previousTasks, setPreviousTasks] = useState(dailyTasks);
  if (previousTasks !== dailyTasks) {
    setPreviousTasks(dailyTasks);
    if (pendingMissions.length > 0) {
      setPendingMissions((cur) => cur.filter((m) => !dailyTasks.some((t) => t.id === m.id)));
    }
    if (optimisticallyDone.length > 0) setOptimisticallyDone([]);
  }

  /* ── missions: today's pending daily tasks + due habits + open dump items ── */
  const missions = useMemo<Mission[]>(() => {
    const todays = dailyTasks.filter((t) => t.scheduledDate && dayKey(new Date(t.scheduledDate)) === todayK);
    const instanced = new Set(todays.filter((t) => t.templateId).map((t) => t.templateId));

    const habitMissions: Mission[] = weeklyTemplates
      .filter((t) => {
        const days = t.repeatDays?.split(",").map(Number) ?? [];
        return days.includes(calendarDay.getDay()) && !instanced.has(t.id);
      })
      .map((t) => ({ id: t.id, name: t.title, xp: tierBaseXP(t.tier), badgeLabel: "HABIT", badgeColor: "var(--hab)" }));

    const pendingTaskMissions: Mission[] = todays
      .filter((t) => !t.isCompleted)
      .map((t) => ({
        id: t.id,
        name: t.title,
        xp: tierBaseXP(t.tier),
        badgeLabel: t.templateId ? "HABIT" : `TIER ${t.tier}`,
        badgeColor: t.templateId ? "var(--hab)" : `var(--t${t.tier.toLowerCase()})`,
      }));

    const dumpMissions: Mission[] = backlogTasks
      .filter((t) => !t.isCompleted)
      .map((t) => ({
        id: t.id,
        name: t.title,
        xp: tierBaseXP(t.tier),
        badgeLabel: `TIER ${t.tier}`,
        badgeColor: `var(--t${t.tier.toLowerCase()})`,
      }));

    const knownIds = new Set([...habitMissions, ...pendingTaskMissions, ...dumpMissions].map((m) => m.id));
    const stillPending = pendingMissions.filter((m) => !knownIds.has(m.id));

    const tierRank: Record<string, number> = { S: 0, A: 1, B: 2, C: 3 };
    return [...habitMissions, ...pendingTaskMissions, ...dumpMissions, ...stillPending]
      .filter((m) => !optimisticallyDone.includes(m.id))
      .sort((a, b) => (tierRank[a.badgeLabel.slice(-1)] ?? 4) - (tierRank[b.badgeLabel.slice(-1)] ?? 4))
      .slice(0, 6);
  }, [dailyTasks, weeklyTemplates, backlogTasks, todayK, calendarDay, pendingMissions, optimisticallyDone]);

  const openCount = missions.length;
  const missionTasks = new Map([...dailyTasks, ...weeklyTemplates, ...backlogTasks].map(task => [task.id, task]));

  const handleCompleteMission = async (m: Mission) => {
    if (busyIds.includes(m.id)) return;
    setBusyIds((cur) => [...cur, m.id]);
    setOptimisticallyDone((cur) => [...cur, m.id]);
    const res = await completeTask({ taskId: m.id });
    if (res?.success) {
      celebrate(res);
      router.refresh();
    }
    if (!res?.isFullyCompleted) setOptimisticallyDone((cur) => cur.filter((id) => id !== m.id));
    setBusyIds((cur) => cur.filter((id) => id !== m.id));
  };

  const handleCreateQuest = async (values: ScheduleValues) => {
    setCreating(false);
    const res = await createTask({
      title: values.title,
      type: "DAILY",
      tier: values.tier,
      category: values.category,
      scheduledDate: new Date(new Date().setHours(0, 0, 0, 0)).toISOString(),
      deadlineTime: todayAt(values.deadlineTime).toISOString(),
      allocatedDuration: values.duration,
      frequency: values.frequency,
    });
    if (res?.task) {
      setPendingMissions((cur) => [
        ...cur,
        {
          id: res.task.id,
          name: values.title,
          xp: tierBaseXP(values.tier),
          badgeLabel: `TIER ${values.tier}`,
          badgeColor: `var(--t${values.tier.toLowerCase()})`,
        },
      ]);
    }
    router.refresh();
  };

  /* ── momentum (14d) + week (7d) ── */
  const momentum = useMemo(() => {
    const vals = trailingDays(dayMap, 14, calendarDay);
    const { line, points, y } = smoothPath(vals, 600, 220, 12, 32);
    const bestVal = Math.max(0, ...vals.slice(0, -1));
    const todayVal = vals[vals.length - 1];
    const isRecord = todayVal >= bestVal && todayVal > 0;
    const avg = (a: number[]) => a.reduce((x, v) => x + v, 0) / a.length;
    const rising = avg(vals.slice(-3)) > avg(vals.slice(-6, -3));
    const bestPct = bestVal > 0 ? Math.min(100, Math.round((todayVal / bestVal) * 100)) : 0;
    const tag = isRecord ? "New best" : rising ? "Rising" : bestVal ? "Tracking" : "No XP yet";
    const tagColor = isRecord ? "var(--gold)" : rising ? "var(--acc)" : "var(--acc3)";
    const msg = isRecord
      ? "Today is your best day in the last two weeks."
      : bestVal ? `Today: ${bestPct}% of your best day (${bestVal} XP).` : "Complete a quest or habit to start tracking XP.";
    return { line, bestY: y(bestVal), todayPoint: points[points.length - 1], bestVal, tag, tagColor, msg };
  }, [dayMap, calendarDay]);

  const weekBars = useMemo(() => {
    const vals = trailingDays(dayMap, 7, calendarDay);
    const maxV = Math.max(1, ...vals);
    const total = vals.reduce((s, v) => s + v, 0);
    const bars = vals.map((v, i) => {
      const d = new Date(calendarDay);
      d.setDate(d.getDate() - (6 - i));
      const isToday = dayKey(d) === todayK;
      return {
        val: v,
        label: d.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 2).toUpperCase(),
        pct: Math.max(6, Math.round((v / maxV) * 100)),
        isToday,
      };
    });
    return { bars, total };
  }, [dayMap, todayK, calendarDay]);

  const hh = now ? String(now.getHours()).padStart(2, "0") : "--";
  const mm = now ? String(now.getMinutes()).padStart(2, "0") : "--";
  const ss = now ? String(now.getSeconds()).padStart(2, "0") : "--";
  const dateLine = now
    ? now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "";
  const name = user.name || user.email;
  return (
    <section className="desktop-overview">
      {/* Header */}
      <header className="desktop-top">
        <button type="button" aria-label="Karma home" onClick={() => window.scrollTo({ top: 0 })} className="mobile-wordmark">
          <span className="mobile-mark" aria-hidden="true" />Kar<span>ma</span>
        </button>

        <nav className="desktop-tabs" aria-label="Dashboard sections">
          {[
            { label: "Overview", open: () => window.scrollTo({ top: 0 }) },
            { label: "Habits", open: onNavGrind },
            { label: "Backlog", open: onNavDump },
            { label: "Fam", open: onNavFam },
          ].map(({ label, open }, index) => (
            <button key={label} aria-current={index === activePage ? "location" : undefined} onClick={open}>{label}</button>
          ))}
        </nav>
        <div className="desktop-account">
          {hydrated && <SyncStatusBadge userId={userId} inline />}
          <details className="desktop-appearance">
            <summary>Appearance</summary>
            <div className="desktop-appearance-menu">
              <p className="px-2 pb-2 text-xs text-ink3">Choose one of the 21 original Karma looks.</p>
              <ThemePicker />
              <ThemeWallpaperToggle />
              <div className="mt-3 border-t border-line pt-2"><MuteToggle /></div>
            </div>
          </details>

          <details className="desktop-appearance" onToggle={e => setAccountOpen(e.currentTarget.open)}>
            <summary>Account</summary>
            {accountOpen && <div className="desktop-appearance-menu"><AccountCredentials key={userId} userId={userId} onSaved={() => router.refresh()} /><DeviceSwitchButton /></div>}
          </details>
          <LogoutButton />
        </div>
      </header>

      {/* Content */}
      <div className="desktop-overview-grid">
        {/* LEFT: clock + stats + missions/momentum */}
        <div className="desktop-overview-main">
          <header className="field-dash-heading">
            <div><h1>Today</h1>
              <p>{now ? greetingFor(now.getHours()) : "Hello"}, {name}</p>
            </div>
            <div className="field-dash-date">
              <span className="field-figures">{hh}:{mm}<span className="field-clock-seconds">:{ss}</span></span>
              <span>{dateLine}</span>
            </div>
          </header>

          <section className="field-scene-banner field-desktop-scene" aria-label="Your Karma journey">
            <div><span className="field-scene-kicker">YOUR NEXT WIN</span><strong>{openCount ? "One quest at a time." : "You made room to breathe."}</strong><small>{openCount ? `${openCount} missions ready when you are.` : "A clear board is a good place to begin."}</small></div>
            <ThemeArtwork role="today-skar" alt="Skar and Scout working together on a quest" />
          </section>

          <div className="field-dash-metrics">
            <div><span>XP TODAY</span><strong>+{xpToday}</strong></div>
            <div><span>Day streak</span><strong>{user.streakDays}</strong></div>
            <div><span>Open quests</span><strong>{openCount}</strong></div>
          </div>

          <div className="desktop-overview-insights">
            {/* Missions */}
            <section className="field-quest-ledger">
              <div className="field-ledger-bar">
                <div><h2>Today&apos;s missions</h2><p>Due habits and top quests</p></div>
                <button type="button" onClick={onNavGrind} className="field-text-action">View all</button>
                <div className="field-inline-actions"><button type="button" onClick={() => setCreating(true)} className="field-action field-primary field-icon-action" title="New quest" aria-label="New quest">
                  <Plus size={16} aria-hidden="true" />
                </button><PasteTaskControl type="DAILY" /></div>
              </div>
              {missions.length > 0 ? (
                <div className="field-ledger-rows">
                  {missions.map((m) => (
                    <div key={m.id} className="field-ledger-row">
                      <button
                        onClick={() => handleCompleteMission(m)}
                        disabled={busyIds.includes(m.id)}
                        title="Complete"
                        className="w-[22px] h-[22px] shrink-0 rounded-[7px] border-2 transition-colors disabled:opacity-40"
                        style={{ borderColor: "color-mix(in srgb, var(--acc) 60%, transparent)" }}
                      />
                      <span className="flex-1 min-w-0 text-[15.5px] font-semibold truncate">{m.name}</span>
                      <span
                        className="text-[10px] font-extrabold tracking-wide shrink-0 r-md px-1.5 py-1"
                        style={{ color: m.badgeColor, background: `color-mix(in srgb, ${m.badgeColor} 13%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${m.badgeColor} 32%, transparent)` }}
                      >
                        {m.badgeLabel}
                      </span>
                      <span className="text-[12.5px] font-bold text-gold shrink-0">+{m.xp} XP</span>
                      {missionTasks.has(m.id) && <CopyTaskButton task={missionTasks.get(m.id)!} />}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="field-workspace-empty flex-1 flex flex-col items-center justify-center gap-2 text-center p-3">
                  <Mascot pose="rest" />
                  <span className="font-display font-extrabold text-lg">All clear</span>
                  <span className="text-[13px] text-ink2 max-w-[280px]">
                    You have no quests or habits left for today.
                  </span>
                </div>
              )}
            </section>
          </div>
        </div>

        {/* RIGHT: profile + week + audio */}
        <div className="desktop-overview-side">
          <section className="field-profile glass">
            <div className="flex items-center gap-4 relative">
              <span className="field-profile-initial">
                {initialsOf(name)}
              </span>
              <div className="flex-1 min-w-0">
                <div className="font-display text-xl font-extrabold truncate">{name}</div>
                {user.username && (
                  <div className="text-[12px] text-acc font-semibold truncate">@{user.username}</div>
                )}
                <div className="text-[13px] text-ink2">
                  {rank.title}, {user.xp.toLocaleString()} lifetime XP
                </div>
              </div>
            </div>
            <div className="flex justify-between items-baseline mt-[18px] mb-2 relative">
              <button className="text-xs font-semibold text-acc" onClick={onAnalysis}>Level {progress.level}: View stats</button>
              <span className="text-[12.5px] text-ink2 tabular-nums">
                {progress.currentLevelXP.toLocaleString()} / {progress.neededLevelXP.toLocaleString()} XP
              </span>
            </div>
            <div className="chip r-md h-3 overflow-hidden relative">
              <div className="field-xp-progress r-md h-full" style={{ width: `${Math.max(2, progress.percent)}%` }} />
            </div>
            <div className="field-profile-stats">
              <span className="flex-1 text-[11.5px] text-ink2">
                <b className="text-ink text-sm">{habitCount}</b> habits live
              </span>
              <span className="flex-1 text-[11.5px] text-ink2">
                <b className="text-ink text-sm">{clearedCount}</b> quests cleared
              </span>
              <span className="flex-1 text-[11.5px] text-gold">
                <b className="text-sm">{progress.remaining.toLocaleString()}</b> XP to level
              </span>
            </div>
          </section>

            <section className="field-momentum glass">
              <div className="flex items-baseline gap-2.5 mb-2.5">
                <span className="font-display text-[17px] font-bold flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-acc" /> Momentum
                </span>
                <span className="text-xs text-ink3">14-day XP flow</span>
                <div className="flex-1" />
                <span
                  className="text-xs font-semibold"
                  style={{ color: momentum.tagColor, background: `color-mix(in srgb, ${momentum.tagColor} 12%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${momentum.tagColor} 30%, transparent)` }}
                >
                  {momentum.tag}
                </span>
              </div>
              <svg role="img" aria-label="XP earned over the last 14 days" viewBox="0 0 600 220" className="w-full flex-1 block overflow-visible">
                {momentum.bestVal > 0 && <>
                <line x1="0" x2="600" y1={momentum.bestY} y2={momentum.bestY} stroke="var(--line)" strokeWidth="1" />
                <text x="600" y={momentum.bestY - 7} textAnchor="end" fill="var(--ink2)" fontSize="10" fontWeight="800">
                  Best: {momentum.bestVal} XP
                </text>
                </>}
                <path
                  d={momentum.line}
                  fill="none"
                  stroke="var(--field-reward)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
                <circle cx={momentum.todayPoint[0]} cy={momentum.todayPoint[1]} r="4.5" fill="var(--field-reward)" stroke="var(--workspace-panel)" strokeWidth="2" />
              </svg>
              <div className="flex justify-between text-[10.5px] text-ink3 tracking-wide mt-1.5">
                <span>14 days ago</span>
                <span className="text-acc2 font-bold">Today</span>
              </div>
              <div className="flex items-center gap-2 mt-3.5 pt-3.5 border-t border-line text-[13px] text-ink2">
                {momentum.msg}
              </div>
            </section>
          <section className="field-week glass">
            <div className="flex items-baseline gap-2 mb-2.5">
              <span className="font-display text-sm font-bold">This week</span>
              <span className="text-[11px] text-ink3">XP / day</span>
              <div className="flex-1" />
              <span className="grad-text font-display text-[13px] font-extrabold">{weekBars.total} XP</span>
            </div>
            <div className="field-week-bars grid grid-cols-7 gap-2 items-end">
              {weekBars.bars.map((b, i) => (
                <div key={i} className="flex flex-col items-center gap-1 h-full justify-end">
                  <span className="text-[9.5px] text-ink3 tabular-nums">{b.val || "·"}</span>
                  <div
                    className="w-full max-w-[30px] rounded-[3px]"
                    style={{
                      height: `${b.pct}%`,
                      background: b.isToday ? "var(--field-reward)" : "var(--field-rule)",
                    }}
                  />
                  <span className={`text-[10px] font-bold tracking-wide ${b.isToday ? "text-acc" : "text-ink3"}`}>{b.label}</span>
                </div>
              ))}
            </div>
          </section>

          <details className="desktop-audio">
            <summary>Focus audio</summary>
            <div><AudioDock /></div>
          </details>
        </div>
      </div>

      {creating && (
        <ScheduleTaskModal
          mode="create"
          heading="Deploy new quest"
          onSubmit={handleCreateQuest}
          onClose={() => setCreating(false)}
        />
      )}
    </section>
  );
}
