"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { DEFAULT_OPENROUTER_MODEL, OPENROUTER_MODEL_MAX_LENGTH, isOpenRouterModel } from "@/lib/assistant/openRouterModels";
import type { MemoryMode } from "@/lib/assistant/automaticMemory";
import AssistantRoutineSettings from "./AssistantRoutineSettings";
import AssistantAvailabilitySettings from "./AssistantAvailabilitySettings";
import AssistantRuleSettings from "./AssistantRuleSettings";

type Status = { connected: boolean; model: string | null; enabled: boolean; sharedSarvamModel?: string };
type ProviderPreferences = { aiChatProvider: "openrouter" | "sarvam"; voiceInputProvider: "native" | "saaras"; voiceOutputProvider: "native" | "bulbul"; autoPlayAssistantReplies: boolean };
const DEFAULT_PROVIDER_PREFERENCES: ProviderPreferences = { aiChatProvider: "openrouter", voiceInputProvider: "native", voiceOutputProvider: "native", autoPlayAssistantReplies: false };
type Memory = { id: string; content: string; scope: string; sourceType?: string };
type ProbeCheck = { supported: boolean | null; code?: string };
type ProbeResult = { model: string; checks: { plainChat: ProbeCheck; strictToolCall: ProbeCheck; toolResultRoundTrip: ProbeCheck; streaming: ProbeCheck } };

export default function OpenRouterSettings({ userId, onChange, active = true }: { userId: string; onChange: (connected: boolean) => void; active?: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [providers, setProviders] = useState<ProviderPreferences>(DEFAULT_PROVIDER_PREFERENCES);
  const [providerFeedback, setProviderFeedback] = useState("");
  const [model, setModel] = useState(DEFAULT_OPENROUTER_MODEL);
  const [busy, setBusy] = useState(false);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [probeFeedback, setProbeFeedback] = useState("");
  const [feedback, setFeedback] = useState("");
  const [memories, setMemories] = useState<Memory[]>([]);
  const [memoryMode, setMemoryMode] = useState<MemoryMode>("off");
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [memoryScope, setMemoryScope] = useState("general");
  const [editingMemory, setEditingMemory] = useState<string | null>(null);
  const [memoryFeedback, setMemoryFeedback] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const connectionRead = useRef<Promise<void> | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const modelHelp = useId();

  const loadMemories = useCallback(async () => {
    try {
      const response = await fetch("/api/assistant/memory", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not load saved preferences.");
      setMemoryMode(data.mode === "automatic" ? "automatic" : data.enabled === true ? "manual" : "off");
      setMemories(Array.isArray(data.memories) ? data.memories : []);
      setMemoryFeedback("");
    } catch (error) {
      setMemoryFeedback(error instanceof Error ? error.message : "Could not load saved preferences.");
    }
  }, [userId]);

  const loadConnection = useCallback(() => {
    if (connectionRead.current) return connectionRead.current;
    const pending = (async () => {
      const response = await fetch("/api/assistant/connection", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
      const data = await response.json();
      if (!response.ok || typeof data?.enabled !== "boolean" || typeof data?.connected !== "boolean") throw new Error("Could not load assistant settings.");
      const selected = isOpenRouterModel(data.model) ? data.model : null;
      const enabled = data.enabled === true;
      setModel(selected ?? DEFAULT_OPENROUTER_MODEL);
      setStatus({ connected: data.connected === true, model: selected, enabled, sharedSarvamModel: typeof data.sharedSarvamModel === "string" ? data.sharedSarvamModel : undefined });
      onChange(enabled);
      setFeedback("");
    })().finally(() => { if (connectionRead.current === pending) connectionRead.current = null; });
    connectionRead.current = pending;
    return pending;
  }, [onChange, userId]);

  const loadProviders = useCallback(async () => {
    const response = await fetch("/api/assistant/providers", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Could not load provider preferences.");
    const saved: ProviderPreferences = {
      aiChatProvider: data.aiChatProvider === "sarvam" ? "sarvam" : "openrouter",
      voiceInputProvider: data.voiceInputProvider === "saaras" ? "saaras" : "native",
      voiceOutputProvider: data.voiceOutputProvider === "bulbul" ? "bulbul" : "native",
      autoPlayAssistantReplies: data.autoPlayAssistantReplies === true,
    };
    setProviders(saved);
    setProviderFeedback("");
  }, [userId]);

  async function updateProviderPreference(patch: Partial<ProviderPreferences>) {
    const previous = providers;
    const next = { ...previous, ...patch };
    setProviders(next);
    setProviderFeedback("");
    try {
      const response = await fetch("/api/assistant/providers", { method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify(patch) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not save provider preference.");
      const saved: ProviderPreferences = {
        aiChatProvider: data.aiChatProvider === "sarvam" ? "sarvam" : "openrouter",
        voiceInputProvider: data.voiceInputProvider === "saaras" ? "saaras" : "native",
        voiceOutputProvider: data.voiceOutputProvider === "bulbul" ? "bulbul" : "native",
        autoPlayAssistantReplies: data.autoPlayAssistantReplies === true,
      };
      setProviders(saved);
      window.dispatchEvent(new CustomEvent("karma:assistant-providers", { detail: saved }));
    } catch (error) {
      setProviders(previous);
      setProviderFeedback(error instanceof Error ? error.message : "Could not save provider preference.");
    }
  }

  async function updateMemorySetting(mode: MemoryMode) {
    if (memoryBusy) return;
    setMemoryBusy(true);
    setMemoryFeedback("");
    try {
      const response = await fetch("/api/assistant/memory", { method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ mode }) });
      const data = await response.json();
      if (!response.ok || data.mode !== mode) throw new Error(data.error ?? "Could not update memory setting.");
      setMemoryMode(mode);
      await loadMemories();
    } catch (error) {
      setMemoryFeedback(error instanceof Error ? error.message : "Could not update memory setting.");
    } finally { setMemoryBusy(false); }
  }

  async function saveMemory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const editing = editingMemory;
    const response = await fetch("/api/assistant/memory", { method: editing ? "PUT" : "POST",
      headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
      body: JSON.stringify({ ...(editing && { id: editing }), content: memoryDraft, scope: memoryScope }) });
    const data = await response.json().catch(() => null);
    if (!response.ok) { setMemoryFeedback(data?.error ?? "Could not save this preference."); return; }
    setMemoryDraft(""); setMemoryScope("general"); setEditingMemory(null);
    await loadMemories();
  }

  async function deleteMemory(id: string) {
    const response = await fetch("/api/assistant/memory", { method: "DELETE",
      headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ id }) });
    const data = await response.json().catch(() => null);
    if (!response.ok) { setMemoryFeedback(data?.error ?? "Could not delete this preference."); return; }
    setMemories(previous => previous.filter(memory => memory.id !== id));
    if (editingMemory === id) { setEditingMemory(null); setMemoryDraft(""); }
  }

  async function request(method: "GET" | "PUT" | "DELETE", apiKey?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback("");
    try {
      if (method === "GET") { await loadConnection(); return; }
      if (connectionRead.current) await connectionRead.current.catch(() => {});
      const response = await fetch("/api/assistant/connection", {
        method,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(method === "PUT" && { body: JSON.stringify({ model: model.trim(), ...(apiKey && { apiKey }) }) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not update the OpenRouter connection.");
      const selected = isOpenRouterModel(data.model) ? data.model : null;
      setModel(selected ?? DEFAULT_OPENROUTER_MODEL);
      const enabled = data.enabled === true;
      setStatus({ connected: data.connected === true, model: selected, enabled, sharedSarvamModel: typeof data.sharedSarvamModel === "string" ? data.sharedSarvamModel : undefined });
      onChange(enabled);
      setFeedback(method === "PUT" ? "OpenRouter settings saved." : "OpenRouter key removed.");
    } catch (error) {
      setFeedback(!navigator.onLine ? "Connect to the internet to manage your OpenRouter key." :
        error instanceof Error && !(error instanceof SyntaxError) ? error.message : "Could not reach Karma’s OpenRouter settings.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function testModel() {
    if (probeBusy) return;
    setProbeBusy(true); setProbeResult(null); setProbeFeedback("");
    try {
      const response = await fetch("/api/assistant/connection/probe", { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ model: model.trim() }) });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error ?? "Could not test this model.");
      setProbeResult(data.result as ProbeResult);
    } catch (error) {
      setProbeFeedback(error instanceof Error ? error.message : "Could not test this model.");
    } finally { setProbeBusy(false); }
  }

  useEffect(() => {
    let active = true;
    const refresh = (event?: Event) => {
      const kinds = (event as CustomEvent<{ kinds?: string[] }> | undefined)?.detail?.kinds ?? ["*"];
      const assistantKinds = kinds.filter(kind => kind === "*" || ["AssistantConnection", "AssistantSettings", "AssistantMemory"].includes(kind));
      if (event && assistantKinds.length === 0) return;
      const refreshes: Promise<void>[] = [];
      if (assistantKinds.some(kind => kind === "*" || kind === "AssistantConnection" || kind === "AssistantSettings")) refreshes.push(loadConnection());
      if (assistantKinds.some(kind => kind === "*" || kind === "AssistantSettings")) refreshes.push(loadProviders());
      if (dialog.current?.open && assistantKinds.some(kind => kind === "*" || kind === "AssistantMemory" || kind === "AssistantSettings")) refreshes.push(loadMemories());
      void Promise.all(refreshes).catch(() => {
        if (active) { setStatus(null); onChange(false); setFeedback("Could not refresh saved assistant settings. Online AI stays off until they can be checked."); }
      });
    };
    refresh();
    window.addEventListener("karma:shared-state-invalidated", refresh);
    return () => { active = false; window.removeEventListener("karma:shared-state-invalidated", refresh); };
  }, [loadConnection, loadMemories, loadProviders, onChange]);

  useEffect(() => {
    if (active && !status && navigator.onLine) void loadConnection().catch(() => {});
  }, [active, status, loadConnection]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = keyInput.current;
    const apiKey = input?.value.trim();
    if (input) input.value = "";
    void request("PUT", apiKey);
  }

  return <>
    <button type="button" className="px-3 py-2 text-left text-xs" onClick={() => {
      dialog.current?.showModal();
      setDialogOpen(true);
      void request("GET");
      void loadProviders();
      void loadMemories();
    }}>AI provider settings · {providers.aiChatProvider === "sarvam" ? "Sarvam" : "OpenRouter"}</button>
    <dialog ref={dialog} aria-label="AI provider settings"
      className="m-auto max-h-[90dvh] w-[min(26rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-line bg-[var(--base)] p-4 text-ink backdrop:bg-black/60"
      onClose={() => { setDialogOpen(false); if (keyInput.current) keyInput.current.value = ""; }}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">AI provider settings</h2>
      <button type="button" className="chip r-md min-h-10 px-3" onClick={() => dialog.current?.close()}>Done</button>
    </div>
    {status?.sharedSarvamModel && <section className="chip r-md my-2 p-3 text-xs">
      <strong>Sarvam AI · {status.sharedSarvamModel}</strong>
      <p>Select Sarvam above to send chat requests to the server’s Sarvam model. Your OpenRouter key remains saved for when you select OpenRouter.</p>
    </section>}
    <section className="grid gap-2 border-y border-line py-3 text-sm">
      <h3 className="font-semibold">Provider selection</h3>
      <label className="flex items-center justify-between gap-3 text-xs">AI chat provider
        <select className="chip r-md min-h-10 px-2" aria-label="AI chat provider" value={providers.aiChatProvider} onChange={event => void updateProviderPreference({ aiChatProvider: event.target.value as ProviderPreferences["aiChatProvider"] })}>
          <option value="openrouter">OpenRouter</option><option value="sarvam">Sarvam</option>
        </select>
      </label>
      <label className="flex items-center justify-between gap-3 text-xs">Voice input provider
        <select className="chip r-md min-h-10 px-2" aria-label="Voice input provider" value={providers.voiceInputProvider} onChange={event => void updateProviderPreference({ voiceInputProvider: event.target.value as ProviderPreferences["voiceInputProvider"] })}>
          <option value="native">Native</option><option value="saaras">Saaras</option>
        </select>
      </label>
      <label className="flex items-center justify-between gap-3 text-xs">Voice output provider
        <select className="chip r-md min-h-10 px-2" aria-label="Voice output provider" value={providers.voiceOutputProvider} onChange={event => void updateProviderPreference({ voiceOutputProvider: event.target.value as ProviderPreferences["voiceOutputProvider"] })}>
          <option value="native">Native</option><option value="bulbul">Bulbul</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={providers.autoPlayAssistantReplies} onChange={event => void updateProviderPreference({ autoPlayAssistantReplies: event.target.checked })} /> Play assistant replies automatically</label>
      <p className="text-[11px] text-ink2">Saaras transcribes microphone clips; the transcript goes to the selected AI chat provider. Bulbul speaks assistant replies when selected. Cloud voice needs Online AI and a server Sarvam key.</p>
      {providers.aiChatProvider === "sarvam" && status && !status.sharedSarvamModel && <p role="status" className="text-xs text-rosy">Sarvam chat is selected, but the server has no Sarvam key configured yet.</p>}
      {providerFeedback && <p role="status" className="text-xs text-rosy">{providerFeedback}</p>}
    </section>
    <form onSubmit={save} className="grid gap-3 py-2 text-sm">
      <label className="grid gap-1">OpenRouter model ID
        <input className="chip r-md min-h-10 px-2 text-base w-full" value={model}
          onChange={event => setModel(event.target.value)} required disabled={busy}
          autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={OPENROUTER_MODEL_MAX_LENGTH}
          aria-describedby={modelHelp} placeholder="openrouter/free" />
      </label>
      <p id={modelHelp} className="text-xs text-ink2">Use <code>openrouter/free</code> or a model with a <code>:free</code> suffix for free inference; availability and limits vary. Paid models can use your OpenRouter credits. When online AI is enabled, your prompt and relevant task, schedule, progress or Fam context may be sent to the selected provider. Your API key is stored encrypted on Karma’s server.</p>
      <label className="grid gap-1">{status?.connected ? "Replacement API key (optional)" : "OpenRouter API key"}
        <input ref={keyInput} className="chip r-md min-h-10 px-2 text-base" type="password"
          autoComplete="off" spellCheck={false} autoCapitalize="none" required={status?.connected === false}
          maxLength={206} disabled={busy} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="chip r-md min-h-10 px-3 font-semibold" disabled={busy || probeBusy || status === null}>Save OpenRouter settings</button>
        {status?.connected && <button type="button" className="chip r-md min-h-10 px-3" disabled={busy || probeBusy || !isOpenRouterModel(model.trim())}
          onClick={() => void testModel()}>{probeBusy ? "Testing model…" : "Test model capabilities"}</button>}
        {status?.connected && <button type="button" disabled={busy} className="chip r-md min-h-10 px-3 text-rosy"
          onClick={() => void request("DELETE")}>Remove key</button>}
        {!status && !busy && feedback && <button type="button" className="chip r-md min-h-10 px-3"
          onClick={() => void request("GET")}>Retry</button>}
      </div>
      {feedback && <p role="status" className="text-ink2">{feedback}</p>}
    </form>
    {status?.connected && <section className="grid gap-2 border-b border-line pb-4 text-xs">
      <p className="text-ink2">The capability test uses your currently saved key and sends up to four small synthetic requests to the selected provider. It sends no Karma tasks, chat history, preferences, or account context. Your provider may charge for these requests; free-model quotas can also be used.</p>
      {probeFeedback && <p role="status" className="text-rosy">{probeFeedback}</p>}
      {probeResult && <div className="chip r-md grid gap-1 p-3" aria-live="polite">
        <strong>Model test · {probeResult.model}</strong>
        {([...["plainChat", "strictToolCall", "toolResultRoundTrip", "streaming"]] as Array<keyof ProbeResult["checks"]>).map(key => {
          const check = probeResult.checks[key];
          const label = key === "plainChat" ? "Plain chat" : key === "strictToolCall" ? "Strict tool call" :
            key === "toolResultRoundTrip" ? "Tool result follow-up" : "Streaming text";
          const value = check.supported === null ? "Not run" : check.supported ? "Supported" : `Not confirmed${check.code ? ` · ${check.code.replaceAll("_", " ")}` : ""}`;
          return <p key={key} className="flex justify-between gap-2"><span>{label}</span><span>{value}</span></p>;
        })}
      </div>}
    </section>}
    <section className="mt-4 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">Assistant memory</h3>
      <p className="my-2 text-xs text-ink2">Choose Off, Manual, or Automatic. Automatic checks submitted messages for supported focus, study-time, communication and planning preferences, without sending raw chat text to the memory endpoint or using another AI request. Saved preferences may be sent to your selected AI provider for relevant replies. Off stops learning and use but retains saved preferences.</p>
      <label className="flex min-h-10 items-center gap-2 text-xs">
        Memory mode
        <select className="chip r-md min-h-10 px-2" value={memoryMode} disabled={memoryBusy} onChange={event => void updateMemorySetting(event.target.value as MemoryMode)}>
          <option value="off">Off</option><option value="manual">Manual</option><option value="automatic">Automatic</option>
        </select>
      </label>
      <p className="my-1 text-xs text-ink2">{memoryMode === "automatic" ? "No entry required. Try saying ‘I work best with 25-minute focus sessions. I prefer concise answers.’ Automatic also recognizes supported language, answer format, focus environment and planning preferences. You can add other preferences yourself." : memoryMode === "manual" ? "Add preferences here or explicitly ask the assistant to remember one." : "Memory is off."}</p>
      {memoryMode !== "off" && <form onSubmit={event => void saveMemory(event)} className="mt-2 grid gap-2">
        <textarea className="chip r-md min-h-20 p-2 text-sm" maxLength={500} value={memoryDraft}
          onChange={event => setMemoryDraft(event.target.value)} placeholder="e.g. I prefer study sessions after 10 AM" required />
        <div className="flex flex-wrap gap-2">
          <select className="chip r-md min-h-10 px-2 text-xs" value={memoryScope} onChange={event => setMemoryScope(event.target.value)}>
            <option value="general">General</option><option value="schedule">Schedule</option>
            <option value="focus">Focus and tasks</option><option value="communication">Communication</option>
          </select>
          <button className="chip r-md min-h-10 px-3 text-xs font-semibold" type="submit">{editingMemory ? "Update preference" : "Save preference"}</button>
          {editingMemory && <button className="chip r-md min-h-10 px-3 text-xs" type="button" onClick={() => { setEditingMemory(null); setMemoryDraft(""); }}>Cancel</button>}
        </div>
      </form>}
      <ul className="mt-3 grid max-h-40 gap-2 overflow-y-auto">
        {memories.map(memory => <li key={memory.id} className="chip r-md flex items-start justify-between gap-2 p-2 text-xs">
          <span>{memory.content}<small className="ml-2 text-ink2">{memory.scope} · {memory.sourceType === "automatic" ? "Learned automatically" : "Manual"}</small></span>
          <span className="flex shrink-0 gap-2"><button type="button" className="underline" onClick={() => {
            setEditingMemory(memory.id); setMemoryDraft(memory.content); setMemoryScope(memory.scope);
          }}>Edit</button><button type="button" className="text-rosy underline" onClick={() => void deleteMemory(memory.id)}>Delete</button></span>
        </li>)}
      </ul>
      {memoryFeedback && <p role="status" className="mt-2 text-xs text-rosy">{memoryFeedback}</p>}
    </section>
    {dialogOpen && <>
      <AssistantAvailabilitySettings userId={userId} />
      <AssistantRuleSettings userId={userId} />
      <AssistantRoutineSettings userId={userId} />
    </>}
    </dialog>
  </>;
}
