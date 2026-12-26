"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { signOut } from "next-auth/react";
import { createRealtimeSession, type RealtimeSession } from "@/lib/offline/realtimeSession";
import { getSyncStatus, synchronizeNow } from "@/lib/offline/syncEngine";
import { canQueueOfflineTaskWrites, clearDeviceProof, currentDeviceProof, makeClientProof, protectedDevicePath, setDeviceBootstrap, setDeviceRealtime, setDevicePolicy, setDeviceProof, setDeviceWritable, type DeviceKind } from "@/lib/activeDeviceClient";

type Phase = "checking" | "active" | "legacy" | "blocked" | "switching" | "released";
type DeviceState = { account: string | null; attempt: number; phase: Phase; message?: string; epoch: number };
let sequence = 0;
function randomKey() { return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join(""); }
function holderKey(userId: string, persist: boolean) {
  if (!persist) return randomKey();
  const name = `karma:active-holder:${userId}`;
  try {
    const existing = sessionStorage.getItem(name);
    if (existing && /^[a-f0-9]{64}$/.test(existing)) return existing;
    const next = randomKey(); sessionStorage.setItem(name, next); return next;
  } catch { return randomKey(); }
}
function lostResponse() {
  return new Response(JSON.stringify({ code: "LEASE_LOST", error: "Active device ownership is unavailable." }), { status: 409, headers: { "Content-Type": "application/json" } });
}

export function useActiveDevice(userId: string | null, kind: DeviceKind, mode: boolean | "discover") {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DeviceState>({ account: null, attempt: -1, phase: "checking", epoch: 0 });
  const switchRef = useRef<(() => Promise<void>) | null>(null);
  const retry = () => setAttempt(value => value + 1);
  useEffect(() => {
    if (!userId || mode === false) return;
    let disposed = false;
    let enforced = true;
    let timer: number | undefined;
    let deadlineTimer: number | undefined;
    let renewing = false;
    let switching = false;
    let invalidated = false;
    let phase: Phase = "checking";
    let initialized = false;
    let unlock: (() => void) | undefined;
    let realtime: RealtimeSession | undefined;
    const baseFetch = globalThis.fetch;
    const send: typeof fetch = (input, init) => baseFetch.call(globalThis, input, init);
    const epoch = ++sequence;
    const publish = (next: Phase, message?: string) => { if (!disposed) { phase = next; setState({ account: userId, attempt, phase: next, message, epoch }); } };
    const stopTimers = () => { window.clearTimeout(timer); window.clearTimeout(deadlineTimer); };
    const block = (message: string) => {
      if (disposed) return;
      invalidated = true; stopTimers(); realtime?.stop(); clearDeviceProof(); unlock?.(); publish("blocked", message);
    };
    const request = async (body: object) => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const response = await send("/api/session/active-device", { method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
          headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify(body) });
        return { status: response.status, data: await response.json().catch(() => null) };
      } finally { window.clearTimeout(timeout); }
    };
    setDevicePolicy(true, kind === "android");
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (!enforced || url.origin !== location.origin || !protectedDevicePath(url.pathname)) return send(input, init);
      const live = currentDeviceProof();
      if (!live || disposed || live.userId !== userId || !navigator.onLine) return lostResponse();
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (headers.has("X-Karma-Account") && headers.get("X-Karma-Account") !== userId) return lostResponse();
      headers.set("X-Karma-Account", userId);
      headers.set("X-Karma-Device-Key", live.holderKey);
      headers.set("X-Karma-Lease", live.leaseId);
      const initialize = url.pathname === "/api/sync/pull" && !initialized && typeof input === "string";
      const target = initialize ? `${url.pathname}?${new URLSearchParams([...url.searchParams, ["initialize", "1"]]).toString()}` : input;
      const response = await send(target, { ...init, headers, redirect: "error" });
      if (!disposed && initialize && response.ok && currentDeviceProof()?.leaseId === live.leaseId) initialized = true;
      if (!disposed && response.status === 409 && currentDeviceProof()?.leaseId === live.leaseId) {
        const data = await response.clone().json().catch(() => null);
        if (!disposed && data?.code === "LEASE_LOST" && currentDeviceProof()?.leaseId === live.leaseId) block("Ownership expired or changed. Your local changes are safe.");
      }
      return response;
    };
    globalThis.fetch = transport;
    const validate = () => { if (enforced && !invalidated && phase !== "released" && currentDeviceProof() === null) block("Ownership expired. Connect and retry to continue."); };
    const onOffline = () => {
      if (!enforced || invalidated || phase === "released") return;
      if (phase === "active" && !switching && canQueueOfflineTaskWrites(userId)) {
        // Keep the existing deadline timer; never extend the lease offline.
        window.clearTimeout(timer);
        publish("active", "Offline: task changes can be queued until ownership expires. Reconnect soon.");
      } else block("Connection lost. Reconnect and retry to continue on this device.");
    };
    const onOnline = () => { if (enforced && !invalidated && phase === "active" && !disposed) void renew(); };
    const onVisible = () => { if (document.visibilityState === "visible" && (phase === "active" || phase === "switching") && !disposed) validate(); };
    const schedule = () => {
      stopTimers();
      timer = window.setTimeout(() => void renew(), 30_000);
      const live = currentDeviceProof();
      if (live) deadlineTimer = window.setTimeout(validate, Math.max(0, Math.min(live.deadline - Date.now(), live.monotonicDeadline - performance.now())) + 5);
    };
    async function renew() {
      const old = currentDeviceProof();
      if (disposed || switching || renewing) return;
      if (!old) { validate(); return; }
      if (!navigator.onLine) { onOffline(); return; }
      renewing = true;
      const started = Date.now(), mono = performance.now();
      try {
        const result = await request({ action: "renew", holderKey: old.holderKey, leaseId: old.leaseId });
        if (disposed || switching || currentDeviceProof()?.leaseId !== old.leaseId) return;
        if (result.status !== 200 || result.data?.leaseId !== old.leaseId) { block("Ownership could not be renewed. Retry to continue."); return; }
        if (!navigator.onLine) { onOffline(); return; }
        setDeviceProof(makeClientProof(userId!, old.holderKey, old.leaseId, started, mono));
        schedule();
        if (phase === "active") publish("active");
      } catch { if (!disposed && !switching) {
        if (!navigator.onLine) onOffline(); else block("Ownership renewal failed. Reconnect and retry.");
      } }
      finally { renewing = false; }
    }
    async function start() {
      try {
        if (mode === "discover") {
          const cacheKey = "karma:active-device-mode-v1";
          let enabled: boolean;
          try {
            const controller = new AbortController();
            const timeout = window.setTimeout(() => controller.abort(), 12_000);
            const response = await send("/api/mobile/health", { cache: "no-store", signal: controller.signal }).finally(() => window.clearTimeout(timeout));
            const data = await response.json();
            if (!response.ok || data.status !== "ready") throw new Error("Backend not ready");
            enabled = data.activeDeviceEnforced === true;
            try { localStorage.setItem(cacheKey, enabled ? "enforced" : "legacy"); } catch { /* storage restricted */ }
          } catch {
            // Preserve the existing offline cache only for installations that last
            // confirmed legacy mode. Unknown/enforced mode must fail closed.
            enabled = localStorage.getItem(cacheKey) !== "legacy";
            if (enabled) throw new Error("Ownership unavailable");
          }
          if (disposed || invalidated) return;
          if (!enabled) { enforced = false; setDevicePolicy(false); publish("legacy"); return; }
        }
        if (disposed || invalidated) return;
        // A duplicated browser tab can inherit sessionStorage. Hold a browser
        // lock before reading that key so a duplicate cannot share ownership.
        if (kind === "web" && navigator.locks) {
          const acquired = await new Promise<boolean>(resolve => {
            void navigator.locks.request(`karma-active-tab:${userId}`, { ifAvailable: true }, async lock => {
              if (!lock || disposed || invalidated) { resolve(false); return; }
              await new Promise<void>(release => { unlock = release; resolve(true); });
            }).catch(() => resolve(false));
          });
          if (!acquired) { if (!disposed && !invalidated) publish("blocked", "Karma is already open in another browser tab. Close it and retry."); return; }
        }
        if (disposed || invalidated) return;
        const key = holderKey(userId!, kind === "android" || !!navigator.locks);
        const started = Date.now(), mono = performance.now();
        const result = await request({ action: "acquire", kind, holderKey: key });
        if (disposed || invalidated) return;
        if (result.status === 409) {
          publish("blocked", result.data?.activeDevice === "android" ? "Karma is active on your phone. Release it there before continuing." : "Karma is active on another website or device. Release it there before continuing.");
          return;
        }
        if (result.status !== 200 || result.data?.acquired !== true || typeof result.data.leaseId !== "string") throw new Error("Ownership unavailable");
        setDeviceProof(makeClientProof(userId!, key, result.data.leaseId, started, mono));
        if (!currentDeviceProof()) throw new Error("Ownership expired");
        schedule();
        // Prefer a live subscription before the startup pull. Never block the
        // account on a slow or unavailable Realtime service indefinitely.
        realtime = createRealtimeSession(userId!);
        setDeviceRealtime(userId!, realtime);
        realtime.start();
        await realtime.waitForStartup(1500);
        if (disposed || invalidated || !currentDeviceProof() || !navigator.onLine) {
          if (!disposed && !invalidated) block("Ownership expired before startup synchronization.");
          return;
        }
        realtime.beginBaseline();
        // A late join or event arriving during this pull stays queued for the badge.
        const initial = synchronizeNow(userId!);
        setDeviceBootstrap(userId!, initial);
        await initial;
        if (disposed || invalidated || !currentDeviceProof() || !navigator.onLine) { if (!disposed) block("Startup synchronization could not finish with valid ownership."); return; }
        setDeviceWritable(true); publish("active");
      } catch { if (!disposed) block("Could not acquire ownership and synchronize. Check your connection and retry."); }
    }
    switchRef.current = async () => {
      if (!enforced || switching || disposed) return;
      if (!navigator.onLine) { if (phase === "active") publish("active", "Reconnect before releasing this device."); return; }
      const live = currentDeviceProof();
      if (!live) { validate(); return; }
      switching = true; setDeviceWritable(false); publish("switching");
      try {
        // Let the dashboard unmount and cancel its schedulers. Do not release
        // until pending mutations have been acknowledged or explicitly resolved.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        const before = await getSyncStatus(userId!);
        if (before.pendingCount) await synchronizeNow(userId!);
        if (disposed) return;
        if ((await getSyncStatus(userId!)).pendingCount) throw new Error("Pending changes");
        if (currentDeviceProof()?.leaseId !== live.leaseId) { validate(); return; }
        const response = await request({ action: "release", holderKey: live.holderKey, leaseId: live.leaseId });
        if (disposed) return;
        if (response.status !== 200 || response.data?.released !== true) { block("Could not confirm release. Retry to check ownership."); return; }
        stopTimers(); realtime?.stop(); clearDeviceProof(); unlock?.(); publish("released", "This device released ownership. You can now open Karma elsewhere.");
      } catch {
        if (!disposed && currentDeviceProof() && navigator.onLine) { setDeviceWritable(true); publish("active", "Changes are still pending. Resolve conflicts or sync before switching."); schedule(); }
        else if (!disposed) block("Could not safely switch devices. Your queued changes are retained.");
      } finally { switching = false; }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    // React development-mode effect replay can dispose an effect before its
    // queued Web Lock request is granted. Do not let that first effect compete
    // with the replacement effect for ownership.
    const startTimer = window.setTimeout(() => { if (!disposed) void start(); }, 0);
    return () => {
      disposed = true; window.clearTimeout(startTimer); stopTimers(); realtime?.stop(); unlock?.(); switchRef.current = null;
      window.removeEventListener("offline", onOffline); window.removeEventListener("online", onOnline); document.removeEventListener("visibilitychange", onVisible);
      if (globalThis.fetch === transport) globalThis.fetch = baseFetch;
      clearDeviceProof();
    };
  }, [userId, kind, mode, attempt]);
  const visible = mode === false ? { phase: "legacy" as const, epoch: 0 } : state.account === userId && state.attempt === attempt ? state : { phase: "checking" as const, epoch: -1 };
  return { ...visible, allowed: visible.phase === "active" || visible.phase === "legacy", retry, switchDevice: () => { void switchRef.current?.(); } };
}
export type DeviceOwnership = ReturnType<typeof useActiveDevice>;
const DeviceContext = createContext<DeviceOwnership | null>(null);
export function DeviceOwnershipProvider({ ownership, children }: { ownership: DeviceOwnership; children: ReactNode }) {
  return <DeviceContext.Provider value={ownership}>{children}</DeviceContext.Provider>;
}
export function DeviceSwitchButton() {
  const ownership = useContext(DeviceContext);
  if (ownership?.phase !== "active") return null;
  return <div className="grid gap-1"><button type="button" className="chip r-md px-3 py-2 text-sm" onClick={ownership.switchDevice}>Release this device</button>{"message" in ownership && ownership.message && <p role="alert" className="text-xs text-ink2">{ownership.message}</p>}</div>;
}
export function DeviceBlockedScreen({ ownership, onSignOut }: { ownership: DeviceOwnership; onSignOut: () => void }) {
  return <main className="min-h-dvh grid place-items-center p-5" data-active-device-gate={ownership.phase}>
    <section className="field-auth-card grid gap-4 w-full max-w-md" aria-labelledby="device-gate-title">
      <h1 id="device-gate-title" className="text-xl font-bold">{ownership.phase === "checking" ? "Checking device access" : ownership.phase === "switching" ? "Saving changes before switching" : ownership.phase === "released" ? "Device released" : "Karma is unavailable on this device"}</h1>
      <p role="status">{"message" in ownership && ownership.message ? ownership.message : "Karma allows one active device at a time."}</p>
      {ownership.phase !== "checking" && ownership.phase !== "switching" && <button type="button" className="grad-primary r-md px-4 py-3 font-semibold" onClick={ownership.retry}>Retry device access</button>}
      <button type="button" className="chip r-md px-4 py-2" onClick={onSignOut}>Sign out</button>
    </section>
  </main>;
}
export default function ActiveDeviceGate({ userId, enabled, children }: { userId: string; enabled: boolean; children: ReactNode }) {
  const ownership = useActiveDevice(userId, "web", enabled);
  if (!ownership.allowed) return <DeviceBlockedScreen ownership={ownership} onSignOut={() => { void signOut({ callbackUrl: "/" }); }} />;
  return <DeviceOwnershipProvider ownership={ownership}>{children}</DeviceOwnershipProvider>;
}
