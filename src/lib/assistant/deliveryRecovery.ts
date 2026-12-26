import { jsonObject } from "./providerReply";

const TERMINAL = new Set(["COMPLETED", "COMMITTED", "FAILED", "CANCELLED", "PARTIALLY_COMMITTED", "AWAITING_APPROVAL", "WAITING_DEVICE", "CONFLICT", "COMPENSATED", "UNDO_CONFLICT"]);
export type DeliveryStatus = { workflowId: string; status: string; issue: string | null };

/** Only reads an existing account-scoped request; never submits or replays a turn.
 * A missing row or interrupted lookup is not proof that an action did not run. */
export async function recoverAssistantDelivery(userId: string, requestId: string, options: {
  request?: typeof fetch;
  stillCurrent?: () => boolean;
  signal?: AbortSignal;
  delays?: readonly number[];
} = {}): Promise<DeliveryStatus | null> {
  const signal = options.signal ?? AbortSignal.timeout(12_000);
  let last: DeliveryStatus | null = null;
  for (const delay of options.delays ?? [0, 1_500, 3_000]) {
    if (signal.aborted || options.stillCurrent?.() === false) return null;
    if (delay > 0) {
      await new Promise<void>(resolve => {
        const stop = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); resolve(); };
        const timer = setTimeout(stop, delay);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
      });
    }
    if (signal.aborted || options.stillCurrent?.() === false) return null;
    try {
      const response = await (options.request ?? fetch)(`/api/assistant/workflow?requestId=${encodeURIComponent(requestId)}&view=delivery`, {
        headers: { "X-Karma-Account": userId }, cache: "no-store", signal,
      });
      if (options.stillCurrent?.() === false) return null;
      if (response.status === 401 || response.status === 403 || response.status === 429) return null;
      if (!response.ok) continue;
      const data = jsonObject(await response.json().catch(() => null));
      if (options.stillCurrent?.() === false) return null;
      if (typeof data?.workflowId !== "string" || typeof data.status !== "string") continue;
      last = { workflowId: data.workflowId, status: data.status, issue: typeof data.issue === "string" ? data.issue : null };
      if (TERMINAL.has(last.status)) return last;
    } catch { if (signal.aborted) break; }
  }
  return options.stillCurrent?.() === false ? null : last;
}

export function describeAssistantDelivery(status: DeliveryStatus | null) {
  switch (status?.status) {
    case "COMPLETED": return { text: "The server completed this request, but its reply did not reach this device. The exact answer was not saved in the workflow ledger. You can repeat a read-only question if needed.", uncertain: false };
    case "COMMITTED": return { text: "The server confirmed the action completed. Its original reply was lost in transit. Check the saved action status instead of sending the action again.", uncertain: false };
    case "FAILED": return { text: status.issue === "provider-timeout" ? "The AI provider reached its time limit. The server recorded a failure; review the action status before retrying." : "The server recorded a failed request. Check its saved action status before retrying.", uncertain: false };
    case "CANCELLED": return { text: "The saved workflow confirms it was cancelled. Check saved action status for any earlier effects.", uncertain: false };
    case "AWAITING_APPROVAL": return { text: "The server saved a plan awaiting approval. Check action status to recover the proposal; nothing will be approved automatically.", uncertain: false };
    case "WAITING_DEVICE": return { text: "The workflow is waiting for a device action. Check its status before retrying; the uncertain device action will not be replayed automatically.", uncertain: true };
    case "PARTIALLY_COMMITTED": return { text: "The server reports a partial commit. Some steps may already have changed your data; review saved action status before retrying.", uncertain: true };
    case "CONFLICT": return { text: "The server recorded a conflict. Review saved action status before retrying.", uncertain: true };
    default: return { text: "Could not reach online AI or confirm this request. It may still execute; check the saved action status before retrying.", uncertain: true };
  }
}
