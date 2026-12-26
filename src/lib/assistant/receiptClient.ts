import { jsonObject } from "./providerReply";

interface ActionReceipt {
  tool: string; title: string | null; taskId: string | null; savedAt: string;
  changes?: Array<{ title: string | null; kind: string | null; fields: Array<{ field: string; value: unknown }> }>;
}

export async function fetchActionReceipt(userId: string, requestId: string, request: typeof fetch = fetch, signal?: AbortSignal): Promise<ActionReceipt[] | null> {
  try {
    const response = await request(`/api/assistant/receipt?requestId=${encodeURIComponent(requestId)}`, {
      headers: { "X-Karma-Account": userId }, cache: "no-store", signal,
    });
    if (!response.ok) return null;
    const data = jsonObject(await response.json().catch(() => null));
    if (!Array.isArray(data?.actions)) return null;
    return data.actions.flatMap(value => {
      const action = jsonObject(value);
      return typeof action?.tool === "string" && typeof action.savedAt === "string" ? [{
        tool: action.tool,
        title: typeof action.title === "string" ? action.title : null,
        taskId: typeof action.taskId === "string" ? action.taskId : null,
        savedAt: action.savedAt,
        changes: Array.isArray(action.changes) ? action.changes.flatMap(value => {
          const change = jsonObject(value);
          return change && Array.isArray(change.fields) ? [{ title: typeof change.title === "string" ? change.title : null,
            kind: typeof change.kind === "string" ? change.kind : null,
            fields: change.fields.flatMap(fieldValue => {
              const field = jsonObject(fieldValue);
              return field && typeof field.field === "string" && Object.hasOwn(field, "value")
                ? [{ field: field.field, value: field.value }] : [];
            }) }] : [];
        }) : [],
      }] : [];
    });
  } catch { return null; }
}

export async function fetchAssistantWorkflow(userId: string, requestId: string, request: typeof fetch = fetch, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  try {
    const response = await request(`/api/assistant/workflow?requestId=${encodeURIComponent(requestId)}`, {
      headers: { "X-Karma-Account": userId }, cache: "no-store", signal,
    });
    const value = jsonObject(await response.json().catch(() => null));
    return response.ok ? value ?? null : null;
  } catch { return null; }
}
