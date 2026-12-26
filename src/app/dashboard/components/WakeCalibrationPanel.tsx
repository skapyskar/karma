"use client";
import { useEffect, useRef, useState } from "react";
import { androidWake, type WakePhrase, type WakeSensitivity, type CalibrationAudio, type CalibrationReply } from "@/lib/voice/speech";
import { CALIBRATION_SENSITIVITIES, calibrationSummary, recommendSensitivity, trialsForPhrase, medianDetectionMs, captureHint, type NamedCalibrationTrial } from "@/lib/voice/wakeCalibration";

const NAMES: WakePhrase[] = ["kivo", "zuno", "nova", "taviko", "mavelo", "taviro", "paviko", "zavelo", "kavuno", "raviko", "temaro", "naviko", "maviko", "tavuno", "kevano"];
const MAX_TRIALS = 1500;
const nameLabel = (name: string) => `Hey ${name[0].toUpperCase()}${name.slice(1)}`;
export default function WakeCalibrationPanel({ phrase, status, disabled, onApply }: {
  phrase: WakePhrase; status: string; disabled: boolean; onApply: (phrase: WakePhrase, sensitivity: WakeSensitivity) => Promise<void>;
}) {
  const [trials, setTrials] = useState<NamedCalibrationTrial[]>([]);
  const [trialPhrase, setTrialPhrase] = useState(phrase);
  const [sensitivity, setSensitivity] = useState<WakeSensitivity>("balanced");
  const [target, setTarget] = useState(5);
  const [active, setActive] = useState<NamedCalibrationTrial["kind"] | null>(null);
  const [audio, setAudio] = useState<CalibrationAudio | null>(null);
  const [last, setLast] = useState<CalibrationReply | null>(null);
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const cancelled = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (running.current) void androidWake.cancelCalibration().catch(() => {}); };
  }, []);
  async function run(kind: NamedCalibrationTrial["kind"]) {
    if (disabled || running.current || trials.length >= MAX_TRIALS) return;
    running.current = true;
    cancelled.current = false;
    setActive(kind); setNotice(""); setAudio(null); setLast(null);
    try {
      const permissions = await androidWake.requestPermission("mic");
      if (!alive.current || cancelled.current) return;
      if (!permissions.mic) throw new Error("Microphone access is required for calibration. Hands-free mode can stay off.");
      const trialId = crypto.randomUUID();
      const listener = await androidWake.observeCalibration(event => {
        if (alive.current && !cancelled.current && event.trialId === trialId) setAudio(event);
      });
      try {
        if (!alive.current || cancelled.current) return;
        const reply = await androidWake.calibrate(trialPhrase, sensitivity, trialId);
        if (!alive.current || cancelled.current) return;
        if (typeof reply.detected !== "boolean" || !reply.audio) throw new Error("Calibration measurements unavailable. Update the Android build.");
        setTrials(previous => [...previous, { phrase: trialPhrase, sensitivity, kind, detected: reply.detected, detectionMs: reply.detectionMs }]);
        setAudio(reply.audio); setLast(reply);
        setNotice(reply.detected ? (kind === "spoken" ? "Keyword detected." : "False wake detected.") : "No keyword detected.");
      } finally { await listener.remove().catch(() => {}); }
    } catch (error) {
      if (alive.current && !cancelled.current) setNotice(error instanceof Error ? error.message : String((error as { message?: string })?.message ?? "Trial failed; not counted."));
    } finally {
      running.current = false;
      if (alive.current) { setActive(null); if (cancelled.current) { setNotice("Trial cancelled; not counted."); setAudio(null); } }
    }
  }
  const selected = trialsForPhrase(trials, trialPhrase);
  const recommendation = recommendSensitivity(selected, target);
  const compared = NAMES.filter(name => name === trialPhrase || trials.some(t => t.phrase === name));
  return <details className="grid gap-2 border border-line r-md p-2 my-2">
    <summary>Calibrate and compare wake names</summary>
    <p className="text-ink2 my-2">Turn off hands-free listening and keep this screen open. Each offline trial listens for up to eight seconds after audio capture is ready. Wait for the instruction to speak. Only audio level and timing numbers are measured; no recording or voiceprint is saved, and no command is executed. Results stay on this screen until it closes.</p>
    <label className="flex flex-wrap items-center justify-between gap-2">Trial wake name
      <select className="chip r-md min-h-9 px-2" value={trialPhrase} disabled={!!active || disabled} onChange={event => setTrialPhrase(event.target.value as WakePhrase)}>{NAMES.map(name => <option key={name} value={name}>{nameLabel(name)}</option>)}</select>
    </label>
    <label className="flex flex-wrap items-center justify-between gap-2">Trial sensitivity
      <select className="chip r-md min-h-9 px-2" value={sensitivity} disabled={!!active || disabled} onChange={event => setSensitivity(event.target.value as WakeSensitivity)}>{CALIBRATION_SENSITIVITIES.map(value => <option key={value} value={value}>{value}</option>)}</select>
    </label>
    <label className="flex flex-wrap items-center justify-between gap-2">Spoken trials per profile
      <select className="chip r-md min-h-9 px-2" value={target} disabled={!!active || disabled} onChange={event => setTarget(Number(event.target.value))}>{[5,10,20].map(n => <option key={n} value={n}>{n}</option>)}</select>
    </label>
    <div className="flex flex-wrap gap-2 my-2">
      <button type="button" className="chip min-h-11 px-2" disabled={!!active || disabled || trials.length >= MAX_TRIALS} onClick={() => void run("spoken")}>Spoken trial</button>
      <button type="button" className="chip min-h-11 px-2" disabled={!!active || disabled || trials.length >= MAX_TRIALS} onClick={() => void run("background")}>Background trial</button>
      {active && <button type="button" className="chip min-h-11 px-2" onClick={() => { cancelled.current = true; void androidWake.cancelCalibration().catch(() => {}); }}>Cancel trial</button>}
    </div>
    <p role="status" className="my-2">{active ? (status === "calibration_listening" || audio) ? active === "spoken" ? `Say ${nameLabel(trialPhrase)} once, naturally.` : "Keep normal background sound; do not say the wake phrase." : "Preparing detector or releasing microphone…" : notice}</p>
    {audio && <div className="grid gap-1 my-2">
      <label>Microphone level ({Math.round(audio.frameDbfs)} dBFS)<meter className="w-full" min={-90} max={0} value={audio.frameDbfs} /></label>
      <p>Captured {(audio.audioMs / 1000).toFixed(1)} s · RMS {audio.rmsDbfs.toFixed(1)} dBFS · peak {audio.peakDbfs.toFixed(1)} dBFS · clipped {audio.clippedPercent.toFixed(2)}%</p>
      {last && <><p>{captureHint(audio)}</p><p>Detector setup: {last.setupMs} ms{last.detectionMs !== undefined ? ` · Ready to detection: ${last.detectionMs} ms (includes your speaking time)` : ""}</p></>}
    </div>}
    <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th>Name / sensitivity</th><th>Hits/trials</th><th>False wakes/trials</th><th>Median ready-to-hit</th></tr></thead><tbody>
      {compared.flatMap(name => CALIBRATION_SENSITIVITIES.map(value => { const profile = trialsForPhrase(trials, name).filter(t => t.sensitivity === value); const counts = calibrationSummary(profile, value); const median = medianDetectionMs(profile); return <tr key={`${name}:${value}`}><td>{nameLabel(name)} / {value}</td><td>{counts.hits}/{counts.spoken}</td><td>{counts.falseTriggers}/{counts.background}</td><td>{median === null ? "—" : `${Math.round(median)} ms`}</td></tr>; }))}
    </tbody></table></div>
    <p className="text-ink2 my-2">Recommendation for the selected name requires {target} spoken and 3 background trials, at least 80% spoken detection and no observed false wakes. Small samples are not a reliability guarantee. Timing includes reaction and speech, not just detector processing.</p>
    {recommendation && <button type="button" className="chip min-h-11 px-2" disabled={!!active || disabled} onClick={() => void onApply(trialPhrase, recommendation)}>Apply {nameLabel(trialPhrase)} / {recommendation}</button>}
    <button type="button" className="chip min-h-11 px-2" disabled={!!active} onClick={() => { setTrials([]); setNotice(""); setLast(null); setAudio(null); }}>Reset all trial results</button>
  </details>;
}
