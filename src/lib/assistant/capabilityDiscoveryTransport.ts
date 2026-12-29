import { discoverCapabilitySelection } from "./capabilityDiscovery";
import type { AssistantContextDomain } from "./contextPolicy";
import { jsonObject, readCompletion } from "./providerReply";

export const DISCOVERY_TIMEOUT_MS = 8_000;
const MAX_DISCOVERY_RESPONSE_BYTES = 32_768;
export type DiscoveryProvider = { provider: "openrouter" | "sarvam"; apiKey: string; model: string; endpoint: string };
type Request = (url: string, init: RequestInit, timeout: number, signal?: AbortSignal) => Promise<Response | null>;
type AllowedAction = { id: string; description: string };

/** Bound the response even when a provider ignores max_tokens. The request signal
 * remains active through body consumption; no retries or secondary provider. */
async function boundedCompletion(response: Response, signal: AbortSignal): Promise<unknown> {
  const size = Number(response.headers.get("content-length"));
  if (size > MAX_DISCOVERY_RESPONSE_BYTES || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let count = 0, body = "", finished = false;
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal.aborted) return null;
    while (!signal.aborted) {
      const part = await reader.read();
      if (part.done) { finished = true; break; }
      count += part.value.byteLength;
      if (count > MAX_DISCOVERY_RESPONSE_BYTES) return null;
      body += decoder.decode(part.value, { stream: true });
    }
    if (!finished || signal.aborted) return null;
    return JSON.parse(body + decoder.decode());
  } catch { return null; }
  finally {
    signal.removeEventListener("abort", onAbort);
    if (!finished) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Only the current user request and static classifier instruction are sent.
 * No scene, account ID, history, saved preferences, attachments or tool schemas. */
export async function discoverProviderSelection(input: {
  config: DiscoveryProvider;
  message: string;
  baseline: readonly AssistantContextDomain[];
  allowedActions: readonly AllowedAction[];
  request: Request;
  signal?: AbortSignal;
  deadline: number;
}): Promise<{ domains: AssistantContextDomain[]; actionIds: string[]; actionTargets: Record<string, string[]> }> {
  const { config, request, message, baseline, allowedActions, signal, deadline } = input;
  const remaining = Math.min(DISCOVERY_TIMEOUT_MS, deadline - Date.now());
  if (remaining <= 0 || signal?.aborted) return { domains: [...baseline], actionIds: [], actionTargets: {} };
  const timeout = AbortSignal.timeout(remaining);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return discoverCapabilitySelection({ message, baseline, allowedActions, signal: bounded, classify: async (instruction, quotedRequest) => {
    const sarvam = config.provider === "sarvam";
    const response = await request(config.endpoint, {
      method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", ...(sarvam
        ? { "api-subscription-key": config.apiKey } : { Authorization: `Bearer ${config.apiKey}` }) },
      body: JSON.stringify({ model: config.model, stream: false, max_tokens: 1536,
        ...(sarvam && { reasoning_effort: "low" }), messages: [
          { role: "system", content: instruction }, { role: "user", content: quotedRequest },
        ] }),
    }, remaining, bounded);
    if (!response?.ok || bounded.aborted) return null;
    const value = await boundedCompletion(response, bounded);
    const envelope = jsonObject(value);
    if (!Array.isArray(envelope?.choices) || envelope.choices.length !== 1) return null;
    const result = readCompletion(value);
    if (bounded.aborted || result.hasError || result.refusal || result.malformed || result.calls.length ||
        (result.reason && result.reason !== "stop")) return null;
    return result.content;
  } });
}

export async function discoverProviderDomains(input: Omit<Parameters<typeof discoverProviderSelection>[0], "allowedActions">): Promise<AssistantContextDomain[]> {
  return (await discoverProviderSelection({ ...input, allowedActions: [] })).domains;
}
