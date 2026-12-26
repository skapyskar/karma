"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createRealtimeInvalidations } from "./realtimeInvalidations";
import type { RealtimeDiagnostic } from "./syncDiagnostics";
import type { SyncFailureCode } from "./syncEngine";

export function createRealtimeSession(userId: string) {
  const invalidations = createRealtimeInvalidations();
  const observers = new Set<() => void>();
  let diagnostic: RealtimeDiagnostic = { state: "checking" };
  let client: SupabaseClient | null = null;
  let channel: ReturnType<SupabaseClient["channel"]> | null = null;
  let stopped = false;
  let connecting = false;
  let retryAttempt = 0;
  let refreshTimer: number | undefined;
  let retryTimer: number | undefined;
  let request: AbortController | undefined;
  const notify = () => { for (const observer of observers) observer(); };
  const status = (next: RealtimeDiagnostic) => {
    if (stopped) return;
    diagnostic = next; notify();
  };
  const clearRefresh = () => { window.clearTimeout(refreshTimer); refreshTimer = undefined; };
  const clearRetry = () => { window.clearTimeout(retryTimer); retryTimer = undefined; };
  const dropChannel = async () => {
    const old = channel; channel = null;
    if (client && old) await client.removeChannel(old).catch(() => undefined);
  };
  const scheduleRetry = () => {
    if (stopped || retryTimer !== undefined) return;
    clearRefresh();
    retryTimer = window.setTimeout(() => {
      // The old subscription cannot notify after it has been detached.
      retryTimer = undefined;
      if (stopped) return;
      if (connecting) { scheduleRetry(); return; }
      connecting = true;
      void dropChannel().finally(() => { connecting = false; if (!stopped) void connect(); });
    }, Math.min(60_000, 1000 * (2 ** Math.min(retryAttempt++, 6))));
  };
  const fail = (code: SyncFailureCode) => {
    invalidations.disconnected();
    status({ state: "reconnecting", failureCode: code });
    scheduleRetry();
  };
  async function connect() {
    if (stopped || connecting || retryTimer !== undefined) return;
    connecting = true;
    if (!invalidations.connected()) status({ state: "checking" });
    const controller = new AbortController(); request = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("/api/sync/realtime-token", {
        headers: { "X-Karma-Account": userId }, cache: "no-store", signal: controller.signal,
      });
      if (stopped) return;
      if (!response.ok) {
        fail(response.status === 401 ? "AUTHENTICATION" : response.status === 403 ? "ACCESS_DENIED"
          : response.status === 429 || response.status >= 500 ? "TEMPORARY_SERVER" : "UNKNOWN");
        return;
      }
      const config = await response.json() as { enabled?: boolean; url?: string; anonKey?: string; token?: string; expiresAt?: number };
      if (stopped) return;
      if (config.enabled === false) {
        invalidations.disconnected(); clearRefresh(); clearRetry();
        await dropChannel(); status({ state: "disabled" }); return;
      }
      if (typeof config.url !== "string" || typeof config.anonKey !== "string" || typeof config.token !== "string"
          || typeof config.expiresAt !== "number" || !Number.isFinite(config.expiresAt) || config.expiresAt <= Date.now()) {
        invalidations.disconnected(); status({ state: "unavailable", failureCode: "INVALID_RESPONSE" }); scheduleRetry(); return;
      }
      if (!client) client = createClient(config.url, config.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      await client.realtime.setAuth(config.token);
      if (stopped) return;
      if (!channel) {
        const next = client.channel(`user:${userId}`, { config: { private: true, broadcast: { ack: false, self: false } } });
        channel = next;
        next.on("broadcast", { event: "sync-invalidate" }, () => {
          if (stopped || channel !== next) return;
          invalidations.invalidate(); notify();
        });
        next.subscribe(value => {
          if (stopped || channel !== next) return;
          if (value === "SUBSCRIBED") {
            clearRetry(); retryAttempt = 0;
            invalidations.joined(); status({ state: "connected" });
          } else if (value === "CHANNEL_ERROR" || value === "TIMED_OUT" || value === "CLOSED") fail("UNKNOWN");
        });
      }
      if (invalidations.connected()) status({ state: "connected" });
      clearRefresh();
      if (retryTimer === undefined) refreshTimer = window.setTimeout(() => void connect(), Math.max(15_000, config.expiresAt - Date.now() - 60_000));
    } catch { if (!stopped) fail("UNKNOWN"); }
    finally { window.clearTimeout(timeout); request = undefined; connecting = false; }
  }
  function observe(listener: () => void) {
    if (stopped) return () => {};
    observers.add(listener); listener();
    return () => { observers.delete(listener); };
  }
  function waitForStartup(maxWaitMs: number) {
    return new Promise<void>(resolve => {
      const done = () => { observers.delete(check); window.clearTimeout(timer); resolve(); };
      const check = () => { if (stopped || diagnostic.state !== "checking") done(); };
      observers.add(check);
      const timer = window.setTimeout(done, maxWaitMs); check();
    });
  }
  return {
    start: () => { void connect(); },
    retry: () => { if (!invalidations.connected()) void connect(); },
    observe, waitForStartup,
    diagnostic: () => diagnostic,
    beginBaseline: invalidations.beginBaseline,
    takePending: invalidations.takePending,
    hasPending: invalidations.hasPending,
    stop() {
      if (stopped) return;
      stopped = true; clearRefresh(); clearRetry(); request?.abort();
      invalidations.disconnected(); invalidations.takePending();
      notify(); observers.clear();
      const old = client; channel = null; client = null;
      if (old) { void old.removeAllChannels().catch(() => undefined); old.realtime.disconnect(); }
    },
  };
}
export type RealtimeSession = ReturnType<typeof createRealtimeSession>;
