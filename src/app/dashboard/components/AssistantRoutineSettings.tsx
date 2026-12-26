"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { runRoutineWithDeviceActions } from "@/lib/assistant/routineDeviceClient";

type JsonSchema = { type?: string; description?: string; enum?: string[]; minimum?: number; maximum?: number; properties?: Record<string, JsonSchema>; required?: string[] };
type RoutineStep = { capabilityId: string; input: Record<string, unknown> };
type Capability = { id: string; name: string; description: string; inputSchema: JsonSchema };
type Routine = { id: string; name: string; version: number; enabled: boolean; steps: RoutineStep[]; preview: Array<{ order: number; capabilityId: string; description: string; risk: string; policy: string; input: Record<string, unknown> }>; versions: Array<{ version: number; name: string; createdAt: string; stepsJson: unknown }>; runs: Array<{ id: string; requestId: string; routineVersion: number; status: string; createdAt: string; resultsJson?: unknown }> };

function displayInput(input: Record<string, unknown>) {
  const values = Object.entries(input).filter(([, value]) => value !== "");
  return values.length ? values.map(([key, value]) => `${key}: ${String(value)}`).join(" · ") : "No extra settings";
}

export default function AssistantRoutineSettings({ userId }: { userId: string }) {
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<RoutineStep[]>([]);
  const [capabilityId, setCapabilityId] = useState("");
  const [stepInput, setStepInput] = useState<Record<string, unknown>>({});
  const [editing, setEditing] = useState<{ id: string; version: number } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const pendingRunIds = useRef(new Map<string, string>());

  const selectedCapability = useMemo(() => capabilities.find(item => item.id === capabilityId) ?? null, [capabilities, capabilityId]);

  const request = useCallback(async (path: string, method = "GET", body?: Record<string, unknown>) => {
    const response = await fetch(path, { method, cache: "no-store", headers: {
      "Content-Type": "application/json", "X-Karma-Account": userId,
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? "Could not complete this routine action.");
    return data;
  }, [userId]);

  const reload = useCallback(async () => {
    const data = await request("/api/assistant/routines");
    setRoutines(Array.isArray(data.routines) ? data.routines : []);
    setCapabilities(Array.isArray(data.availableCapabilities) ? data.availableCapabilities : []);
  }, [request]);

  useEffect(() => {
    const refresh = (event?: Event) => {
      const kinds = (event as CustomEvent<{ kinds?: string[] }> | undefined)?.detail?.kinds ?? ["*"];
      if (event && !kinds.some(kind => kind === "*" || kind.startsWith("AssistantRoutine"))) return;
      void reload().catch(error => setFeedback(error instanceof Error ? error.message : "Could not refresh routines."));
    };
    refresh();
    window.addEventListener("karma:shared-state-invalidated", refresh);
    return () => window.removeEventListener("karma:shared-state-invalidated", refresh);
  }, [reload]);

  function chooseCapability(id: string) {
    setCapabilityId(id);
    const capability = capabilities.find(item => item.id === id);
    const defaults: Record<string, unknown> = {};
    for (const key of capability?.inputSchema.required ?? []) {
      const field = capability?.inputSchema.properties?.[key];
      defaults[key] = field?.enum?.[0] ?? (field?.type === "number" || field?.type === "integer" ? 7 : "");
    }
    if (id === "tasks.create") {
      defaults.type = "DAILY";
      defaults.tier = "B";
    }
    if (id === "focus.start") defaults.minutes = 25;
    setStepInput(defaults);
  }

  function resetBuilder() {
    setName(""); setSteps([]); setCapabilityId(""); setStepInput({}); setEditing(null); setPreviewOpen(false); setRunning(null);
  }

  function addStep() {
    if (!selectedCapability) return;
    const required = selectedCapability.inputSchema.required ?? [];
    if (required.some(key => stepInput[key] === "" || stepInput[key] == null)) {
      setFeedback("Fill in every required field for this step first."); return;
    }
    if (capabilityId === "tasks.create" && stepInput.type === "WEEKLY" && !stepInput.repeatDays) {
      setFeedback("For a weekly habit, include repeat days such as 1,3,5."); return;
    }
    setSteps(current => [...current, { capabilityId, input: { ...stepInput } }]);
    setCapabilityId(""); setStepInput({}); setFeedback(""); setPreviewOpen(false);
  }

  function editRoutine(routine: Routine) {
    setName(routine.name); setSteps(routine.steps.map(step => ({ capabilityId: step.capabilityId, input: { ...step.input } })));
    setEditing({ id: routine.id, version: routine.version }); setPreviewOpen(false); setRunning(null);
  }

  async function saveRoutine() {
    setBusy(true); setFeedback("");
    try {
      if (editing) await request("/api/assistant/routines", "PATCH", { id: editing.id, expectedVersion: editing.version, name, steps, confirmed: true });
      else await request("/api/assistant/routines", "POST", { name, steps, confirmed: true });
      resetBuilder(); await reload(); setFeedback("Routine saved.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not save this routine."); }
    finally { setBusy(false); }
  }

  async function toggleRoutine(routine: Routine) {
    setBusy(true);
    try { await request("/api/assistant/routines", "PATCH", { id: routine.id, expectedVersion: routine.version, enabled: !routine.enabled }); await reload(); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Could not update this routine."); }
    finally { setBusy(false); }
  }

  async function deleteRoutine(routine: Routine) {
    if (!window.confirm(`Delete “${routine.name}”? The saved run history will remain.`)) return;
    setBusy(true);
    try { await request("/api/assistant/routines", "DELETE", { id: routine.id, expectedVersion: routine.version, confirmed: true }); await reload(); setFeedback("Routine removed. Its run history is retained."); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Could not remove this routine."); }
    finally { setBusy(false); }
  }

  async function duplicateRoutine(routine: Routine) {
    const copyName = `${routine.name} copy`.slice(0, 50);
    setBusy(true);
    try { await request("/api/assistant/routines", "POST", { duplicateOfId: routine.id, name: copyName, confirmed: true }); await reload(); setFeedback("Routine duplicated. Edit the copy to change its steps."); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "Could not duplicate this routine."); }
    finally { setBusy(false); }
  }

  async function runRoutine(routine: Routine, resumeRun?: Routine["runs"][number]) {
    setBusy(true); setFeedback("");
    const requestId = resumeRun?.requestId ?? pendingRunIds.current.get(routine.id) ?? crypto.randomUUID();
    pendingRunIds.current.set(routine.id, requestId);
    try {
      const data = await runRoutineWithDeviceActions(userId, routine.id, {
        confirmed: true, expectedVersion: routine.version, requestId,
        ...(resumeRun && ["FAILED", "PARTIALLY_COMMITTED"].includes(resumeRun.status) ? { resumeRunId: resumeRun.id, resumeConfirmed: true } : {}),
      });
      setFeedback(data.status === "COMPLETED" ? `Routine completed (${data.results?.length ?? 0} verified step results).` :
        typeof data.error === "string" ? data.error : `Routine status: ${data.status}. Review the run history and action receipts.`);
      if (data.status === "COMPLETED") pendingRunIds.current.delete(routine.id);
      setRunning(null); await reload();
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not run this routine."); }
    finally { setBusy(false); }
  }

  return <section className="mt-4 border-t border-line pt-4 text-sm">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">Skar routines</h3>
      <button type="button" className="chip r-md min-h-9 px-3 text-xs" onClick={() => { resetBuilder(); setFeedback(""); }}>New</button>
    </div>
    <p className="my-2 text-xs text-ink2">Save a named sequence of safe Karma actions. Each run needs your confirmation. Interrupted or partially completed runs keep their original request identity; completed steps are skipped, safe failed steps can be resumed, and uncertain outcomes stay blocked for review.</p>

    {routines.length > 0 && <ul className="grid max-h-52 gap-2 overflow-y-auto">
      {routines.map(routine => <li key={routine.id} className="chip r-md grid gap-2 p-2 text-xs">
        <div className="flex items-start justify-between gap-2">
          <div><strong>{routine.name}</strong><span className="ml-2 text-ink2">v{routine.version} · {routine.enabled ? "enabled" : "disabled"}</span>
            <p className="mt-1 text-ink2">{routine.steps.length} steps{routine.runs[0] ? ` · last run ${routine.runs[0].status.toLowerCase()}` : " · never run"}</p></div>
          <button type="button" className="underline" disabled={busy || !routine.enabled} onClick={() => setRunning(running === routine.id ? null : routine.id)}>{running === routine.id ? "Close" : "Run"}</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="underline" disabled={busy} onClick={() => editRoutine(routine)}>Edit</button>
          <button type="button" className="underline" disabled={busy} onClick={() => void duplicateRoutine(routine)}>Duplicate</button>
          <button type="button" className="underline" disabled={busy} onClick={() => void toggleRoutine(routine)}>{routine.enabled ? "Disable" : "Enable"}</button>
          <button type="button" className="text-rosy underline" disabled={busy} onClick={() => void deleteRoutine(routine)}>Delete</button>
        </div>
        {running === routine.id && <div className="grid gap-2 rounded-lg border border-line p-2">
          <strong>Review before running</strong>
          {routine.preview.map(item => <p key={item.order}>{item.order}. {item.description}<br /><span className="text-ink2">{displayInput(item.input)} · {item.risk} · {item.policy}</span></p>)}
          <button type="button" className="chip r-md min-h-9 px-3 font-semibold" disabled={busy} onClick={() => void runRoutine(routine)}>Confirm and run</button>
        </div>}
        {routine.runs.length > 0 && <details><summary className="cursor-pointer text-ink2">Recent run history</summary><ul className="mt-1 grid gap-1">{routine.runs.map(run => <li key={run.id} className="flex flex-wrap items-center justify-between gap-2">{new Date(run.createdAt).toLocaleString()} · {run.status.toLowerCase()}
          {routine.enabled && run.routineVersion === routine.version && ["FAILED", "PARTIALLY_COMMITTED", "WAITING_DEVICE", "RUNNING"].includes(run.status) && <button type="button" className="underline" disabled={busy}
            onClick={() => void runRoutine(routine, run)}>{run.status === "WAITING_DEVICE" ? "Continue device action" : run.status === "RUNNING" ? "Check run status" : "Review and resume"}</button>}</li>)}</ul></details>}
        {routine.versions.length > 1 && <details><summary className="cursor-pointer text-ink2">Saved versions ({routine.versions.length})</summary><ul className="mt-1 grid gap-1">{routine.versions.map(version => <li key={version.version}>v{version.version} · {new Date(version.createdAt).toLocaleString()} · {Array.isArray(version.stepsJson) ? version.stepsJson.length : 0} steps</li>)}</ul></details>}
      </li>)}
    </ul>}

    <div className="mt-3 grid gap-2 rounded-xl border border-line p-3">
      <h4 className="font-medium">{editing ? `Edit ${name}` : "Build a routine"}</h4>
      <label className="grid gap-1 text-xs">Routine name
        <input className="chip r-md min-h-10 px-2 text-base" maxLength={50} value={name} onChange={event => setName(event.target.value)} placeholder="Study prep" />
      </label>
      {steps.map((step, index) => {
        const capability = capabilities.find(item => item.id === step.capabilityId);
        return <div key={`${step.capabilityId}-${index}`} className="chip r-md flex items-start justify-between gap-2 p-2 text-xs">
          <span>{index + 1}. {capability?.description ?? step.capabilityId}<small className="block text-ink2">{displayInput(step.input)}</small></span>
          <button type="button" className="text-rosy underline" onClick={() => { setSteps(current => current.filter((_, i) => i !== index)); setPreviewOpen(false); }}>Remove</button>
        </div>;
      })}
      <label className="grid gap-1 text-xs">Add a safe action
        <select className="chip r-md min-h-10 px-2" value={capabilityId} onChange={event => chooseCapability(event.target.value)}>
          <option value="">Choose an action</option>{capabilities.map(capability => <option key={capability.id} value={capability.id}>{capability.name}</option>)}
        </select>
      </label>
      {selectedCapability && Object.entries(selectedCapability.inputSchema.properties ?? {}).map(([key, schema]) => {
        const required = selectedCapability.inputSchema.required?.includes(key) ?? false;
        const label = key.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`);
        if (schema.enum) return <label key={key} className="grid gap-1 text-xs">{label}{required ? " *" : ""}
          <select className="chip r-md min-h-10 px-2" value={String(stepInput[key] ?? "")} onChange={event => setStepInput(current => ({ ...current, [key]: event.target.value }))}>
            {!required && <option value="">Default</option>}{schema.enum.map(value => <option key={value}>{value}</option>)}
          </select></label>;
        if (schema.type === "number" || schema.type === "integer") return <label key={key} className="grid gap-1 text-xs">{label}{required ? " *" : ""}
          <input className="chip r-md min-h-10 px-2" type="number" min={schema.minimum} max={schema.maximum} step={schema.type === "integer" ? 1 : "any"}
            value={String(stepInput[key] ?? "")} onChange={event => setStepInput(current => ({ ...current, [key]: event.target.value === "" ? "" : Number(event.target.value) }))} /></label>;
        return <label key={key} className="grid gap-1 text-xs">{label}{required ? " *" : ""}
          <input className="chip r-md min-h-10 px-2" value={String(stepInput[key] ?? "")} maxLength={250}
            onChange={event => setStepInput(current => ({ ...current, [key]: event.target.value }))} placeholder={schema.description ?? label} /></label>;
      })}
      {selectedCapability && <button type="button" className="chip r-md min-h-9 px-3 text-xs" onClick={addStep}>Add step</button>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="chip r-md min-h-9 px-3 text-xs" disabled={!name.trim() || !steps.length} onClick={() => { setPreviewOpen(true); setRunning(null); }}>Review</button>
        {editing && <button type="button" className="chip r-md min-h-9 px-3 text-xs" onClick={resetBuilder}>Cancel edit</button>}
      </div>
      {previewOpen && <div className="grid gap-2 rounded-lg border border-line p-2 text-xs">
        <strong>Confirm this routine definition</strong>
        {steps.map((step, index) => <p key={`${step.capabilityId}-preview-${index}`}>{index + 1}. {capabilities.find(item => item.id === step.capabilityId)?.description}<br /><span className="text-ink2">{displayInput(step.input)}</span></p>)}
        <button type="button" className="chip r-md min-h-9 px-3 font-semibold" disabled={busy} onClick={() => void saveRoutine()}>{editing ? "Save new version" : "Confirm and save routine"}</button>
      </div>}
    </div>
    {feedback && <p role="status" className="mt-2 text-xs text-ink2">{feedback}</p>}
  </section>;
}
