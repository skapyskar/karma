"use client";

import React, { useEffect, useRef, useState } from "react";
import { Play, Pause, RotateCcw, X } from "lucide-react";
import { HudButton, ModalTitle } from "../../components/ui";
import { boundedFocusAdjustment, dispatchFocusCompleted } from "@/lib/assistant/focusCommands";
import { clearAssistantFocusSession, persistAssistantFocusSession, remainingFocusSeconds, type FocusSessionSnapshot } from "@/lib/assistant/focusSession";

interface TaskTimerProps {
  taskId?: string | null;
  taskTitle: string;
  initialMinutes: number;
  sessionId?: string;
  accountId?: string;
  initialSession?: FocusSessionSnapshot;
  visible?: boolean;
  /** True when the task has a time limit — finishing the countdown completes it. */
  hasAllocatedDuration: boolean;
  onClose: () => void;
  onTimerComplete?: () => void;
  autoStart?: boolean;
}

export default function TaskTimer({
  taskId = null,
  taskTitle,
  initialMinutes,
  sessionId,
  accountId,
  initialSession,
  visible = true,
  hasAllocatedDuration,
  onClose,
  onTimerComplete,
  autoStart = false,
}: TaskTimerProps) {
  const [timerSessionId] = useState(() => initialSession?.sessionId ?? sessionId ?? crypto.randomUUID());
  const [totalSeconds, setTotalSeconds] = useState(() => initialSession ? remainingFocusSeconds(initialSession) : initialMinutes * 60);
  const [sessionDuration, setSessionDuration] = useState(() => initialSession?.durationSeconds ?? initialMinutes * 60);
  const [deadline, setDeadline] = useState<number | null>(() => initialSession ? initialSession.endsAt : autoStart ? Date.now() + initialMinutes * 60_000 : null);
  const [paused, setPaused] = useState(() => initialSession?.paused ?? false);
  const [running, setRunning] = useState(() => initialSession ? initialSession.endsAt !== null && initialSession.endsAt > Date.now() : autoStart);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const completedRef = useRef(false);

  const initialSeconds = Math.max(1, initialMinutes * 60);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const done = totalSeconds === 0;

  useEffect(() => {
    const control = (event: Event) => {
      const detail = (event as CustomEvent<{ action: "pause" | "resume" | "stop" | "adjust"; seconds?: number; handled: boolean; appliedSeconds?: number; previousDurationSeconds?: number; state?: unknown }>).detail;
      if (!detail) return;
      const active = running || paused || totalSeconds < initialSeconds || done;
      if (detail.action === "pause" && running) { setRunning(false); setPaused(true); setDeadline(null); }
      else if (detail.action === "resume" && !running && active && !done) {
        setRunning(true); setPaused(false); setDeadline(Date.now() + totalSeconds * 1000);
      }
      else if (detail.action === "stop" && active) {
        completedRef.current = false; setRunning(false); setPaused(false); setDeadline(null); setTotalSeconds(initialSeconds);
        if (accountId && sessionId) clearAssistantFocusSession(localStorage, accountId);
      }
      else if (detail.action === "adjust" && active && Number.isSafeInteger(detail.seconds) && detail.seconds !== 0) {
        const adjusted = boundedFocusAdjustment(totalSeconds, sessionDuration, Number(detail.seconds));
        if (!adjusted) return;
        detail.previousDurationSeconds = sessionDuration;
        detail.appliedSeconds = adjusted.appliedSeconds;
        setTotalSeconds(adjusted.remainingSeconds);
        setSessionDuration(adjusted.durationSeconds);
        if (running) setDeadline(Date.now() + adjusted.remainingSeconds * 1000);
      } else return;
      const nextRemaining = detail.action === "stop" ? initialSeconds : detail.action === "adjust"
        ? boundedFocusAdjustment(totalSeconds, sessionDuration, Number(detail.seconds))?.remainingSeconds ?? totalSeconds : totalSeconds;
      if (detail.action === "stop") setSessionDuration(initialSeconds);
      detail.state = { state: detail.action === "stop" ? "idle" : detail.action === "pause" ? "paused" : running ? "running" : paused ? "paused" : "idle",
        remainingSeconds: nextRemaining, durationSeconds: detail.action === "stop" ? initialSeconds
          : detail.action === "adjust" ? boundedFocusAdjustment(totalSeconds, sessionDuration, Number(detail.seconds))?.durationSeconds ?? sessionDuration : sessionDuration,
        taskId, taskTitle, sessionId: detail.action === "stop" ? null : timerSessionId };
      detail.handled = true;
    };
    const status = (event: Event) => {
      const detail = (event as CustomEvent<{ handled: boolean; state?: string; remainingSeconds?: number; durationSeconds?: number; taskId?: string | null; taskTitle?: string | null; sessionId?: string | null; snapshot?: unknown }>).detail;
      const remainingSeconds = running ? totalSeconds : totalSeconds;
      const state = done ? "complete" : running ? "running" : paused ? "paused" : "idle";
      detail.state = state;
      detail.remainingSeconds = remainingSeconds;
      detail.durationSeconds = sessionDuration;
      detail.taskId = taskId;
      detail.taskTitle = taskTitle;
      detail.sessionId = timerSessionId;
      detail.snapshot = { state, remainingSeconds, durationSeconds: sessionDuration, taskId, taskTitle, sessionId: timerSessionId };
      detail.handled = true;
    };
    window.addEventListener("karma:focus-control", control);
    window.addEventListener("karma:focus-status", status);
    return () => {
      window.removeEventListener("karma:focus-control", control);
      window.removeEventListener("karma:focus-status", status);
    };
  }, [accountId, done, initialSeconds, paused, running, sessionDuration, sessionId, taskId, taskTitle, timerSessionId, totalSeconds]);

  useEffect(() => {
    if (done) {
      const endedAt = initialSession?.completedAt ?? deadline ?? Date.now();
      if (!completedRef.current) {
        completedRef.current = true;
        dispatchFocusCompleted(taskId, timerSessionId, endedAt);
      }
      if (accountId && sessionId) clearAssistantFocusSession(localStorage, accountId);
      return;
    }
    if (!accountId || !sessionId) return;
    if (!running && !paused) {
      clearAssistantFocusSession(localStorage, accountId);
      return;
    }
    const snapshot: FocusSessionSnapshot = { durationSeconds: sessionDuration,
      remainingSeconds: running ? sessionDuration : totalSeconds, endsAt: running ? deadline : null, paused,
      sessionId: timerSessionId, taskId, taskTitle };
    persistAssistantFocusSession(localStorage, accountId, snapshot);
  }, [accountId, deadline, done, initialSession?.completedAt, paused, running, sessionDuration, sessionId, taskId, taskTitle, timerSessionId, totalSeconds]);

  useEffect(() => {
    if (!running || deadline === null) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setTotalSeconds(remaining);
      if (remaining === 0) {
        setRunning(false);
        setPaused(false);
        if (!completedRef.current) {
          completedRef.current = true;
          dispatchFocusCompleted(taskId, timerSessionId, deadline);
          if (hasAllocatedDuration && onTimerComplete) setTimeout(onTimerComplete, 400);
        }
      }
    };
    update();
    const interval = setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", update); };
  }, [deadline, running, hasAllocatedDuration, onTimerComplete, taskId, timerSessionId]);

  const applyEdit = () => {
    const parts = editValue.split(":").map((p) => parseInt(p) || 0);
    let secs = 0;
    if (parts.length === 3) secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
    else if (parts.length === 2) secs = parts[0] * 60 + parts[1];
    else secs = parts[0] * 60;
    if (secs > 0) {
      const next = Math.min(secs, sessionId ? 180 * 60 : 24 * 3600);
      setTotalSeconds(next); setSessionDuration(next); if (running) setDeadline(Date.now() + next * 1000);
    }
    setEditing(false);
  };

  const addMinutes = (m: number) => {
    const delta = m * 60;
    const next = Math.max(0, Math.min(sessionId ? 180 * 60 : 24 * 3600, totalSeconds + delta));
    setTotalSeconds(next);
    if (running) setDeadline(previous => previous === null ? null : previous + (next - totalSeconds) * 1000);
    setSessionDuration((prev) => Math.max(60, Math.min(180 * 60, prev + delta)));
  };

  // Progress ring geometry
  const R = 88;
  const C = 2 * Math.PI * R;
  const progress = Math.max(0, Math.min(1, totalSeconds / sessionDuration));

  return (
    <div hidden={!visible} role="dialog" aria-label="Focus timer" className="fixed inset-0 bg-black/60 backdrop-blur-md z-50 flex items-center justify-center p-4">
      <div className="animate-rise glass r-xl shadow-[0_0_80px_var(--glow)] w-full max-w-md p-6">
        <div className="flex justify-between items-start mb-2">
          <div className="min-w-0">
            <ModalTitle>Focus timer</ModalTitle>
            <p className="text-xs text-ink3 truncate">{taskTitle}</p>
          </div>
          <button
            onClick={onClose}
            className="p-2 r-md text-ink3 hover:text-rosy hover:bg-rosy/10 transition-all"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Ring */}
        <div className="relative w-56 h-56 mx-auto my-4">
          <svg viewBox="0 0 200 200" className="w-full h-full -rotate-90">
            <defs>
              <linearGradient id="timerGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--acc)" />
                <stop offset="100%" stopColor="var(--acc2)" />
              </linearGradient>
            </defs>
            <circle cx="100" cy="100" r={R} fill="none" stroke="var(--line)" strokeWidth="7" />
            <circle
              cx="100"
              cy="100"
              r={R}
              fill="none"
              stroke={done ? "var(--rose)" : "url(#timerGrad)"}
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - progress)}
              style={{
                transition: "stroke-dashoffset 1s linear",
                filter: `drop-shadow(0 0 8px var(--glow))`,
              }}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            {editing ? (
              <input
                autoFocus
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onBlur={applyEdit}
                onKeyDown={(e) => e.key === "Enter" && applyEdit()}
                placeholder="mm or hh:mm"
                className="w-32 chip !border-acc/50 r-md text-ink text-center text-xl font-mono py-1.5 focus:outline-none"
              />
            ) : (
              <button
                className={`font-display text-4xl font-extrabold tracking-wide font-mono ${
                  done ? "text-rosy animate-pulse" : "grad-text"
                }`}
                onClick={() => {
                  if (!running) {
                    setEditValue(`${hours ? hours + ":" : ""}${minutes}:${String(seconds).padStart(2, "0")}`);
                    setEditing(true);
                  }
                }}
                title={running ? undefined : "Click to edit"}
              >
                {hours > 0 && `${String(hours).padStart(2, "0")}:`}
                {String(minutes).padStart(2, "0")}:{String(seconds).padStart(2, "0")}
              </button>
            )}
            {done ? (
              <p className="text-rosy text-xs font-semibold mt-2 animate-blink">time&apos;s up</p>
            ) : (
              !running && <p className="text-ink3 text-[10px] mt-2">tap time to edit</p>
            )}
          </div>
        </div>

        {/* Quick adjust */}
        <div className="flex justify-center gap-2 mb-4">
          {[-5, -1, +1, +5, +15].map((m) => (
            <HudButton
              key={m}
              variant={m < 0 ? "danger" : "ghost"}
              disabled={running}
              onClick={() => addMinutes(m)}
            >
              {m > 0 ? `+${m}` : m}m
            </HudButton>
          ))}
        </div>

        <div className="flex gap-2.5">
          {!running ? (
            <HudButton
              variant="primary"
              className="flex-1 py-3 text-sm"
              disabled={done || editing}
              onClick={() => { setRunning(true); setPaused(false); setDeadline(Date.now() + totalSeconds * 1000); }}
            >
              <Play className="w-4 h-4 inline -mt-0.5 mr-1.5" /> Start
            </HudButton>
          ) : (
            <HudButton variant="gold" className="flex-1 py-3 text-sm" onClick={() => { setRunning(false); setPaused(true); setDeadline(null); }}>
              <Pause className="w-4 h-4 inline -mt-0.5 mr-1.5" /> Pause
            </HudButton>
          )}
          <HudButton
            variant="ghost"
            className="py-3 px-5"
            onClick={() => {
              setRunning(false);
              setPaused(false);
              setDeadline(null);
              completedRef.current = false;
              setTotalSeconds(initialMinutes * 60);
              setSessionDuration(initialMinutes * 60);
              if (accountId && sessionId) clearAssistantFocusSession(localStorage, accountId);
            }}
          >
            <RotateCcw className="w-4 h-4" />
          </HudButton>
        </div>

        {hasAllocatedDuration && (
          <p className="text-[11px] text-ink3 text-center mt-4">
            Finishing the countdown auto-completes the quest with the +25% time bonus.
          </p>
        )}
      </div>
    </div>
  );
}
