import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Pause, Play, RotateCcw } from "lucide-react";
import { LocalNotifications } from "@capacitor/local-notifications";
import AudioDock from "../src/app/dashboard/components/AudioDock";
import { Playback } from "./Playback";
import ThemeArtwork from "../src/app/components/ThemeArtwork";
import { executeFocusTransition, FOCUS_SESSION_KEY, idleFocus, readFocusRuntime, type FocusTransition } from "../src/lib/assistant/focusRuntime";
import { dispatchFocusCompleted } from "../src/lib/assistant/focusCommands";
import { captureForegroundFocusBinding, FOCUS_AUTHORITY_CHANNEL, type AccountFocusResult } from "../src/lib/assistant/focusAuthority";
import { FOCUS_ASYNC_COMMAND_EVENT, focusCommandResult, type FocusAsyncCommandRequest } from "../src/lib/assistant/focusCommands";
import type { FocusSessionSnapshot } from "../src/lib/assistant/focusSession";
import { FOCUS_HANDOFF_EVENT, type FocusHandoffRequest } from "../src/lib/assistant/focusWorkflowHandoff";
import { scheduleFocusEndCue } from "../src/lib/assistant/focusEndCue";
import { executeForegroundAlarmFocus } from "../src/lib/assistant/focusAlarmForeground";
import type { FocusCueTransition } from "../src/lib/assistant/focusAlarmIntent";

type FocusTask = { id: string; title: string };

function loadFocusSession(native: boolean) {
  try { return native || typeof window === "undefined" ? idleFocus() : readFocusRuntime(localStorage) ?? idleFocus(); }
  catch { return idleFocus(); }
}

export function Focus({ visible, native, userId, tasks = [] }: { visible: boolean; native: boolean; userId?: string; tasks?: FocusTask[] }) {
  const [view, setView] = useState<"Timer" | "Audio">("Timer");
  const [initialSession] = useState(() => loadFocusSession(native));
  const [endsAt, setEndsAt] = useState<number | null>(initialSession.endsAt);
  const [seconds, setSeconds] = useState(initialSession.remainingSeconds);
  const [duration, setDuration] = useState(initialSession.durationSeconds);
  const [sessionId, setSessionId] = useState<string | null>(initialSession.sessionId ?? null);
  const [taskId, setTaskId] = useState<string | null>(initialSession.taskId ?? null);
  const [taskTitle, setTaskTitle] = useState<string | null>(initialSession.taskTitle ?? null);
  const [companionLine, setCompanionLine] = useState("");
  const [focusEndNotification, setFocusEndNotification] = useState(false);
  const [routineCueEnabled, setRoutineCueEnabled] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState("");
  const [storageMessage, setStorageMessage] = useState("");
  const [authorityReady, setAuthorityReady] = useState(!native);
  // The unscoped legacy snapshot is preserved, not imported or mutated by native Focus.
  const [legacyTimer] = useState(() => {
    try { return native && typeof window !== "undefined" && localStorage.getItem(FOCUS_SESSION_KEY) !== null; }
    catch { return false; }
  });
  const mounted = useRef(false);
  const commandQueue = useRef<Promise<unknown>>(Promise.resolve());
  const completedSessionRef = useRef<string | null>(null);
  const projectedHandoffRef = useRef<string | null>(null);
  const deadlineRef = useRef(initialSession.endsAt);

  const reportFocusStarted = useCallback((endsAt: number) => {
    if (!native || !userId || !mounted.current || !captureForegroundFocusBinding(userId)()) return;
    const eventKey = `FOCUS_STARTED:${FOCUS_SESSION_KEY}:${Math.floor(endsAt / 1000)}`;
    void fetch("/api/assistant/rules/events", { method: "POST", headers: {
      "Content-Type": "application/json", "X-Karma-Account": userId,
    }, body: JSON.stringify({ triggerType: "FOCUS_STARTED", eventKey, occurredAt: new Date().toISOString() }) })
      .then(response => response.json()).then(data => {
        if (Array.isArray(data?.notifications)) return import("../src/lib/assistant/ruleDevice").then(({ deliverRuleNotices }) => deliverRuleNotices(data.notifications, userId));
      }).catch(() => {});
  }, [native, userId]);

  const applySession = useCallback((session: FocusSessionSnapshot) => {
    deadlineRef.current = session.endsAt;
    setDuration(session.durationSeconds); setSeconds(session.remainingSeconds); setEndsAt(session.endsAt);
    setSessionId(session.sessionId ?? null);
    setTaskId(session.taskId ?? null); setTaskTitle(session.taskTitle ?? null);
  }, []);
  const runFocus = useCallback((command: FocusTransition | FocusCueTransition) => {
    // Serialize UI requests as well as the durable cross-WebView transaction.
    // Capture the account/session before waiting on either queue.
    const owner = native && userId ? captureForegroundFocusBinding(userId) : () => !native;
    const current = () => mounted.current && owner();
    const work = commandQueue.current.catch(() => {}).then(async () => {
      let result: AccountFocusResult;
      try {
        if (!current()) return {ok:false,reason:"storage-unverified"} as const;
        result = native && userId ? await executeForegroundAlarmFocus(userId, command, current) : command.kind === "set-focus-cue" ? {ok:false,reason:"storage-unverified"} : executeFocusTransition(localStorage, command);
      } catch { result = {ok:false,reason:"storage-unverified"}; }
      if (!current()) return {ok:false,reason:"storage-unverified"} as const;
      if (result.ok) {
        applySession(result.session); setAuthorityReady(true); setStorageMessage("");
        if (native && result.alarmIntent) {
          setFocusEndNotification(result.alarmIntent.persistent);
          setRoutineCueEnabled(result.alarmIntent.routine && (result.session.endsAt !== null || result.session.paused));
        }
      }
      if (result.alarmStatus === "UNCERTAIN" || result.alarmStatus === "STALE") setNotificationMessage("Timer state and notification scheduling are separate. The completion cue could not be verified. Reopen Karma to reconcile it.");
      else if (result.alarmStatus === "SCHEDULED" || result.alarmStatus === "CANCELLED") setNotificationMessage("");
      if (!result.ok && result.reason === "storage-unverified") {
        setStorageMessage("Focus storage could not be verified. No timer change was confirmed.");
      }
      return result;
    });
    commandQueue.current = work;
    return work;
  }, [applySession, native, userId]);
  useEffect(() => {
    mounted.current = true;
    const refresh = () => { void runFocus({kind:"status"}); };
    const visibleRefresh = () => { if (!document.hidden) refresh(); };
    let channel: BroadcastChannel | undefined;
    if (native) {
      try {
        channel = new BroadcastChannel(FOCUS_AUTHORITY_CHANNEL);
        channel.onmessage = event => { if (event.data?.account === userId) refresh(); };
      } catch { /* Visibility restores the latest state if the channel is unavailable. */ }
    }
    refresh();
    window.addEventListener("focus",refresh);
    document.addEventListener("visibilitychange",visibleRefresh);
    return () => { mounted.current = false; channel?.close(); window.removeEventListener("focus",refresh); document.removeEventListener("visibilitychange",visibleRefresh); };
  }, [native,userId,runFocus]);
  async function toggleFocusEndNotification() {
    if (!native || !userId) return;
    const enable = !(focusEndNotification || routineCueEnabled);
    try {
      if (enable) {
        let permission = await LocalNotifications.checkPermissions();
        if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
        if (permission.display !== "granted") {
          setNotificationMessage("Allow notifications in Android settings to turn on the focus-end cue.");
          return;
        }
      }
      const result = await runFocus({kind:"set-focus-cue", mode:"persistent", enabled:enable});
      if (!result.ok) setNotificationMessage("The cue preference could not be durably changed.");
    } catch { setNotificationMessage("Could not check notification access. Try again from Android settings."); }
  }

  useEffect(() => {
    if (!companionLine) return;
    const timeout = window.setTimeout(() => setCompanionLine(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [companionLine]);

  useEffect(() => {
    if (initialSession.completedAt == null || !initialSession.sessionId || initialSession.remainingSeconds !== 0) return;
    if (completedSessionRef.current === initialSession.sessionId) return;
    completedSessionRef.current = initialSession.sessionId;
    dispatchFocusCompleted(initialSession.taskId ?? null, initialSession.sessionId, initialSession.completedAt);
  }, [initialSession]);

  useEffect(() => {
    if (!endsAt) return;
    const owner = native && userId ? captureForegroundFocusBinding(userId) : () => !native;
    const update = () => {
      // A queued tick from the previous timer must not overwrite a newly
      // committed transition before React runs the old effect cleanup.
      if (deadlineRef.current !== endsAt) return;
      if (!mounted.current || !owner()) return;
      const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) {
        const completionKey = sessionId ?? `legacy:${endsAt}`;
        if (completedSessionRef.current !== completionKey) {
          completedSessionRef.current = completionKey;
          dispatchFocusCompleted(taskId, sessionId, endsAt);
        }
        deadlineRef.current = null;
        setEndsAt(null);
        setRoutineCueEnabled(false);
        if (userId && native) {
          const eventKey = `FOCUS_ENDED:${FOCUS_SESSION_KEY}:${Math.floor(endsAt / 1000)}`;
          void fetch("/api/assistant/rules/events", { method: "POST", headers: {
            "Content-Type": "application/json", "X-Karma-Account": userId,
          }, body: JSON.stringify({ triggerType: "FOCUS_ENDED", eventKey, occurredAt: new Date(endsAt).toISOString() }) })
            .then(response => response.json()).then(data => {
              if (Array.isArray(data?.notifications)) return import("../src/lib/assistant/ruleDevice").then(({ deliverRuleNotices }) => deliverRuleNotices(data.notifications, userId));
            }).catch(() => {});
        }
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [endsAt, native, sessionId, taskId, userId]);

  useEffect(() => {
    const command = (event: Event) => {
      const detail = (event as CustomEvent<FocusAsyncCommandRequest>).detail;
      if (!detail || detail.pending) return;
      if ((native && detail.expectedAccount !== userId) || (detail.expectedAccount && detail.expectedAccount !== userId)) {
        detail.pending = Promise.resolve({success:false,message:"The Focus account changed; no command was confirmed."}); return;
      }
      detail.pending = (async () => {
        const action = detail.command;
        const transition: FocusTransition = action.kind === "start" ? {kind:"start",minutes:action.minutes,
          ...(detail.linkedTask ? {taskId:detail.linkedTask.id,taskTitle:detail.linkedTask.title} : detail.clearTask ? {taskId:null,taskTitle:null} : {})} :
          action.kind === "adjust" ? {kind:"adjust",seconds:action.seconds} : {kind:action.kind};
        const result = await runFocus(transition);
        if (result.ok && action.kind === "start") {
          setView("Timer");
          if (result.session.endsAt !== null) reportFocusStarted(result.session.endsAt);
        }
        return focusCommandResult(action,result);
      })();
    };
    const reviewedStart = async (event: Event) => {
      const detail = (event as CustomEvent<FocusHandoffRequest>).detail;
      if (!native || !userId || document.hidden || !detail || detail.account !== userId ||
          !Number.isSafeInteger(detail.startedAt) || !Number.isSafeInteger(detail.minutes) || detail.minutes < 1 || detail.minutes > 180 ||
          projectedHandoffRef.current === detail.proposalId) return;
      // Projection only: the handoff has already persisted the start.
      const result = await runFocus({kind:"status"});
      if (!result.ok || result.session.endsAt !== detail.startedAt + detail.minutes * 60_000 || result.state.state !== "running" || projectedHandoffRef.current === detail.proposalId) return;
      projectedHandoffRef.current = detail.proposalId;
      setView("Timer");
      reportFocusStarted(result.session.endsAt);
    };
    const breakCue = (event: Event) => {
      const detail = (event as CustomEvent<{ handled: boolean; expectedAccount?: string; execute?: () => Promise<{ ok: boolean; message: string }> }>).detail;
      if (!detail || detail.expectedAccount !== userId) return;
      const owner = userId ? captureForegroundFocusBinding(userId) : () => false;
      const cueEndsAt = deadlineRef.current;
      if (!native || !cueEndsAt || cueEndsAt <= Date.now()) {
        detail.handled = false;
        return;
      }
      detail.handled = true;
      detail.execute = async () => scheduleFocusEndCue({
        endsAt: cueEndsAt,
        permission: async () => {
          let permission = await LocalNotifications.checkPermissions();
          if (permission.display !== "granted") permission = await LocalNotifications.requestPermissions();
          return permission.display === "granted";
        },
        schedule: async () => {
          if (!owner() || !mounted.current) throw new Error("Focus account changed");
          const result = await runFocus({kind:"set-focus-cue",mode:"routine",enabled:true,expectedDeadline:cueEndsAt});
          if (!result.ok || result.alarmStatus !== "SCHEDULED") throw new Error("Focus cue scheduling unverified");
        },
      });
    };
    window.addEventListener(FOCUS_ASYNC_COMMAND_EVENT, command);
    window.addEventListener(FOCUS_HANDOFF_EVENT, reviewedStart);
    window.addEventListener("karma:schedule-focus-break-cue", breakCue);
    return () => {
      window.removeEventListener(FOCUS_ASYNC_COMMAND_EVENT, command);
      window.removeEventListener(FOCUS_HANDOFF_EVENT, reviewedStart);
      window.removeEventListener("karma:schedule-focus-break-cue", breakCue);
    };
  }, [native, reportFocusStarted, userId, runFocus]);

  const running = !!endsAt && seconds > 0;
  return <div data-focus-surface className={visible ? "min-h-0 min-w-0 w-full max-w-full flex flex-1 flex-col gap-3 overflow-auto" : "min-h-0 shrink-0"}>
    {visible && <>
    <div className={`flex min-h-0 min-w-0 w-full flex-col gap-3 ${view === "Timer" ? "flex-1" : "shrink-0"}`}>
      <h1 className="mobile-display shrink-0">Focus</h1>
      <div className="mobile-segments grid shrink-0 grid-cols-2">
        {(["Timer", "Audio"] as const).map(name => <button key={name} aria-pressed={view === name}
          className="chip r-md min-h-11 text-sm font-semibold"
          onClick={() => setView(name)}>{name}</button>)}
      </div>
      {view === "Timer" && <div className="field-focus-content grid min-w-0 w-full grid-cols-[minmax(0,1fr)] gap-3 text-center">
        <div className="field-focus-stage min-w-0 max-w-full" data-focus-state={running ? "running" : seconds === 0 ? "complete" : "ready"}>
          <ThemeArtwork role="focus-skar" alt="Tock and Skar settling into a focus session" interactive onReaction={setCompanionLine} />
          <div className="mobile-timer">
            <svg viewBox="0 0 160 160" aria-hidden="true">
              <circle cx="80" cy="80" r="73" />
              <circle cx="80" cy="80" r="73" pathLength="100" strokeDasharray={`${100 * seconds / duration} 100`} />
            </svg>
            <div>
              <p className="font-display tabular-nums text-4xl font-extrabold">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>
          <p className="mt-1 text-xs text-ink2 [overflow-wrap:anywhere]">{seconds === 0 ? "Session complete" : companionLine || (taskTitle ? `On ${taskTitle}` : running ? "In focus" : "Focus session")}</p>
            </div>
          </div>
        </div>
        <label className="chip r-md flex min-h-11 items-center gap-2 px-3 text-left text-sm">
          <span className="shrink-0 font-semibold">Focus task</span>
          <select className="min-w-0 max-w-full flex-1 bg-transparent text-right" aria-label="Focus task" value={taskId ?? ""}
            disabled={!authorityReady || running} onChange={event => {
              const selected = tasks.find(task => task.id === event.target.value);
              runFocus({kind:"select-task",taskId:selected?.id ?? null,taskTitle:selected?.title ?? null});
            }}>
            <option value="">No task selected</option>
            {tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </label>
        <div className="mobile-segments grid grid-cols-3" aria-label="Focus duration">
          {[15, 25, 45].map(minutes => <button key={minutes} type="button" className="r-md min-h-11 text-sm"
            disabled={!authorityReady || running} aria-pressed={duration === minutes * 60}
            onClick={() => { runFocus({kind:"select-duration",minutes}); }}>{minutes} min</button>)}
        </div>
        <div className="flex gap-2">
          <button className="mobile-primary flex flex-1 items-center justify-center gap-2 min-h-12 px-4 font-bold" disabled={!authorityReady} onClick={async () => {
            const current = await runFocus({kind:"status"});
            if (!current.ok) return;
            if (current.state.state === "running") runFocus({kind:"pause"});
            else if (current.state.state === "paused") runFocus({kind:"resume"});
            else {
              const result = await runFocus({kind:"start-current"});
              if (result.ok && result.session.endsAt !== null) { reportFocusStarted(result.session.endsAt); }
            }
          }}>{running ? <Pause size={16} /> : <Play size={16} />}{running ? "Pause timer" : "Start focus"}</button>
          <button className="mobile-control grid size-12 place-items-center" aria-label="Reset" disabled={!authorityReady} onClick={() => { void runFocus({kind:"stop"}); }}><RotateCcw size={16} /></button>
        </div>
        {!authorityReady && !storageMessage && <p className="text-xs text-ink2" role="status">Loading your Focus session…</p>}
        {legacyTimer && <p className="text-xs text-ink2">An older, unassigned timer snapshot was preserved but not imported into your account.</p>}
        {storageMessage && <p className="text-xs text-rose-600" role="status">{storageMessage}</p>}
        {native && <div className="chip r-md grid gap-1 p-3 text-left">
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={focusEndNotification || routineCueEnabled} onChange={() => void toggleFocusEndNotification()} />
            <Bell size={16} aria-hidden="true" /> Notify me when focus ends
          </label>
          <p className="pl-6 text-xs text-ink2">On this device · Android may delay alerts.</p>
          {notificationMessage && <p className="pl-6 text-xs text-rose-600" role="status">{notificationMessage}</p>}
        </div>}
      </div>}

    </div>
    </>}
    {native ? <>
      <Playback expanded={visible && view === "Audio"} />
      <div hidden={!visible || view !== "Audio"} className="min-h-0 min-w-0 max-w-full overflow-auto"><AudioDock ambienceOnly /></div>
    </> : <div hidden={!visible || view !== "Audio"} className="min-h-0 min-w-0 max-w-full overflow-auto"><AudioDock /></div>}
  </div>;
}
