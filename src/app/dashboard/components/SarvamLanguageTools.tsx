"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { currentDeviceProof } from "@/lib/activeDeviceClient";

const languages = [["as-IN", "Assamese"], ["bn-IN", "Bengali"], ["brx-IN", "Bodo"], ["doi-IN", "Dogri"], ["en-IN", "English"], ["gu-IN", "Gujarati"], ["hi-IN", "Hindi"], ["kn-IN", "Kannada"], ["ks-IN", "Kashmiri"], ["kok-IN", "Konkani"], ["mai-IN", "Maithili"], ["ml-IN", "Malayalam"], ["mni-IN", "Manipuri"], ["mr-IN", "Marathi"], ["ne-IN", "Nepali"], ["od-IN", "Odia"], ["pa-IN", "Punjabi"], ["sa-IN", "Sanskrit"], ["sat-IN", "Santali"], ["sd-IN", "Sindhi"], ["ta-IN", "Tamil"], ["te-IN", "Telugu"], ["ur-IN", "Urdu"]] as const;
const mayuraCodes = new Set(["en-IN", "hi-IN", "bn-IN", "gu-IN", "kn-IN", "ml-IN", "mr-IN", "od-IN", "pa-IN", "ta-IN", "te-IN"]);
const labelFor = (code: string) => languages.find(([id]) => id === code)?.[1] ?? code;
type Turn = { controller: AbortController };
export default function SarvamLanguageTools({ userId, active, enabled, voiceIdle, draft, onDraft, cancelRef }: { userId: string; active: boolean; enabled: boolean; voiceIdle: boolean; draft: string; latestReply: string; onDraft: (value: string) => void; cancelRef: RefObject<(() => void) | null> }) {
  const running = useRef<Turn | null>(null);
  const [state, setState] = useState<"idle" | "working">("idle");
  const [lang, setLang] = useState<string>("en-IN");
  const [source, setSource] = useState<string>("auto");
  const [result, setResult] = useState("");
  const [notice, setNotice] = useState("");
  const current = useRef({ active, enabled, voiceIdle });
  useEffect(() => { current.current = { active, enabled, voiceIdle }; }, [active, enabled, voiceIdle]);
  const stop = () => { running.current?.controller.abort(); running.current = null; setState("idle"); };
  useEffect(() => {
    const cancel = () => stop();
    cancelRef.current = cancel;
    const hide = () => { if (document.hidden) cancel(); };
    window.addEventListener("pagehide", cancel); window.addEventListener("offline", cancel); document.addEventListener("visibilitychange", hide);
    return () => { cancel(); if (cancelRef.current === cancel) cancelRef.current = null; window.removeEventListener("pagehide", cancel); window.removeEventListener("offline", cancel); document.removeEventListener("visibilitychange", hide); };
  }, [userId, cancelRef]);
  useEffect(() => { if (!active || !enabled || !voiceIdle) { running.current?.controller.abort(); running.current = null; queueMicrotask(() => setState("idle")); } }, [active, enabled, voiceIdle]);
  const request = async (op: "translate" | "lid") => {
    if (!current.current.active || !current.current.enabled || !current.current.voiceIdle || !draft.trim() || draft.length > 1000 || running.current) return;
    if (op === "translate" && !mayuraCodes.has(lang) && source === "auto") {
      setNotice("Choose the source language for Sarvam Translate before translating this language."); return;
    }
    const turn = { controller: new AbortController() }; running.current = turn; setState("working"); setNotice(""); setResult("");
    try {
      const proof = currentDeviceProof();
      const response = await fetch("/api/assistant/sarvam-language", { method: "POST", cache: "no-store", signal: turn.controller.signal, headers: { "Content-Type": "application/json", "X-Karma-Account": userId, ...(proof?.userId === userId && { "X-Karma-Device-Key": proof.holderKey, "X-Karma-Lease": proof.leaseId }) }, body: JSON.stringify({ op, text: draft, target: lang, ...(source !== "auto" && { source }), consent: true }) });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Sarvam language tool failed.");
      if (running.current !== turn || turn.controller.signal.aborted) return;
      if (op === "translate" && typeof data.text === "string") setResult(data.text);
      else if (op === "lid" && typeof data.language === "string") setNotice(`Detected: ${labelFor(data.language)}${data.script ? ` (${data.script})` : ""}`);
    } catch (error) { if (!turn.controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Sarvam language tool failed."); }
    finally { if (running.current === turn) { running.current = null; setState("idle"); } }
  };
  if (!enabled || !active) return null;
  const idle = state === "idle" && voiceIdle;
  const textOk = idle && draft.trim().length > 0 && draft.length <= 1000;
  return <details className="px-3 py-1 text-xs" onToggle={event => { if (!event.currentTarget.open) stop(); }}>
    <summary className="cursor-pointer">Sarvam language tools</summary>
    <p className="py-1 text-ink2">Optional text utilities send only the selected draft to Sarvam. Review translations before using them.</p>
    <div className="flex flex-wrap items-center gap-2 py-1">
      <select aria-label="Sarvam language" className="mobile-control" value={lang} disabled={!idle} onChange={event => setLang(event.target.value)}>{languages.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      <select aria-label="Translation source language" className="mobile-control" value={source} disabled={!idle} onChange={event => setSource(event.target.value)}><option value="auto">Detect source (Mayura languages)</option>{languages.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      <button type="button" className="chip r-md px-2 py-1" disabled={!textOk} onClick={() => void request("lid")}>Detect draft language</button>
      <button type="button" className="chip r-md px-2 py-1" disabled={!textOk} onClick={() => void request("translate")}>Translate draft</button>
      {state !== "idle" && <button type="button" className="chip r-md px-2 py-1" onClick={stop}>Cancel</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {result && <div className="py-1"><p className="whitespace-pre-wrap break-words">{result}</p><button type="button" className="chip r-md px-2 py-1" disabled={!idle} onClick={() => { onDraft(result); setResult(""); }}>Use as draft (review before sending)</button></div>}
  </details>;
}
