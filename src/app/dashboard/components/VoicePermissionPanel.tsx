"use client";
import { useEffect, useRef, useState } from "react";
import { androidWake, type VoicePermissionStatus } from "@/lib/voice/speech";

export default function VoicePermissionPanel({ disabled }: { disabled: boolean }) {
  const [state, setState] = useState<VoicePermissionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  useEffect(() => {
    let live = true;
    const refresh = () => { void androidWake.permissionStatus().then(value => { if (live && !running.current) setState(value); }).catch(() => {}); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  async function run(action: "mic" | "notifications" | "settings" | "refresh") {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (action === "settings") await androidWake.openPermissionSettings();
      else if (action === "refresh") setState(await androidWake.permissionStatus());
      else {
        const next = await androidWake.requestPermission(action);
        setState(next);
        if (!next[action]) setNotice("Access is still off. Use Android app settings if the system no longer prompts.");
      }
    } catch { setNotice("Permission action unavailable. Open Karma in Android app settings to manage access."); }
    finally { running.current = false; setBusy(false); }
  }
  return <details className="border border-line r-md p-2 my-2">
    <summary className="min-h-11 content-center">Microphone and notification permissions</summary>
    <p className="text-ink2 text-sm my-2">Permissions are optional. Granting access does not start background listening.</p>
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2"><span>Microphone: {state ? state.mic ? "Allowed" : "Not allowed" : "Unknown"}</span><button type="button" className="chip min-h-11 px-3" disabled={busy || disabled || state?.mic === true} onClick={() => void run("mic")}>Allow microphone</button></div>
      <div className="flex flex-wrap items-center justify-between gap-2"><span>Notifications: {state ? state.notifications ? "Allowed" : "Not allowed" : "Unknown"}</span><button type="button" className="chip min-h-11 px-3" disabled={busy || disabled || state?.notifications === true} onClick={() => void run(state?.notificationRuntime === false ? "settings" : "notifications")}>Allow notifications</button></div>
      <div className="flex flex-wrap gap-2"><button type="button" className="chip min-h-11 px-3" disabled={busy || disabled} onClick={() => void run("settings")}>Android app settings</button><button type="button" className="chip min-h-11 px-3" disabled={busy || disabled} onClick={() => void run("refresh")}>Refresh permissions</button></div>
    </div>
    {notice && <p role="status" className="text-sm text-ink2 my-2">{notice}</p>}
  </details>;
}
