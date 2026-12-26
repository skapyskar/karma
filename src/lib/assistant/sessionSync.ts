export interface SyncedAssistantMessage {
  role: "user" | "assistant";
  text: string;
  requestId?: string;
  issue?: string;
  workflowId?: string;
  workflowStatus?: string;
  outcomeUnknown?: boolean;
  approvals?: Array<{ approvalId: string; changes: Array<{ kind: string; title: string; input?: Record<string, unknown>; count?: number }>; applied?: boolean; stale?: boolean }>;
  routineDraft?: { name: string; steps: Array<{ capabilityId: string; input: Record<string, unknown> }>; preview: Array<{ order: number; description: string; risk: string; policy: string; input: Record<string, unknown> }>; saved?: boolean; cancelled?: boolean };
  routineRun?: { id: string; name: string; version: number; preview: Array<{ order: number; description: string; risk: string; policy: string; input: Record<string, unknown> }>; requestId?: string; runId?: string; status?: string; error?: string };
}

export interface SyncedAssistantSession {
  id: string;
  starred: boolean;
  updatedAt: string;
  messages: SyncedAssistantMessage[];
}

export const ASSISTANT_SESSION_MAX_COUNT = 100;
export const ASSISTANT_SESSION_MAX_MESSAGES = 200;
export const ASSISTANT_SESSION_MAX_BYTES = 900_000;

function validRoutineDraft(value: unknown): value is NonNullable<SyncedAssistantMessage["routineDraft"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  if (typeof draft.name !== "string" || draft.name.length < 2 || draft.name.length > 50 || !Array.isArray(draft.steps) ||
      draft.steps.length < 1 || draft.steps.length > 8 || !Array.isArray(draft.preview) || draft.preview.length !== draft.steps.length ||
      (draft.saved !== undefined && typeof draft.saved !== "boolean") || (draft.cancelled !== undefined && typeof draft.cancelled !== "boolean")) return false;
  const safeRecord = (item: unknown) => !!item && typeof item === "object" && !Array.isArray(item) &&
    !!(item as Record<string, unknown>).input && typeof (item as Record<string, unknown>).input === "object" && !Array.isArray((item as Record<string, unknown>).input);
  return draft.steps.every(step => safeRecord(step) && typeof (step as Record<string, unknown>).capabilityId === "string") &&
    draft.preview.every((step, index) => safeRecord(step) && Number((step as Record<string, unknown>).order) === index + 1 &&
      typeof (step as Record<string, unknown>).description === "string" && typeof (step as Record<string, unknown>).risk === "string" &&
      typeof (step as Record<string, unknown>).policy === "string");
}

function validRoutineRun(value: unknown): value is NonNullable<SyncedAssistantMessage["routineRun"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const run = value as Record<string, unknown>;
  return typeof run.id === "string" && run.id.length <= 100 && typeof run.name === "string" && run.name.length <= 50 &&
    Number.isSafeInteger(run.version) && (run.version as number) > 0 && Array.isArray(run.preview) && run.preview.length <= 8 &&
    run.preview.every((step, index) => !!step && typeof step === "object" && !Array.isArray(step) &&
      Number((step as Record<string, unknown>).order) === index + 1 && typeof (step as Record<string, unknown>).description === "string" &&
      typeof (step as Record<string, unknown>).risk === "string" && typeof (step as Record<string, unknown>).policy === "string" &&
      !!(step as Record<string, unknown>).input && typeof (step as Record<string, unknown>).input === "object" && !Array.isArray((step as Record<string, unknown>).input)) &&
    (run.requestId === undefined || typeof run.requestId === "string" && run.requestId.length <= 100) &&
    (run.runId === undefined || typeof run.runId === "string" && run.runId.length <= 100) &&
    (run.status === undefined || typeof run.status === "string" && run.status.length <= 40) &&
    (run.error === undefined || typeof run.error === "string" && run.error.length <= 500);
}

function validApprovals(value: unknown): value is NonNullable<SyncedAssistantMessage["approvals"]> {
  return Array.isArray(value) && value.length <= 20 && value.every(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const approval = item as Record<string, unknown>;
    return typeof approval.approvalId === "string" && approval.approvalId.length <= 100 && Array.isArray(approval.changes) &&
      approval.changes.length <= 30 && approval.changes.every(change => !!change && typeof change === "object" && !Array.isArray(change) &&
        typeof (change as Record<string, unknown>).kind === "string" && typeof (change as Record<string, unknown>).title === "string" &&
        ((change as Record<string, unknown>).input === undefined || !!(change as Record<string, unknown>).input &&
          typeof (change as Record<string, unknown>).input === "object" && !Array.isArray((change as Record<string, unknown>).input)) &&
        ((change as Record<string, unknown>).count === undefined || Number.isSafeInteger((change as Record<string, unknown>).count))) &&
      (approval.applied === undefined || typeof approval.applied === "boolean") &&
      (approval.stale === undefined || typeof approval.stale === "boolean");
  });
}

export function normalizeAssistantSessions(value: unknown): { sessions: SyncedAssistantSession[]; error?: string } {
  if (!Array.isArray(value) || value.length > ASSISTANT_SESSION_MAX_COUNT) {
    return { sessions: [], error: `Send up to ${ASSISTANT_SESSION_MAX_COUNT} saved sessions at a time.` };
  }
  const sessions: SyncedAssistantSession[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { sessions: [], error: "A saved session is malformed." };
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(row.id) || ids.has(row.id) ||
      typeof row.starred !== "boolean" || typeof row.updatedAt !== "string" || !Number.isFinite(Date.parse(row.updatedAt)) ||
      !Array.isArray(row.messages) || row.messages.length > ASSISTANT_SESSION_MAX_MESSAGES) {
      return { sessions: [], error: "A saved session is malformed or exceeds its limits." };
    }
    ids.add(row.id);
    const messages: SyncedAssistantMessage[] = [];
    for (const candidate of row.messages) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return { sessions: [], error: "A chat message is malformed." };
      const message = candidate as Record<string, unknown>;
      if ((message.role !== "user" && message.role !== "assistant") || typeof message.text !== "string" || message.text.length > 5000) {
        return { sessions: [], error: "A chat message exceeds its limits." };
      }
      if (/(?:sk-or-v1-|sk-)[A-Za-z0-9_-]{12,}\b|\b(?:password|api[- ]?key|secret|access token)\s*[:=]\s*\S+/i.test(message.text)) {
        return { sessions: [], error: "A chat appears to contain a credential. Remove it before syncing this conversation." };
      }
      messages.push({
        role: message.role,
        text: message.text,
        ...(typeof message.requestId === "string" && message.requestId.length <= 100 ? { requestId: message.requestId } : {}),
        ...(typeof message.issue === "string" && message.issue.length <= 100 ? { issue: message.issue } : {}),
        ...(typeof message.workflowId === "string" && message.workflowId.length <= 100 ? { workflowId: message.workflowId } : {}),
        ...(typeof message.workflowStatus === "string" && message.workflowStatus.length <= 50 ? { workflowStatus: message.workflowStatus } : {}),
        ...(typeof message.outcomeUnknown === "boolean" ? { outcomeUnknown: message.outcomeUnknown } : {}),
        ...(validApprovals(message.approvals) ? { approvals: message.approvals } : {}),
        ...(validRoutineDraft(message.routineDraft) ? { routineDraft: message.routineDraft } : {}),
        ...(validRoutineRun(message.routineRun) ? { routineRun: message.routineRun } : {}),
      });
    }
    sessions.push({ id: row.id, starred: row.starred, updatedAt: new Date(row.updatedAt).toISOString(), messages });
  }
  if (new TextEncoder().encode(JSON.stringify(sessions)).byteLength > ASSISTANT_SESSION_MAX_BYTES) {
    return { sessions: [], error: "The saved chats are too large to sync in one request." };
  }
  return { sessions };
}

/** Resolve edits by newest timestamp without silently deleting older chats. */
export function mergeAssistantSessions(...lists: SyncedAssistantSession[][]): SyncedAssistantSession[] {
  const merged = new Map<string, SyncedAssistantSession>();
  for (const list of lists) for (const session of list) {
    const previous = merged.get(session.id);
    if (!previous || Date.parse(session.updatedAt) >= Date.parse(previous.updatedAt)) merged.set(session.id, session);
  }
  const all = [...merged.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return all;
}
