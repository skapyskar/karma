import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { App } from "@capacitor/app";
import { ArrowLeft, ArrowRight, BarChart3, Calendar, Check, CircleCheck, Headphones, ListTodo, Plus, Search, SkipForward, Sparkles, Users } from "lucide-react";
import type { Task } from "../prisma/generated/client";
import type DashboardShell from "../src/app/dashboard/components/DashboardShell";
import { compareHabitSchedule, dayKey, habitWeekdayLabel, habitWeekdays, todayAt, weekdayOrder } from "../src/lib/dates";
import { levelProgress, rankForLevel } from "../src/lib/gamification";
import { completeTask, createTask, deleteTask, setHabitOccurrenceSkipped, updateTask, uncompleteTask } from "../src/app/dashboard/components/taskApi";
import { THEME_CATALOG, useTheme } from "../src/app/components/theme";
import { synchronizeNow } from "../src/lib/offline/syncEngine";
import { DeviceSwitchButton } from "../src/app/components/ActiveDeviceGate";
import { selectOpenAgendaTasks } from "../src/lib/assistant/agenda";
import AccountCredentials from "../src/app/components/AccountCredentials";
import ScheduleTaskModal, { type ScheduleValues } from "../src/app/dashboard/components/ScheduleTaskModal";
import ThemePicker from "../src/app/components/ThemePicker";
import { TaskTier } from "../prisma/generated/enums";
import SyncStatusBadge from "../src/app/dashboard/components/SyncStatusBadge";
import VoiceAssistantDock from "../src/app/dashboard/components/VoiceAssistantDock";
import FamPageClient from "../src/app/fam/components/FamPageClient";
import { buildDayMap, trailingDays } from "../src/app/dashboard/components/momentum";
import FullPerformanceGraph from "../src/app/dashboard/components/FullPerformanceGraph";
import ActivityChart from "../src/app/dashboard/components/ActivityChart";
import { Focus } from "./Focus";
import { signOut } from "./platform";
import Mascot from "../src/app/components/Mascot";
import ThemeArtwork from "../src/app/components/ThemeArtwork";
import ThemeWallpaperToggle from "../src/app/components/ThemeWallpaperToggle";
import CharacterMotionToggle from "../src/app/components/CharacterMotionToggle";
import { CopyTaskButton, PasteTaskControl } from "../src/app/dashboard/components/TaskClipboardControls";
import { compareQuestSchedule } from "../src/lib/taskClipboard";
import { collectOpenFocusTasks, executeDeviceControl, parseDeviceControl } from "../src/lib/assistant/deviceRuntime";
import { parseNavigationCommand } from "../src/lib/assistant/localCommands";
import { runAssistantRuleCommand } from "../src/lib/assistant/ruleCommands";

const tabs = [
  { name: "Today", Icon: Calendar }, { name: "Tasks", Icon: ListTodo },
  { name: "Focus", Icon: Headphones }, { name: "Analysis", Icon: BarChart3 }, { name: "Fam", Icon: Users }, { name: "Assistant", Icon: Sparkles },
] as const;
type Tab = typeof tabs[number]["name"];
type Props = React.ComponentProps<typeof DashboardShell> & { bootstrapSync?: ReturnType<typeof synchronizeNow>; native?: boolean; onSignOut?: () => void };
const control = "mobile-control min-h-11 px-3 text-sm font-semibold";
const primary = "mobile-primary min-h-11 px-4 text-sm font-bold disabled:opacity-50";
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function localDateTime(value: Date | string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return dayKey(date) + "T" + date.toTimeString().slice(0, 5);
}

export default function MobileDashboard({ bootstrapSync, user, dayLogs, dailyTasks, weeklyTemplates, backlogTasks, famSummary, native = true, onSignOut }: Props) {
  const [tab, setTab] = useState<Tab>(() => !native && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("scrollTo") === "fam" ? "Fam" : "Today");
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const screenRef = useRef<HTMLElement>(null);
  const [compactWake, setCompactWake] = useState(false);
  const [compactDismissRequest, setCompactDismissRequest] = useState(0);
  const [section, setSection] = useState<"Quests" | "Habits" | "Backlog">("Quests");
  const [habitDay, setHabitDay] = useState("");
  const [settings, setSettings] = useState(false);
  const [settingsPage, setSettingsPage] = useState<"menu" | "themes" | "account" | "assistant">("menu");
  const [assistantSettings, setAssistantSettings] = useState<HTMLDivElement | null>(null);
  const [todayCompanionLine, setTodayCompanionLine] = useState("");
  const [progress, setProgress] = useState(false);
  const [fullGraph, setFullGraph] = useState(false);
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  const [editorSection, setEditorSection] = useState<"Details" | "Schedule">("Details");
  const [assistantTask, setAssistantTask] = useState<Task | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [taskTool, setTaskTool] = useState<"search" | "add" | null>(null);
  const busyTasks = useRef(new Set<string>());
  const [durationTask, setDurationTask] = useState<Task | null>(null);
  const [shiftTask, setShiftTask] = useState<(Task & { openedAt: Date }) | null>(null);
  const [shiftError, setShiftError] = useState("");
  const [skippedHabits, setSkippedHabits] = useState<Record<string, boolean>>({});
  const { update } = useTheme();
  const today = dayKey();
  const focusTasks = collectOpenFocusTasks([...dailyTasks, ...weeklyTemplates, ...backlogTasks]);
  const todayInstances = dailyTasks.filter(task => task.scheduledDate && dayKey(new Date(task.scheduledDate)) === today);
  const pending = selectOpenAgendaTasks([...dailyTasks, ...weeklyTemplates], new Date(),
    new Set(Object.keys(skippedHabits).filter(id => skippedHabits[id]))).sort((a, b) => {
    const timeOf = (task: Task) => localDateTime(task.plannedStartTime).slice(11) || "24:00";
    return timeOf(a).localeCompare(timeOf(b));
  });
  const xpToday = dayLogs.find(log => (log as typeof log & { dateKey?: string }).dateKey === today || dayKey(new Date(log.date)) === today)?.totalXP ?? 0;
  const level = levelProgress(user.xp);
  const analysisLogs = tab === "Analysis" ? [...dayLogs].sort((a, b) => +new Date(b.date) - +new Date(a.date)) : [];
  const weekStart = new Date();
  weekStart.setDate(weekStart.getDate() - 6);
  const priorWeekStart = new Date(weekStart);
  priorWeekStart.setDate(priorWeekStart.getDate() - 7);
  const [weekXP, priorWeekXP] = analysisLogs.reduce(([current, previous], log) => {
    const key = (log as typeof log & { dateKey?: string }).dateKey ?? dayKey(new Date(log.date));
    if (key > today || key < dayKey(priorWeekStart)) return [current, previous];
    return key >= dayKey(weekStart) ? [current + log.totalXP, previous] : [current, previous + log.totalXP];
  }, [0, 0]);
  const weekChange = weekXP - priorWeekXP;
  const xpSeries = trailingDays(buildDayMap(dayLogs), 7);
  const hasLoggedXP = xpSeries.some(xp => xp > 0);
  const peakXP = Math.max(1, ...xpSeries);
  const xpLine = xpSeries.map((xp, index) => `${2 + 296 * index / 6},${82 - 74 * xp / peakXP}`).join(" ");
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "short" }).format(new Date());
  const openBacklog = backlogTasks.filter(task => !task.isCompleted).length;

  useEffect(() => {
    if (!todayCompanionLine) return;
    const timeout = window.setTimeout(() => setTodayCompanionLine(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [todayCompanionLine]);

  const navigate = useCallback((next: Tab) => {
    setCompactWake(false);
    const currentIndex = tabs.findIndex(({ name }) => name === tab);
    const nextIndex = tabs.findIndex(({ name }) => name === next);
    if (next !== tab) {
      const direction = nextIndex > currentIndex ? 1 : -1;
      setTab(next);
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        requestAnimationFrame(() => screenRef.current?.animate(
          [{ transform: `translateX(${direction * 20}px)`, opacity: 0.72 }, { transform: "translateX(0)", opacity: 1 }],
          { duration: 230, easing: "cubic-bezier(.2,0,0,1)" },
        ));
      }
    }
    setFullGraph(false);
    if (next !== "Assistant") setAssistantTask(null);
    setSettings(false); setSettingsPage("menu"); setProgress(false); setError(""); setFilter("");
  }, [tab]);

  useEffect(() => {
    if (!native) return;
    const listener = App.addListener("backButton", () => {
      const openDialog = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (openDialog) openDialog.close();
      else if (compactWake) setCompactDismissRequest(value => value + 1);
      else if (fullGraph) setFullGraph(false);
      else if (shiftTask) { if (!busyTasks.current.has(shiftTask.id)) setShiftTask(null); }
      else if (editing) setEditing(null);
      else if (settings && settingsPage !== "menu") setSettingsPage("menu");
      else if (settings) setSettings(false);
      else if (progress) setProgress(false);
      else if (tab !== "Today") navigate("Today");
      else void App.minimizeApp();
    });
    return () => { void listener.then(handle => handle.remove()); };
  }, [editing, shiftTask, settings, progress, fullGraph, tab, native, navigate, compactWake, settingsPage]);

  function beginTabSwipe(event: React.TouchEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof Element) || target.closest("input,textarea,select,[contenteditable=true],dialog,[data-no-tab-swipe],.field-mobile-queue,.mobile-chat,.field-assistant-messages,.mobile-chat-scroll")) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function finishTabSwipe(event: React.TouchEvent<HTMLElement>) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || compactWake || settings || progress || fullGraph || editing || durationTask || shiftTask) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 72 || Math.abs(dy) > 56) return;
    const index = tabs.findIndex(({ name }) => name === tab);
    const next = tabs[index + (dx < 0 ? 1 : -1)];
    if (next) navigate(next.name);
  }

  function edit(task: Task | "new") {
    setError("");
    setEditorSection("Details");
    setEditing(task);
  }

  async function runLocal(command: string): Promise<string | null> {
    const deviceControl = parseDeviceControl(command);
    if (deviceControl) return executeDeviceControl(deviceControl, { openTasks: focusTasks, accountId: user.id, onFocusStarted: () => { if (!compactWake) navigate("Focus"); } });
    const ruleReply = await runAssistantRuleCommand(user.id, command);
    if (ruleReply) return ruleReply;
    const destination = parseNavigationCommand(command);
    if (destination) {
      if (destination === "habits" || destination === "backlog" || destination === "tasks") {
        setSection(destination === "habits" ? "Habits" : destination === "backlog" ? "Backlog" : "Quests");
        navigate("Tasks");
        return `Opened ${destination === "tasks" ? "quests" : destination}.`;
      }
      if (destination === "today" || destination === "focus" || destination === "analysis" || destination === "fam" || destination === "assistant") {
        const target = destination === "today" ? "Today" : destination[0].toUpperCase() + destination.slice(1) as Tab;
        navigate(target);
        return `Opened ${target}.`;
      }
      if (destination === "settings") { setCompactWake(false); setSettings(true); setProgress(false); return "Opened Settings."; }
    }
    const themeCommand = command.match(/^use (.+)$/)?.[1];
    const normalizeThemeName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const theme = themeCommand && THEME_CATALOG.find(({ id, name }) =>
      normalizeThemeName(id) === normalizeThemeName(themeCommand) || normalizeThemeName(name) === normalizeThemeName(themeCommand));
    if (theme) {
      update({ skin: theme.id });
      return `Set the appearance to ${theme.name}.`;
    }
    if (command === "use dark mode" || command === "use light mode") {
      return "Choose one of the named light or dark themes in Settings.";
    }
    if (command === "pause music" && native) {
      window.dispatchEvent(new Event("karma:pause-music"));
      return "Sent the pause command to the player.";
    }
    return null;
  }

  async function shiftToToday(values: ScheduleValues) {
    const task = shiftTask;
    if (!task || task.type !== "BACKLOG" || task.isCompleted || busyTasks.current.has(task.id)) return;
    if (values.frequency <= (task.completedFrequency ?? 0)) { setShiftError("Repetitions must exceed your existing completion count."); return; }
    const deadline = todayAt(values.deadlineTime);
    if (deadline.getTime() <= Date.now()) { setShiftError("Choose a future deadline for today."); return; }
    busyTasks.current.add(task.id);
    setShiftError("");
    try {
      const result = await updateTask({ taskId: task.id, expectedVersion: task.version, type: "DAILY", scheduledDate: new Date(`${dayKey()}T12:00:00`).toISOString(),
        tier: values.tier, category: values.category, venue: values.venue || null, deadlineTime: deadline.toISOString(),
        allocatedDuration: values.duration, frequency: values.frequency, deadline: null });
      if (!result?.success) throw new Error("Task changed or could not be saved. Close and try again.");
      setShiftTask(null);
      navigate("Today");
    } catch (error) { setShiftError(error instanceof Error ? error.message : "Could not shift this task."); }
    finally { busyTasks.current.delete(task.id); }
  }

  async function toggleTask(task: Task, undo = false, durationMet?: boolean) {
    if (busyTasks.current.has(task.id)) return;
    if (durationMet === undefined && !undo && !task.isCompleted && task.allocatedDuration) {
      setDurationTask(task);
      return;
    }
    busyTasks.current.add(task.id);
    setError("");
    try {
      const result = task.isCompleted || undo ? await uncompleteTask(task.id) : await completeTask({ taskId: task.id, durationMet });
      if (!result?.success) setError("This change could not be applied. Check sync status.");
    } catch { setError("This change could not be saved on this device."); }
    finally { busyTasks.current.delete(task.id); }
  }

  async function toggleHabitSkip(habit: Task) {
    if (busyTasks.current.has(habit.id)) return;
    const occurrence = todayInstances.find(task => task.templateId === habit.id);
    const skipped = !(occurrence?.isSkipped || skippedHabits[habit.id]);
    if (!skipped && !occurrence?.isSkipped) return;
    if (skipped && occurrence?.isCompleted) return;
    const instanceId = occurrence?.id ?? `local_${crypto.randomUUID()}`;
    const before = skippedHabits[habit.id];
    busyTasks.current.add(habit.id);
    setSkippedHabits(current => ({ ...current, [habit.id]: skipped }));
    setError("");
    try {
      const result = await setHabitOccurrenceSkipped({ taskId: habit.id, instanceId, skipped });
      if (!result?.success) setSkippedHabits(current => ({ ...current, [habit.id]: before ?? false }));
    } catch {
      setSkippedHabits(current => ({ ...current, [habit.id]: before ?? false }));
      setError("Could not update this habit occurrence.");
    } finally {
      busyTasks.current.delete(habit.id);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const task = typeof editing === "object" ? editing : null;
    const type = task?.type ?? (tab === "Tasks" && section === "Backlog" ? "BACKLOG" : "DAILY");
    const title = String(values.get("title")).trim();
    if (!title) {
      setEditorSection("Details");
      setError("Enter a task title.");
      return;
    }
    setError("");
    try {
      function getDate(name: string) {
        const value = String(values.get(name) ?? "");
        return value ? new Date(name === "scheduledDate" ? value + "T12:00" : value).toISOString() : null;
      }
      const repeatDays = values.getAll("repeatDays").join(",");
      if (type === "WEEKLY" && !repeatDays) {
        setEditorSection("Schedule");
        setError("Select at least one repeat day.");
        return;
      }
      const scheduleChanged = !task || values.get("scheduledDate") !== localDateTime(task.scheduledDate).slice(0, 10);
      const deadlineChanged = !task || values.get("deadline") !== localDateTime(task.deadlineTime);
      const fields = { title, venue: String(values.get("venue") ?? "").trim() || null, tier: String(values.get("tier")), type,
        frequency: Number(values.get("frequency")),
        allocatedDuration: Number(values.get("duration")) || null,
        ...(deadlineChanged && { deadlineTime: getDate("deadline") }),
        ...(type === "WEEKLY" && { repeatDays }),
        ...(type === "DAILY" && scheduleChanged && { scheduledDate: getDate("scheduledDate") }),
      };
      const result = task ? await updateTask({ ...fields, taskId: task.id }) : await createTask(fields);
      if (!result?.success) throw new Error();
      setEditing(null);
    } catch { setError("Could not save this task."); }
  }

  async function addListItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const title = String(values.get("name") ?? "").trim();
    if (!title) return;
    try {
      const record = section === "Habits" ? { title, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6" } : { title, type: "BACKLOG" };
      const venue = String(values.get("venue") ?? "").trim() || null;
      if (!(await createTask({ ...record, venue }))?.success) throw new Error();
      form.reset();
    } catch { setError("Could not save this task."); }
  }

  const items = (tab === "Today" ? pending : section === "Habits" ? weeklyTemplates
    .filter(task => habitDay === "" || habitWeekdays(task.repeatDays).includes(Number(habitDay)))
    .sort(compareHabitSchedule).map(task => ({ ...task,
      isSkipped: todayInstances.find(instance => instance.templateId === task.id)?.isSkipped === true || skippedHabits[task.id] === true,
    })) :
    section === "Backlog" ? backlogTasks : [...dailyTasks].filter(task => !task.isSkipped).sort(compareQuestSchedule))
    .filter(task => task.title.toLowerCase().includes(filter.trim().toLowerCase()));
  return <main className="mobile-dashboard field-workspace text-ink" data-native={native || undefined} data-compact-wake={compactWake || undefined}>
    <header className="mobile-top">
      <button className="mobile-wordmark" onClick={() => navigate("Today")}><span className="mobile-mark" aria-hidden="true" />Kar<span>ma</span></button>
      <div className="ml-auto flex items-center gap-2">
        <SyncStatusBadge userId={user.id} bootstrapSync={bootstrapSync} inline />
        <button className="mobile-avatar grid size-11 place-items-center font-bold" aria-label="Account and appearance"
          onClick={() => { setSettings(true); setProgress(false); }}>
          {(user.name || user.username || "G").slice(0, 1).toUpperCase()}
        </button>
      </div>
    </header>
    <section ref={screenRef} className="mobile-screen" data-view={compactWake ? "assistant" : settings ? "settings" : progress ? "progress" : tab.toLowerCase()} data-settings-page={settings ? settingsPage : undefined} aria-label={compactWake ? "Compact assistant" : settings ? "Settings" : progress ? "Progress" : tab}
      onTouchStart={beginTabSwipe} onTouchEnd={finishTabSwipe}>
      {settings || progress ? <>
        <button className={control + " self-start flex items-center gap-2"} onClick={() => { if (settings && settingsPage !== "menu") setSettingsPage("menu"); else { setSettings(false); setProgress(false); } }}><ArrowLeft size={16} /> Back</button>
        <h1 className="text-2xl font-bold">{settings ? settingsPage === "themes" ? "Themes" : settingsPage === "account" ? "Account settings" : settingsPage === "assistant" ? "Assistant settings" : "Settings" : "Progress"}</h1>
        {settings ? <>
          {settingsPage === "menu" && <nav aria-label="Settings categories" className="settings-categories">
            <button className={control} aria-label="Themes and appearance" onClick={() => setSettingsPage("themes")}><span>Themes and appearance<small>Scenery, colours and character motion</small></span></button>
            <button className={control} aria-label="Account settings" onClick={() => setSettingsPage("account")}><span>Account settings<small>Sign-in details and device access</small></span></button>
            <button className={control} aria-label="Assistant settings" onClick={() => setSettingsPage("assistant")}><span>Assistant settings<small>Voice, notifications and online AI</small></span></button>
          </nav>}
          {settingsPage === "themes" && <>
          <div className="field-settings-scene">
            <ThemeArtwork role="settings-scene" />
            <p>Choose a world that feels like yours.</p>
          </div>
          <ThemePicker className="mobile-theme-picker" />
          <ThemeWallpaperToggle />
          <CharacterMotionToggle compact />
          </>}
          {settingsPage === "account" && <>
          <AccountCredentials key={user.id} userId={user.id} knownUsername={user.username} onSaved={() => { void synchronizeNow(user.id).catch(() => {}); }} />
          <DeviceSwitchButton />
          </>}
        </> : <div className="mobile-brief p-5 grid gap-3">
          <p className="text-sm text-ink2">{rankForLevel(level.level).title}</p>
          <p className="mobile-display text-4xl">Level {level.level}</p>
          <progress className="mobile-xp-bar" value={level.percent} max={100} aria-label="Progress to next level" />
          <p>{user.xp} lifetime XP · {level.remaining} XP to next level</p>
          <p>{user.streakDays} day streak · {user.coins} coins</p>
        </div>}
      </> : tab === "Today" || tab === "Tasks" ? <>
        <div className="mobile-page-title field-mobile-title flex items-end justify-between gap-2">
          <div>
            {tab === "Today" && <p className="mobile-date">{dateLabel}</p>}
            <h1 className="mobile-display">{tab}</h1>
          </div>
          {tab === "Today" && <div className="field-mobile-actions"><button aria-label="New quest" title="New quest" className="mobile-icon-action" onClick={() => edit("new")}><Plus size={18} /></button><PasteTaskControl type="DAILY" /></div>}
        </div>
        {tab === "Today" ? <>
          <section className="field-scene-banner field-today-scene" aria-label="Your Karma journey">
            <div><strong>{pending.length ? "Your next win" : "You made room to breathe."}</strong><small>{todayCompanionLine || (pending.length ? `One quest at a time. ${pending.length} ${pending.length === 1 ? "mission" : "missions"} ready when you are.` : "A clear board is a good place to begin.")}</small></div>
            <ThemeArtwork role="today-skar" alt="Skar and Scout working together on a quest" interactive onReaction={setTodayCompanionLine} />
          </section>
          <dl className="field-today-metrics">
            <div><dt>XP today</dt><dd><Mascot pose="firefly" aria-hidden="true" />+{xpToday.toLocaleString()}</dd></div>
            <div><dt>Day streak</dt><dd><Mascot pose="celebrating" aria-hidden="true" />{user.streakDays}</dd></div>
          </dl>
          <div className="mobile-quick" aria-label="Quick actions">
            <button onClick={() => navigate("Focus")}><Headphones size={18} aria-hidden="true" />Focus session</button>
            <button onClick={() => { setSection("Backlog"); navigate("Tasks"); }}><ListTodo size={18} aria-hidden="true" />Backlog <span>{openBacklog}</span></button>
          </div>
        </> : <>
          <div className="field-tasks-world" aria-hidden="true">
            <Mascot pose="working" />
            <span>Little by little, it gets done.</span>
          </div>
          <div className="mobile-segments grid grid-cols-3" aria-label="Task lists">
            {(["Quests", "Habits", "Backlog"] as const).map(group =>
              <button key={group} className={control + (section === group ? " text-acc" : "")} aria-pressed={section === group}
                onClick={() => setSection(group)}>{group}</button>)}
          </div>
          <div className="field-mobile-actions">
            <button className="mobile-icon-action" aria-label="Search tasks" title="Search tasks" onClick={() => setTaskTool(taskTool === "search" ? null : "search")}><Search size={17} /></button>
            <button className="mobile-icon-action" aria-label={section === "Habits" ? "Add habit" : section === "Quests" ? "New quest" : "Add backlog item"} title={section === "Habits" ? "Add habit" : section === "Quests" ? "New quest" : "Add backlog item"} onClick={() => section === "Quests" ? edit("new") : setTaskTool(taskTool === "add" ? null : "add")}><Plus size={18} /></button>
            <PasteTaskControl type={section === "Quests" ? "DAILY" : section === "Habits" ? "WEEKLY" : "BACKLOG"} weekday={habitDay !== "" ? Number(habitDay) : undefined} />
          </div>
          {taskTool === "search" && <label className="mobile-search">
            <Search size={17} aria-hidden="true" />
            <input type="search" placeholder="Find a task" aria-label="Find a task" value={filter} onChange={e => setFilter(e.target.value)} />
          </label>}
          {section === "Habits" && <select className={control} aria-label="Habit weekday" value={habitDay}
            onChange={event => setHabitDay(event.target.value)}>
            <option value="">All weekdays</option>
            {weekdayOrder.map(day => <option key={day} value={day}>{habitWeekdayLabel(String(day))}</option>)}
          </select>}
          {section !== "Quests" && taskTool === "add" && <form className="grid grid-cols-[1fr_auto] gap-2" onSubmit={addListItem}>
            <input className={control + " min-w-0 flex-1"} name="name" aria-label="New task title" placeholder={section === "Habits" ? "New daily habit" : "New backlog item"} required maxLength={120} />
            <button className={primary}>Add</button>
            <input className={control + " col-span-2 min-w-0"} name="venue" aria-label="New task venue" placeholder="Venue (optional)" maxLength={200} />
          </form>}
        </>}
        <div className="mobile-section-title field-queue-title"><h2>{tab === "Today" ? "Up next" : section}</h2><span>{items.length}</span></div>
        {error && <p role="alert" className="text-sm text-rosy">{error}</p>}
        <div className="field-mobile-queue min-h-0 overflow-y-auto grid content-start gap-2">
          {items.length === 0 && <div className={`mobile-empty${tab === "Today" ? " field-workspace-empty" : ""}`}>
            {tab === "Today" ? <Mascot pose="rest" /> : <CircleCheck size={25} aria-hidden="true" />}
            <div><strong>{filter ? "No matches" : tab === "Today" ? "You’re all caught up" : `No ${section.toLowerCase()} yet`}</strong>
              <p>{filter ? "Try another search." : tab === "Today" ? "Nothing due today." : section === "Quests" ? "Add a quest to make a plan." : "Add an item above when you’re ready."}</p></div>
          </div>}
          {items.map(task => <article key={task.id} className="mobile-task flex min-w-0 items-center gap-2 min-h-[58px] px-2.5" data-task-id={task.id}>
            {task.type === "BACKLOG" && !task.isCompleted ? <button type="button" className="mobile-task-check grid size-11 shrink-0 place-items-center" aria-label={`Shift ${task.title} to today`} title="Shift to today" onClick={() => { setShiftError(""); setShiftTask({ ...task, openedAt: new Date() }); }}><ArrowRight size={18} aria-hidden="true" /></button> :
              <button className="mobile-task-check grid size-11 shrink-0 place-items-center" aria-pressed={task.isCompleted} disabled={task.isSkipped} aria-label={task.isSkipped ? "Skipped today" : task.isCompleted ? "Undo completion" : `Log completion ${(task.completedFrequency ?? 0) + 1}`}
              onClick={() => void toggleTask(task)}><Check size={17} aria-hidden="true" /></button>}
            <button className="min-w-0 flex-1 text-left" onClick={() => edit(task)}>
              <span className="block truncate text-sm font-semibold">{task.title}</span>
              <span className="flex items-center text-xs text-ink2 gap-2"><span className="mobile-tier" data-tier={task.tier}>Tier {task.tier}</span>{task.venue && <span className="truncate">{task.venue}</span>}{(task.frequency ?? 1) > 1 && <span>{task.completedFrequency ?? 0}/{task.frequency}</span>}</span>
              {(task.repeatDays || (task.plannedStartTime && task.plannedEndTime)) && <span className="block truncate text-xs text-ink2">
                {habitWeekdayLabel(task.repeatDays)}
                {task.repeatDays && task.plannedStartTime && task.plannedEndTime ? ", " : ""}
                {task.plannedStartTime && task.plannedEndTime &&
                  `${localDateTime(task.plannedStartTime).slice(11)}–${localDateTime(task.plannedEndTime).slice(11)}`}
              </span>}
            </button>
            <CopyTaskButton task={task} className="mobile-task-copy" />
            {tab === "Tasks" && section === "Habits" && <button className="mobile-task-copy" aria-label={(todayInstances.find(instance => instance.templateId === task.id)?.isSkipped || skippedHabits[task.id]) ? `Restore ${task.title} today` : `Skip ${task.title} today`}
              title={(todayInstances.find(instance => instance.templateId === task.id)?.isSkipped || skippedHabits[task.id]) ? "Restore today" : "Skip today"}
              onClick={() => void toggleHabitSkip(task)}><SkipForward size={16} aria-hidden="true" /></button>}
            {!task.isCompleted && task.completedFrequency > 0 && <button className="chip r-md min-h-11 px-2 text-xs"
              aria-label={`Undo completion ${task.completedFrequency}`} onClick={() => void toggleTask(task, true)}>Undo</button>}
            {"_pendingLocal" in task && task._pendingLocal === true && <span className="text-xs text-hab">Pending sync</span>}
          </article>)}
        </div>
      </> : tab === "Analysis" ? <>
        <h1 className="mobile-display">Analysis</h1>
        <section className="mobile-brief analysis-xp" aria-labelledby="xp-title">
          <div className="analysis-heading">
            <div className="field-xp-heading">
              <Mascot pose="firefly" alt="Pip, the Karma XP companion" />
              <div><h2 id="xp-title">XP earned</h2><p>Last 7 days</p></div>
            </div>
            <button className={control} onClick={() => setFullGraph(true)}>View history</button>
          </div>
          <div className="analysis-total"><strong>{weekXP.toLocaleString()} XP</strong>
            <span>{weekChange >= 0 ? "+" : ""}{weekChange} vs. previous week</span></div>
          {hasLoggedXP ? <svg role="img" aria-label={`Daily XP: ${xpSeries.join(", ")}`} viewBox="0 0 300 90" preserveAspectRatio="none">
            <path d="M0 24H300 M0 52H300 M0 82H300" fill="none" stroke="var(--line)" vectorEffect="non-scaling-stroke" />
            <polyline points={xpLine} fill="none" stroke="var(--field-reward)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
          </svg> : <div className="analysis-no-data"><Mascot pose="firefly" /><span>Your first XP will start the trend.</span></div>}
          {hasLoggedXP && <div className="analysis-axis"><span>6 days ago</span><span>Today</span></div>}
          <div className="analysis-level">
            <div><strong>Level {level.level}</strong><span>{rankForLevel(level.level).title}</span></div>
            <progress className="mobile-xp-bar" value={level.percent} max={100} aria-label="Progress to next level" />
            <div><span>{user.xp.toLocaleString()} lifetime XP</span><span>{level.remaining.toLocaleString()} XP to next level</span></div>
          </div>
        </section>
        <ActivityChart dayLogs={dayLogs} streak={user.streakDays} coins={user.coins} />
        {fullGraph && <FullPerformanceGraph dayLogs={analysisLogs} onClose={() => setFullGraph(false)} />}
      </> : tab === "Fam" ? <div className="min-h-0 flex-1"><FamPageClient compact summary={famSummary} currentUserId={user.id} onNavDash={() => navigate("Today")} /></div>
        : null}
      <div className="assistant-settings-page" hidden={!settings || settingsPage !== "assistant" || compactWake} ref={setAssistantSettings} />
      {settings && settingsPage === "menu" && !compactWake && <button className={control} onClick={() => onSignOut ? onSignOut() : void signOut()}>Sign out</button>}
      <div data-assistant-surface hidden={!compactWake && (tab !== "Assistant" || settings || progress)} className="flex-1 min-h-0">
        <VoiceAssistantDock key={user.id} settingsContainer={assistantSettings} userId={user.id} activeScreen={compactWake ? "assistant" : assistantTask ? "task" : tab.toLowerCase()}
          selectedTask={compactWake ? null : assistantTask} visible={compactWake || (tab === "Assistant" && !settings && !progress)} embedded runLocal={runLocal}
          compact={compactWake} compactDismissRequest={compactDismissRequest}
          onCompactDismiss={() => setCompactWake(false)} onCompactExpand={() => navigate("Assistant")}
          onWake={() => { if (!native || !document.hidden) navigate("Assistant"); }} />
      </div>
      <Focus native={native} userId={user.id} tasks={focusTasks} visible={!compactWake && tab === "Focus" && !settings && !progress} />
    </section>
    <nav className="mobile-nav" aria-label="Karma tabs">
      {tabs.map(({ name, Icon }) => <button key={name} aria-current={!settings && !progress && tab === name ? "page" : undefined}
        onClick={() => navigate(name)} className="mobile-tab"><span className="mobile-tab-icon"><Icon size={19} aria-hidden="true" /></span><span>{name}</span></button>)}
    </nav>
    {shiftTask && <ScheduleTaskModal key={shiftTask.id} mode="schedule" heading="Shift to today" taskTitle={shiftTask.title}
      initial={{ tier: shiftTask.tier, category: shiftTask.category, venue: shiftTask.venue ?? "", frequency: shiftTask.frequency,
        duration: shiftTask.allocatedDuration, deadlineTime: shiftTask.deadlineTime && dayKey(new Date(shiftTask.deadlineTime)) === dayKey(shiftTask.openedAt) && +new Date(shiftTask.deadlineTime) > shiftTask.openedAt.getTime() ? localDateTime(shiftTask.deadlineTime).slice(11) : "" }}
      error={shiftError} submitLabel="Shift to today" onSubmit={shiftToToday} onClose={() => { if (!busyTasks.current.has(shiftTask.id)) setShiftTask(null); }} />}
    {durationTask && <div className="mobile-edit" role="dialog" aria-modal="true" aria-label="Confirm task duration">
      <div className="mobile-editor glass r-xl p-4 grid gap-3">
        <strong>{durationTask.title}</strong>
        <p>Did you spend at least {durationTask.allocatedDuration} minutes on this task?</p>
        <button className={primary} onClick={() => { setDurationTask(null); void toggleTask(durationTask, false, true); }}>Yes, complete</button>
        <button className={control} onClick={() => { setDurationTask(null); void toggleTask(durationTask, false, false); }}>Complete without bonus</button>
        <button className={control} onClick={() => setDurationTask(null)}>Cancel</button>
      </div>
    </div>}
    {editing && <div className="mobile-edit" role="dialog" aria-modal="true" aria-label="Edit task">
      <form className="mobile-editor glass r-xl p-4 grid gap-3" onSubmit={save}>
        <h2 className="font-display text-xl font-bold">{editing === "new" ? "New quest" : "Edit task"}</h2>
        {error && <p role="alert" className="text-sm text-rosy">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          {(["Details", "Schedule"] as const).map(name => <button key={name} type="button" className={control}
            aria-pressed={editorSection === name} onClick={() => setEditorSection(name)}>{name}</button>)}
        </div>
        <div className={editorSection === "Details" ? "grid gap-3" : "hidden"}>
        <label className="grid gap-1 text-sm">Title<input className={control} name="title" defaultValue={editing === "new" ? "" : editing.title} required={editorSection === "Details"} maxLength={120} /></label>
        <label className="grid gap-1 text-sm">Venue (optional)<input className={control} name="venue" defaultValue={editing === "new" ? "" : editing.venue ?? ""} maxLength={200} /></label>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-sm">Tier<select className={control} name="tier" defaultValue={editing === "new" ? "C" : editing.tier}>
            {Object.keys(TaskTier).map(tier => <option key={tier}>{tier}</option>)}
          </select></label>
          <label className="grid gap-1 text-sm">Repetitions<input className={control + " min-w-0"} name="frequency" type="number" min={1} max={50}
            defaultValue={editing === "new" ? 1 : editing.frequency ?? 1} required /></label>
        </div>
        </div>
        <div className={editorSection === "Schedule" ? "grid gap-2" : "hidden"}>
          {(editing === "new" || editing.type === "DAILY") && <label className="grid gap-1 text-sm">Scheduled day
            <input className={control + " min-w-0"} name="scheduledDate" type="date" defaultValue={editing === "new" ? today : localDateTime(editing.scheduledDate).slice(0, 10)} />
          </label>}
          {editing !== "new" && editing.type === "WEEKLY" && <fieldset>
            <legend className="text-sm">Repeat days</legend>
            <div className="grid grid-cols-4 gap-1">
              {weekdays.map((name, index) => <label key={name} className="flex min-h-11 items-center gap-1 text-xs">
                <input type="checkbox" name="repeatDays" value={index} defaultChecked={editing.repeatDays?.split(",").includes(String(index))} />{name}
              </label>)}
            </div>
          </fieldset>}
          <label className="grid gap-1 text-sm">Deadline<input className={control + " min-w-0"} name="deadline" type="datetime-local"
            defaultValue={editing === "new" ? "" : localDateTime(editing.deadlineTime)} /></label>
          <label className="grid gap-1 text-sm">Duration in minutes<input className={control + " min-w-0"} name="duration" type="number" min={1} max={1440}
            defaultValue={editing === "new" ? "" : editing.allocatedDuration ?? ""} /></label>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          {editing !== "new" && <CopyTaskButton task={editing} className="mobile-task-copy" />}
          {editing !== "new" && <button type="button" className={control}
            onClick={() => { setAssistantTask(editing); setEditing(null); navigate("Assistant"); }}>Ask assistant</button>}
          {editing !== "new" && <button type="button" className={control + " mr-auto text-rosy"}
            onClick={async () => {
              if (!window.confirm(`Delete “${editing.title}”?`)) return;
              try { if (!(await deleteTask(editing.id))?.success) throw new Error(); setEditing(null); }
              catch { setError("Could not delete this task."); }
            }}>Delete</button>}
          <button type="button" className={control} onClick={() => setEditing(null)}>Cancel</button>
          <button className={primary}>Save</button>
        </div>
      </form>
    </div>}
  </main>;
}
