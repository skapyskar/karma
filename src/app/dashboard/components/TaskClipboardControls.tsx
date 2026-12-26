"use client";

import { useState } from "react";
import { Check, ClipboardPaste, Copy } from "lucide-react";
import type { Task } from "../../../../prisma/generated/client";
import { readClipboard, writeClipboard } from "@/lib/deviceShare";
import { copyTaskText, prepareTaskPaste } from "@/lib/taskClipboard";
import { createTask } from "./taskApi";

let inAppCopy = "";

export function CopyTaskButton({ task, className = "" }: { task: Task; className?: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    inAppCopy = copyTaskText(task);
    try {
      await writeClipboard(inAppCopy);
      setStatus("Copied");
    } catch {
      setStatus("Copied in Karma");
    }
  }
  return <button type="button" className={`field-copy-task ${className}`}
    aria-label={`Copy task ${task.title}`} title={status || "Copy task"} onClick={() => void copy()}>
    {status ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
    <span className="sr-only" role="status">{status}</span>
  </button>;
}

export function PasteTaskControl({ type, weekday, className = "", onPasted }: {
  type: Task["type"]; weekday?: number; className?: string; onPasted?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  async function paste() {
    setBusy(true);
    setFailed(false);
    setStatus("");
    try {
      const text = await readClipboard().catch(() => inAppCopy);
      const task = prepareTaskPaste(text, { type, weekday });
      if (!(await createTask(task))?.success) throw new Error("Could not save the pasted task on this device.");
      setStatus(`Pasted “${task.title}”.`);
      onPasted?.();
    } catch (error) {
      setFailed(true);
      setStatus(error instanceof Error ? error.message : "Could not paste this task.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="field-paste-task">
    <button type="button" className={`field-icon-action ${className}`} aria-label="Paste task" title="Paste task" disabled={busy} onClick={() => void paste()}>
      <ClipboardPaste size={16} aria-hidden="true" />
    </button>
    <span className="field-paste-status" role={failed ? "alert" : "status"}>{status}</span>
  </div>;
}
