"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";

interface NativeCloudVoice {
  cloudStart(options: { id: string }): Promise<void>;
  cloudFinish(options: { id: string }): Promise<{ audio: string }>;
  cloudPlay(options: { id: string; audio: string }): Promise<void>;
  cloudStop(options: { id: string }): Promise<void>;
}
const cloudVoice = registerPlugin<NativeCloudVoice>("KarmaSpeech");
import { currentDeviceProof } from "@/lib/activeDeviceClient";

const languages = [["en-IN", "English"], ["hi-IN", "Hindi"], ["bn-IN", "Bengali"], ["gu-IN", "Gujarati"], ["kn-IN", "Kannada"], ["ml-IN", "Malayalam"], ["mr-IN", "Marathi"], ["od-IN", "Odia"], ["pa-IN", "Punjabi"], ["ta-IN", "Tamil"], ["te-IN", "Telugu"]] as const;
const MAX_AUDIO = 192_000;
const labelFor = (code: string) => languages.find(([id]) => id === code)?.[1] ?? code;
type Turn = { nativeId?: string; nativeFinishing?: boolean; controller: AbortController; stream?: MediaStream; recorder?: MediaRecorder; timer?: ReturnType<typeof setTimeout>; player?: HTMLAudioElement; url?: string; playbackDone?: () => void };
function release(turn: Turn) {
  turn.controller.abort();
  clearTimeout(turn.timer);
  if (turn.nativeId) void cloudVoice.cloudStop({ id: turn.nativeId }).catch(() => {});
  try { if (turn.recorder?.state === "recording") turn.recorder.stop(); } catch { /* Already closed. */ }
  turn.stream?.getTracks().forEach(track => track.stop());
  turn.player?.pause();
  if (turn.player) { turn.player.removeAttribute("src"); turn.player.load(); }
  if (turn.url) URL.revokeObjectURL(turn.url);
  turn.playbackDone?.();
}
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result.split(",", 2)[1]) : reject(new Error("audio"));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
export default function SarvamLanguageTools({ userId, active, enabled, voiceIdle, draft, latestReply, onDraft, cancelRef }: { userId: string; active: boolean; enabled: boolean; voiceIdle: boolean; draft: string; latestReply: string; onDraft: (value: string) => void; cancelRef: RefObject<(() => void) | null> }) {
  const native = Capacitor.isNativePlatform();
  const running = useRef<Turn | null>(null);
  const [state, setState] = useState<"idle" | "recording" | "working" | "playing">("idle");
  const [lang, setLang] = useState<string>("en-IN");
  const [english, setEnglish] = useState(false);
  const [result, setResult] = useState("");
  const [notice, setNotice] = useState("");
  const current = useRef({ active, enabled, voiceIdle, userId });
  useEffect(() => { current.current = { active, enabled, voiceIdle, userId }; }, [active, enabled, voiceIdle, userId]);
  const stop = () => {
    const old = running.current;
    running.current = null;
    if (old) release(old);
    setState("idle");
  };
  useEffect(() => {
    const abort = () => {
      const old = running.current;
      running.current = null;
      if (old) release(old);
    };
    const cancel = () => { abort(); setState("idle"); };
    cancelRef.current = cancel;
    const hide = () => { if (document.hidden) cancel(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", abort);
    window.addEventListener("offline", cancel);
    return () => { abort(); if (cancelRef.current === cancel) cancelRef.current = null; document.removeEventListener("visibilitychange", hide); window.removeEventListener("pagehide", abort); window.removeEventListener("offline", cancel); };
  }, [userId, cancelRef]);
  useEffect(() => {
    if (!active || !enabled || !voiceIdle) {
      const old = running.current;
      running.current = null;
      if (old) {
        release(old);
        setState("idle");
      }
    }
  }, [active, enabled, voiceIdle]);
  const allowed = () => current.current.active && current.current.enabled && current.current.voiceIdle && current.current.userId === userId && !document.hidden && navigator.onLine && (!native || localStorage.getItem("karma.mobile.account") === userId);
  const live = (turn: Turn) => running.current === turn && !turn.controller.signal.aborted && allowed();
  const begin = () => {
    if (running.current || !allowed()) return null;
    const turn: Turn = { controller: new AbortController() };
    running.current = turn;
    setNotice(""); setResult(""); setState("working");
    return turn;
  };
  const end = (turn: Turn) => { if (running.current === turn) { running.current = null; release(turn); setState("idle"); } };
  const request = async (turn: Turn, payload: object) => {
    if (!live(turn)) throw new Error("cancelled");
    const proof = currentDeviceProof();
    const response = await fetch("/api/assistant/sarvam-language", { method: "POST", cache: "no-store", signal: turn.controller.signal, headers: { "Content-Type": "application/json", "X-Karma-Account": userId, ...(proof?.userId === userId && { "X-Karma-Device-Key": proof.holderKey, "X-Karma-Lease": proof.leaseId }) }, body: JSON.stringify({ ...payload, consent: true }) });
    if (!live(turn)) throw new Error("cancelled");
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Sarvam unavailable");
    return data;
  };
  const failed = (turn: Turn, error: unknown) => { if (live(turn)) setNotice(error instanceof Error ? error.message : "Sarvam unavailable. Use local controls."); };
  const textTool = async (op: "translate" | "lid") => {
    if (!draft.trim() || draft.length > 1000) return;
    const turn = begin(); if (!turn) return;
    try {
      const data = await request(turn, { op, text: draft, target: lang });
      if (!live(turn)) return;
      if (op === "translate" && typeof data.text === "string") setResult(data.text);
      else if (op === "lid" && typeof data.language === "string") setNotice(`Detected: ${labelFor(data.language)}${data.script ? ` (${data.script})` : ""}`);
    } catch (error) { failed(turn, error); } finally { end(turn); }
  };
  const finishNativeRecording = async (turn: Turn) => {
    if (!live(turn)) { end(turn); return; }
    if (!turn.nativeId || turn.nativeFinishing) return;
    turn.nativeFinishing = true;
    clearTimeout(turn.timer);
    setState("working");
    try {
      const recording = await cloudVoice.cloudFinish({ id: turn.nativeId });
      if (!live(turn)) return;
      if (typeof recording.audio !== "string" || !recording.audio.length || recording.audio.length > Math.ceil(MAX_AUDIO / 3) * 4) throw new Error("Invalid recording.");
      const data = await request(turn, { op: "stt", audio: recording.audio, mime: "audio/ogg", english });
      if (live(turn) && typeof data.text === "string") { setResult(data.text); setNotice("Review the transcript before using it as a command."); }
    } catch (error) { failed(turn, error); } finally { end(turn); }
  };
  const record = async () => {
    const turn = begin(); if (!turn) return;
    try {
      if (native) {
        turn.nativeId = crypto.randomUUID();
        await cloudVoice.cloudStart({ id: turn.nativeId });
        if (!live(turn)) { release(turn); return; }
        setState("recording");
        turn.timer = setTimeout(() => void finishNativeRecording(turn), 12_000);
        return;
      }
      const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"].find(value => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(value));
      if (!mime || !navigator.mediaDevices?.getUserMedia) throw new Error("Cloud recording is unavailable in this browser. Use the existing mic.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      turn.stream = stream;
      if (!live(turn)) { release(turn); return; }
      const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24000 });
      turn.recorder = recorder;
      const chunks: Blob[] = []; let bytes = 0;
      recorder.ondataavailable = event => {
        if (!live(turn)) return;
        bytes += event.data.size;
        if (bytes > MAX_AUDIO) { setNotice("Audio limit reached. Try a shorter recording."); end(turn); return; }
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => { if (live(turn)) setNotice("Recording failed. Use the existing mic."); end(turn); };
      recorder.onstop = () => {
        clearTimeout(turn.timer);
        stream.getTracks().forEach(track => track.stop());
        if (!live(turn)) return;
        setState("working");
        void (async () => {
          try {
            const type = mime.split(";", 1)[0];
            const blob = new Blob(chunks, { type });
            if (!blob.size || blob.size > MAX_AUDIO) throw new Error("No usable recording.");
            const data = await request(turn, { op: "stt", audio: await base64(blob), mime: type, english });
            if (live(turn) && typeof data.text === "string") { setResult(data.text); setNotice("Review the transcript before using it as a command."); }
          } catch (error) { failed(turn, error); } finally { end(turn); }
        })();
      };
      recorder.start(250); setState("recording");
      turn.timer = setTimeout(() => { if (live(turn) && recorder.state === "recording") recorder.stop(); }, 12_000);
    } catch (error) { failed(turn, error); end(turn); }
  };
  const speak = async () => {
    if (!latestReply.trim() || latestReply.length > 600) return;
    const turn = begin(); if (!turn) return;
    try {
      const data = await request(turn, { op: "tts", text: latestReply, language: lang });
      if (!live(turn) || typeof data.audio !== "string" || data.audio.length > 500_000) return;
      if (native) {
        turn.nativeId = crypto.randomUUID();
        setState("playing");
        await cloudVoice.cloudPlay({ id: turn.nativeId, audio: data.audio });
        return;
      }
      const binary = atob(data.audio); const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      turn.url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
      const player = new Audio(turn.url); turn.player = player;
      setState("playing");
      await new Promise<void>((resolve, reject) => {
        turn.playbackDone = resolve;
        player.onended = () => resolve(); player.onerror = () => reject(new Error("Audio playback failed."));
        void player.play().catch(() => reject(new Error("Playback blocked. Use the existing local speech control.")));
      });
    } catch (error) { failed(turn, error); } finally { end(turn); }
  };
  if (!enabled || !active) return null;
  const idle = state === "idle" && voiceIdle;
  const textOk = idle && draft.trim().length > 0 && draft.length <= 1000;
  return <details className="px-3 py-1 text-xs" onToggle={event => { if (!event.currentTarget.open) stop(); }}>
    <summary className="cursor-pointer">Sarvam language tools</summary>
    <p className="py-1 text-ink2">These optional actions send the selected draft, reply or recording to Sarvam. Nothing is sent automatically. Review translations and transcripts before using them. Existing local voice controls still work.</p>
    <div className="flex flex-wrap items-center gap-2 py-1">
      <select aria-label="Sarvam language" className="mobile-control" value={lang} disabled={!idle} onChange={event => setLang(event.target.value)}>{languages.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      <button type="button" className="chip r-md px-2 py-1" disabled={!textOk} onClick={() => void textTool("lid")}>Detect draft language</button>
      <button type="button" className="chip r-md px-2 py-1" disabled={!textOk} onClick={() => void textTool("translate")}>Translate draft</button>
      <label><input type="checkbox" checked={english} disabled={!idle} onChange={event => setEnglish(event.target.checked)} /> English transcript</label>
      <button type="button" className="chip r-md px-2 py-1" disabled={!idle && state !== "recording"} onClick={() => {
        const turn = running.current;
        if (state !== "recording") { void record(); return; }
        if (turn?.nativeId) void finishNativeRecording(turn);
        else if (turn?.recorder?.state === "recording") turn.recorder.stop();
      }}>{state === "recording" ? "Finish recording" : "Sarvam mic (12s)"}</button>
      <button type="button" className="chip r-md px-2 py-1" disabled={!idle || !latestReply.trim() || latestReply.length > 600} onClick={() => void speak()}>Speak latest reply</button>
      {state !== "idle" && <button type="button" className="chip r-md px-2 py-1" onClick={stop}>Cancel / stop</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {result && <div className="py-1"><p className="whitespace-pre-wrap break-words">{result}</p><button type="button" className="chip r-md px-2 py-1" disabled={!idle} onClick={() => { if (allowed()) { onDraft(result); setResult(""); } }}>Use as draft (review before sending)</button></div>}
  </details>;
}
