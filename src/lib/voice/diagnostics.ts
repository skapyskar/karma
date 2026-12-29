export const SKAR_DIAGNOSTIC_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const SKAR_DIAGNOSTIC_MAX_EVENTS = 200;

export type SkarDiagnosticKind = "wake" | "recognition" | "chat" | "workflow" | "sync" | "api" | "recitation" | "background-chat";
export type DiagnosticRoute = "account" | "fam-list" | "fam-detail" | "sync-pull" | "sync-push" | "rules" | "realtime-token" | "assistant-connection" | "assistant-chat" | "assistant-sessions" | "assistant-memory" | "assistant-availability" | "assistant-routines" | "assistant-workflow" | "assistant-cancel" | "assistant-receipt";
export type SkarDiagnosticOutcome = "started" | "succeeded" | "failed" | "pending" | "cancelled" | "unknown" | "unsupported";
export type SkarDiagnosticCode = "permission" | "timeout" | "no-speech" | "network" | "provider" | "other" | "session-transition" | "queue" | "dns" | "tls" | "confidence" | "no-reply" | "tts-unavailable" | "speech-cancelled";
// Only fixed server issue codes, never raw provider messages, model responses,
// request content, or arbitrary strings. Preserve the distinction between
// malformed provider output and a rejected plan in the consent-gated log.
const ASSISTANT_ISSUES = [
  "invalid-tool-json", "invalid-action-plan", "invalid-planner-decision",
  "truncated-reply", "provider-model-mismatch", "provider-timeout",
  "provider-denied", "provider-filtered", "provider-error", "rate-limit",
  "invalid-key", "insufficient-credit", "tool-budget", "unverified-action",
  "outcome-unknown", "empty-reply", "cancelled", "request-cancelled",
  "request-expired", "workflow-exists", "request-id-reused",
  "pending-context-unavailable", "capability-discovery-unavailable", "server-error", "invalid-intent-ledger", "entity-resolution-required",
  "semantic-review-rejected", "semantic-review-unavailable", "semantic-reply-review-rejected",
  "semantic-reply-review-unavailable", "unsupported-v2-model", "language-assistance-unavailable",
  "provider-400", "provider-401", "provider-403", "provider-404", "provider-429",
  "provider-500", "provider-502", "provider-503", "provider-504", "action-failed", "incomplete-answer",
] as const;
export type AssistantDiagnosticIssue = typeof ASSISTANT_ISSUES[number];
const ASSISTANT_ISSUE_SET = new Set<string>(ASSISTANT_ISSUES);

export function assistantDiagnosticIssue(value: unknown): AssistantDiagnosticIssue | undefined {
  return typeof value === "string" && ASSISTANT_ISSUE_SET.has(value) ? value as AssistantDiagnosticIssue : undefined;
}

export function assistantDiagnosticContext(value: unknown): Pick<SkarDiagnosticEvent, "assistantProvider" | "assistantPlanner"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const item = value as Record<string, unknown>;
  return {
    ...(item.provider === "sarvam" || item.provider === "openrouter" ? { assistantProvider: item.provider } : {}),
    ...(item.planner === "legacy" || item.planner === "v2" || item.planner === "background" ? { assistantPlanner: item.planner } : {}),
  };
}
function safeAssistantIssue(event: Record<string, unknown>) {
  const issue = assistantDiagnosticIssue(event.assistantIssue);
  if (event.kind !== "chat" && event.kind !== "workflow" && event.kind !== "background-chat") return {};
  return { ...assistantDiagnosticContext({ provider: event.assistantProvider, planner: event.assistantPlanner }),
    ...(event.outcome === "failed" && issue ? { assistantIssue: issue } : {}) };
}

export interface SkarDiagnosticEvent {
  at: number;
  kind: SkarDiagnosticKind;
  outcome: SkarDiagnosticOutcome;
  requestId?: string;
  correlationId?: string;
  speechConfidence?: number;
  code?: SkarDiagnosticCode;
  assistantIssue?: AssistantDiagnosticIssue;
  assistantProvider?: "sarvam" | "openrouter";
  assistantPlanner?: "legacy" | "v2" | "background";
  route?: DiagnosticRoute;
  durationMs?: number;
  httpStatus?: number;
  method?: string;
  queueMs?: number;
  transportMs?: number;
  nativeMs?: number;
  cookieMs?: number;
  httpMs?: number;
  bridgeInMs?: number;
  bridgeOutMs?: number;
  wallDurationMs?: number;
  transportId?: string;
}

const KINDS = new Set<SkarDiagnosticKind>(["wake", "recognition", "chat", "workflow", "sync", "api", "recitation", "background-chat"]);
const ROUTES = new Set<DiagnosticRoute>(["account", "fam-list", "fam-detail", "sync-pull", "sync-push", "rules", "realtime-token", "assistant-connection", "assistant-chat", "assistant-sessions", "assistant-memory", "assistant-availability", "assistant-routines", "assistant-workflow", "assistant-cancel", "assistant-receipt"]);
const TIMING_FIELDS = ["queueMs", "transportMs", "nativeMs", "cookieMs", "httpMs", "bridgeInMs", "bridgeOutMs", "wallDurationMs"] as const;
type ApiTiming = Partial<Pick<SkarDiagnosticEvent, typeof TIMING_FIELDS[number]>>;
const validMs = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 600_000;

/** Native and JS wall clocks are the same device clock, but can be adjusted.
 * Only estimate bridge intervals if the native wall interval matches its
 * monotonic elapsed duration and the observed ordering is consistent. */
export function nativeApiTiming(value: unknown, sentWall: number, receivedWall: number): ApiTiming {
  const result: ApiTiming = {};
  if (validMs(receivedWall - sentWall)) result.wallDurationMs = receivedWall - sentWall;
  if (!value || typeof value !== "object") return result;
  const raw = value as Record<string, unknown>;
  for (const key of ["queueMs", "transportMs", "nativeMs", "cookieMs", "httpMs"] as const) {
    const field = raw[key];
    if (validMs(field)) result[key] = field;
  }
  const entry = raw.nativeEntryWall, end = raw.nativeEndWall;
  if (typeof entry === "number" && Number.isSafeInteger(entry) && typeof end === "number" && Number.isSafeInteger(end) &&
      result.nativeMs !== undefined && Math.abs(end - entry - result.nativeMs) <= 100 &&
      validMs(entry - sentWall) && validMs(receivedWall - end) && validMs(receivedWall - sentWall)) {
    result.bridgeInMs = entry - sentWall;
    result.bridgeOutMs = receivedWall - end;
  }
  return result;
}

function safeTiming(event: Record<string, unknown>) {
  if (event.kind !== "api" || !ROUTES.has(event.route as DiagnosticRoute) || typeof event.durationMs !== "number" || !Number.isSafeInteger(event.durationMs) || event.durationMs < 0 || event.durationMs > 600_000) return {};
  return { route: event.route as DiagnosticRoute, durationMs: event.durationMs,
    ...(typeof event.method === "string" && ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(event.method) ? { method: event.method } : {}),
    ...Object.fromEntries(TIMING_FIELDS.flatMap(key => validMs(event[key]) ? [[key, event[key]]] : [])),
    ...(typeof event.transportId === "string" && SAFE_ID.test(event.transportId) ? { transportId: event.transportId } : {}),
    ...(typeof event.httpStatus === "number" && Number.isSafeInteger(event.httpStatus) && event.httpStatus >= 100 && event.httpStatus <= 599 ? { httpStatus: event.httpStatus } : {}) };
}
// Recognizer confidence is metadata, never free-form speech content.
function safeSpeechConfidence(event: Record<string, unknown>) {
  const value = event.speechConfidence;
  return (event.kind === "recognition" || event.kind === "recitation") && typeof value === "number" &&
    Number.isFinite(value) && value >= 0 && value <= 1 ? { speechConfidence: Math.round(value * 100) / 100 } : {};
}
const OUTCOMES = new Set<SkarDiagnosticOutcome>(["started", "succeeded", "failed", "pending", "cancelled", "unknown", "unsupported"]);
const CODES = new Set<SkarDiagnosticCode>(["permission", "timeout", "no-speech", "network", "provider", "other", "session-transition", "queue", "dns", "tls", "confidence", "no-reply", "tts-unavailable", "speech-cancelled"]);

// Never retain a native exception message; export only a fixed safe category.
export function classifyNativeApiDiagnostic(error: unknown): SkarDiagnosticCode {
  const message = typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message : typeof error === "string" ? error : "";
  if (/^Karma session (?:is changing|changed during background request|cleanup pending; finish signing out before retrying)$/.test(message)) return "session-transition";
  if (/^Karma (?:background )?network queue is busy$|^Karma request cancelled or expired before dispatch$/.test(message)) return "queue";
  if (message === "Karma network request timed out") return "timeout";
  if (message === "Karma DNS lookup failed") return "dns";
  if (message === "Karma TLS connection failed") return "tls";
  if (message === "Karma network request failed") return "network";
  return "other";
}
const SAFE_ID = /^[A-Za-z0-9_-]{8,100}$/;

function keys(accountId: string) {
  const account = encodeURIComponent(accountId.slice(0, 160));
  return { enabled: `karma-skar-diagnostics-enabled:${account}`, events: `karma-skar-diagnostics-events:${account}` };
}

function normalizeEvents(value: unknown, now: number): SkarDiagnosticEvent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const event = item as Record<string, unknown>;
    if (!Number.isSafeInteger(event.at) || Number(event.at) > now || now - Number(event.at) > SKAR_DIAGNOSTIC_RETENTION_MS ||
      !KINDS.has(event.kind as SkarDiagnosticKind) || !OUTCOMES.has(event.outcome as SkarDiagnosticOutcome)) return [];
    return [{
      at: Number(event.at), kind: event.kind as SkarDiagnosticKind, outcome: event.outcome as SkarDiagnosticOutcome, ...safeTiming(event), ...safeSpeechConfidence(event), ...safeAssistantIssue(event),
      ...(typeof event.requestId === "string" && SAFE_ID.test(event.requestId) ? { requestId: event.requestId } : {}),
      ...(typeof event.correlationId === "string" && SAFE_ID.test(event.correlationId) ? { correlationId: event.correlationId } : {}),
      ...(typeof event.code === "string" && CODES.has(event.code as SkarDiagnosticCode) ? { code: event.code as SkarDiagnosticCode } : {}),
    }];
  }).sort((a, b) => a.at - b.at).slice(-SKAR_DIAGNOSTIC_MAX_EVENTS);
}

/** Local, account-scoped, consent-gated diagnostics. Never accepts free-form content. */
export function createSkarDiagnostics(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, accountId: string,
  clock: () => number = Date.now) {
  if (!accountId || accountId.length > 160) throw new Error("Invalid diagnostics account scope.");
  const scoped = keys(accountId);
  const enabled = () => storage.getItem(scoped.enabled) === "1";
  const setEnabled = (value: boolean) => value ? storage.setItem(scoped.enabled, "1") : storage.setItem(scoped.enabled, "0");
  type Entry = SkarDiagnosticEvent & { sequence: number };
  type Journal = { epoch: string; through: number; events: Entry[] };
  const fresh = (): Journal => ({ epoch: globalThis.crypto.randomUUID(), through: 0, events: [] });
  const load = (): Journal => {
    let raw: unknown = null;
    try { raw = JSON.parse(storage.getItem(scoped.events) ?? "null"); } catch { /* Reset a corrupt journal, with a new generation. */ }
    const now = clock();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const value = raw as Partial<Journal>;
      if (typeof value.epoch === "string" && SAFE_ID.test(value.epoch) &&
        typeof value.through === "number" && Number.isSafeInteger(value.through) && value.through >= 0 && Array.isArray(value.events)) {
        const through = value.through;
        const events = value.events.flatMap(entry => {
          if (!entry || !Number.isSafeInteger(entry.sequence) || entry.sequence <= 0 || entry.sequence > through) return [];
          const safe = normalizeEvents([entry], now)[0];
          return safe ? [{ ...safe, sequence: entry.sequence }] : [];
        }).sort((a, b) => a.sequence - b.sequence).slice(-SKAR_DIAGNOSTIC_MAX_EVENTS);
        return { epoch: value.epoch, through, events };
      }
    }
    const journal = fresh();
    // Preserve legacy retained events; establish a durable cursor before the first copy.
    journal.events = normalizeEvents(raw, now).map((event, index) => ({ ...event, sequence: index + 1 }));
    journal.through = journal.events.length;
    storage.setItem(scoped.events, JSON.stringify(journal));
    return journal;
  };
  const snapshot = (): Journal => load();
  const read = () => {
    try {
      if (storage.getItem(scoped.events) === null) return [];
      return load().events.map(({ sequence: _sequence, ...event }) => { void _sequence; return event; });
    } catch { return []; }
  };
  const record = (event: Omit<SkarDiagnosticEvent, "at">) => {
    if (!enabled() || !KINDS.has(event.kind) || !OUTCOMES.has(event.outcome)) return;
    const safe: SkarDiagnosticEvent = {
      at: clock(), kind: event.kind, outcome: event.outcome, ...safeTiming({ ...event }), ...safeSpeechConfidence({ ...event }), ...safeAssistantIssue({ ...event }),
      ...(event.requestId && SAFE_ID.test(event.requestId) ? { requestId: event.requestId } : {}),
      ...(event.correlationId && SAFE_ID.test(event.correlationId) ? { correlationId: event.correlationId } : {}),
      ...(event.code && CODES.has(event.code) ? { code: event.code } : {}),
    };
    const journal = load();
    const sequence = journal.through + 1;
    storage.setItem(scoped.events, JSON.stringify({ epoch: journal.epoch, through: sequence, events: [...journal.events, { ...safe, sequence }].slice(-SKAR_DIAGNOSTIC_MAX_EVENTS) }));
  };
  const clear = () => storage.removeItem(scoped.events);
  return { enabled, setEnabled, read, snapshot, record, clear };
}

export function recordSkarDiagnostic(accountId: string | undefined, event: Omit<SkarDiagnosticEvent, "at">) {
  if (typeof window === "undefined" || !accountId) return;
  try { createSkarDiagnostics(window.localStorage, accountId).record(event); } catch { /* Diagnostics must never affect assistant behavior. */ }
}
