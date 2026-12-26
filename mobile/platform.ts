import { setMeta } from "../src/lib/offline/db";
import { clearWakeSessionNonce } from "../src/lib/voice/wakeSessionNonce";
import { LocalNotifications } from "@capacitor/local-notifications";
import { registerPlugin } from "@capacitor/core";
import { recordSkarDiagnostic, createSkarDiagnostics, nativeApiTiming, classifyNativeApiDiagnostic, type DiagnosticRoute, type SkarDiagnosticCode } from "../src/lib/voice/diagnostics";

interface NativeRequest {
  request(options: { path: string; method?: string; account?: string; body?: string; approval?: boolean; requestId?: string; deviceKey?: string; leaseId?: string; traceTiming?: boolean }):
    Promise<{ status: number; body: string; queueMs?: number; transportMs?: number }>;
  openGoogleSignIn(options: { challenge: string }): Promise<void>;
  nativeGoogleSignIn(options: { serverClientId: string; nonce: string }): Promise<{ idToken: string }>;
  clearSession(): Promise<void>;
  cancelQueuedRequest(options: { requestId: string }): Promise<void>;
}
const api = registerPlugin<NativeRequest>("KarmaApi");
export const activeKey = "karma.mobile.account";
const browserFetch = globalThis.fetch.bind(globalThis);

function waitForNativeRequest<T>(request: Promise<T>, signal?: AbortSignal | null, cancelQueued?: () => void): Promise<T> {
  if (!signal) return request;
  return new Promise((resolve, reject) => {
    let aborted = false;
    const abort = () => {
      if (aborted) return;
      aborted = true;
      cancelQueued?.();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void request.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function installMobileTransport() {
  globalThis.fetch = async (input, init) => {
    if (typeof input !== "string" || !input.startsWith("/api/")) return browserFetch(input, init);
    init?.signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    const started = performance.now();
    const path = input.split("?", 1)[0];
    const measuredRoute: DiagnosticRoute | null = path === "/api/auth/complete-profile" ? "account" : path === "/api/fam/mine" ? "fam-list" : /^\/api\/fam\/[^/]+$/.test(path) ? "fam-detail" : path === "/api/sync/pull" ? "sync-pull" : path === "/api/sync/push" ? "sync-push" : path === "/api/assistant/rules" ? "rules" : path === "/api/sync/realtime-token" ? "realtime-token" : path === "/api/assistant/connection" ? "assistant-connection" : path === "/api/assistant/workflow" ? "assistant-workflow" : path === "/api/assistant/workflow/cancel" ? "assistant-cancel" : path === "/api/assistant/receipt" ? "assistant-receipt" : path === "/api/assistant/chat" ? "assistant-chat" : path === "/api/assistant/sessions" ? "assistant-sessions" : path === "/api/assistant/memory" ? "assistant-memory" : path === "/api/assistant/availability" ? "assistant-availability" : path === "/api/assistant/routines" ? "assistant-routines" : null;
    const method = (init?.method ?? "GET").toUpperCase();
    let turnId: string | undefined;
    if (path === "/api/assistant/chat" && typeof init?.body === "string") {
      try { const id = JSON.parse(init.body)?.requestId; if (typeof id === "string") turnId = id; } catch { /* No content is logged. */ }
    }
    const account = headers.get("X-Karma-Account") ?? localStorage.getItem(activeKey) ?? undefined;
    const requestId = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    let traceTiming = false;
    try {
      traceTiming = Boolean(measuredRoute && account && account === localStorage.getItem(activeKey) && createSkarDiagnostics(localStorage, account).enabled());
    } catch { /* Diagnostics must not affect transport. */ }
    let sentWall = Date.now();
    const measure = (status?: number, code?: SkarDiagnosticCode, timing?: unknown) => {
      if (!measuredRoute || !account || account !== localStorage.getItem(activeKey)) return;
      recordSkarDiagnostic(account, { kind: "api", route: measuredRoute, durationMs: Math.min(600_000, Math.max(0, Math.round(performance.now() - started))),
        method, ...(turnId ? { requestId: turnId } : {}), transportId: requestId, ...nativeApiTiming(timing, sentWall, Date.now()),
        outcome: status === undefined ? (init?.signal?.aborted ? "cancelled" : "failed") : status >= 200 && status < 300 ? "succeeded" : "failed", ...(status === undefined ? {} : { httpStatus: status }), ...(code ? { code } : {}) });
    };
    let reply: Awaited<ReturnType<NativeRequest["request"]>>;
    try {
      sentWall = Date.now();
      reply = await waitForNativeRequest(api.request({ path: input, method: init?.method ?? "GET", traceTiming,
        body: typeof init?.body === "string" ? init.body : undefined, account, requestId,
        deviceKey: headers.get("X-Karma-Device-Key") ?? undefined,
        leaseId: headers.get("X-Karma-Lease") ?? undefined,
        approval: headers.get("X-Karma-Approval") === "user" }), init?.signal, () => {
        void Promise.resolve().then(() => api.cancelQueuedRequest({ requestId })).catch(() => {});
      });
    } catch (error) {
      const timing = typeof error === "object" && error !== null && "data" in error ? error.data : undefined;
      measure(undefined, init?.signal?.aborted ? undefined : classifyNativeApiDiagnostic(error), timing);
      throw error;
    }
    measure(reply.status, undefined, reply);
    if (reply.status === 401 && account === (localStorage.getItem(activeKey) ?? undefined) && !["/api/auth/credentials-login", "/api/auth/signup", "/api/auth/mobile-exchange"].includes(input)) {
      window.dispatchEvent(new Event("karma:reauthenticate"));
    }
    return new Response(reply.status === 204 ? null : reply.body, { status: reply.status });
  };
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
const googlePendingKey = "karma.mobile.google-sign-in";

export async function checkMobileBackend() {
  if (!navigator.onLine) throw new Error("You're offline. Connect to sign in or load your account.");
  const response = await fetch("/api/mobile/health");
  if (response.status === 404) throw new Error("The live Karma site still needs the Android backend update.");
  const body = await response.json().catch(() => null);
  if (body?.status === "schema_pending") throw new Error("Karma's database update is still pending. Try again after the migration.");
  if (!response.ok || body?.status !== "ready") throw new Error("Karma's server is temporarily unavailable. Try again shortly.");
}

export async function nativeGoogleSignIn() {
  cancelGoogleSignIn();
  if (!navigator.onLine) throw new Error("Connect to the internet to sign in with Google.");
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const response = await fetch("/api/auth/mobile-exchange", { method: "POST", body: JSON.stringify({ mode: "native-google-challenge", challenge }) });
  const config = await response.json().catch(() => null);
  if (!response.ok || typeof config?.serverClientId !== "string" || typeof config?.nonce !== "string") {
    throw new Error("Native Google sign-in is not available on this server yet. Use credentials or the browser fallback.");
  }
  const { idToken } = await api.nativeGoogleSignIn({ serverClientId: config.serverClientId, nonce: config.nonce });
  if (!idToken) throw new Error("Google did not return a sign-in token.");
  return fetch("/api/auth/mobile-exchange", { method: "POST", body: JSON.stringify({ mode: "native-google-exchange", idToken, verifier }) });
}

export async function openGoogleSignIn() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  localStorage.setItem(googlePendingKey, JSON.stringify({ verifier, challenge }));
  try {
    await api.openGoogleSignIn({ challenge });
  } catch (error) {
    localStorage.removeItem(googlePendingKey);
    throw error;
  }
}

export function cancelGoogleSignIn() {
  localStorage.removeItem(googlePendingKey);
}

export async function finishGoogleSignIn(link: string) {
  const url = new URL(link);
  if (url.protocol !== "com.karma.app:" || url.host !== "auth" || url.pathname) return null;
  const pending = localStorage.getItem(googlePendingKey);
  if (!pending) return null;
  const { verifier, challenge } = JSON.parse(pending);
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.get("challenge") !== challenge) return null;
  localStorage.removeItem(googlePendingKey);
  return fetch("/api/auth/mobile-exchange", { method: "POST", body: JSON.stringify({ code, verifier }) });
}

export async function signOut() {
  const account = localStorage.getItem(activeKey);
  try {
    if (navigator.onLine) await fetch("/api/auth/mobile-logout", { method: "POST" });
  } finally {
    localStorage.removeItem(activeKey);
    clearWakeSessionNonce();
    // The generic end cue belongs to the departing session. Keep its timer data.
    await LocalNotifications.cancel({notifications:[{id:2_000_000_001}]}).catch(() => {});
    await api.clearSession();
    if (account) await setMeta(account, "famPreviewV1", null).catch(() => {});
    localStorage.removeItem(googlePendingKey);
    location.reload();
  }
}

export function useRouter() {
  return {
    refresh: () => window.dispatchEvent(new Event("karma:sync-updated")),
    replace: (url: string) => history.replaceState(null, "", url),
  };
}

export function useSearchParams() { return new URLSearchParams(location.search); }
