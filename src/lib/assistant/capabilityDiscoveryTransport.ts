import { DISCOVERY_DOMAINS, discoverCapabilitySelection } from "./capabilityDiscovery";
import type { AssistantContextDomain } from "./contextPolicy";
import { jsonObject, readCompletion, readStrictPlannerDecision } from "./providerReply";

import { SARVAM_DEFAULT_MODEL } from "./sarvamConfig";

export const DISCOVERY_TIMEOUT_MS = 8_000;
const MAX_DISCOVERY_RESPONSE_BYTES = 32_768;
export type DiscoveryProvider = { provider: "openrouter" | "sarvam"; apiKey: string; model: string; endpoint: string };
type Request = (url: string, init: RequestInit, timeout: number, signal?: AbortSignal) => Promise<Response | null>;
type AllowedAction = { id: string; description: string };

/** The short classifier's wire contract is derived from the same domain and
 * action allowlists as the local validator. It never contains tool schemas,
 * authority, a plan, account data, or executable arguments. */
function discoveryResponseFormat(allowedActions: readonly AllowedAction[]) {
  const actionIds = [...new Set(allowedActions.map(action => action.id))];
  return { type: "json_schema", json_schema: { name: "karma_capability_discovery", strict: true,
    schema: { type: "object", additionalProperties: false, required: actionIds.length ? ["domains", "actions"] : ["domains"],
      properties: {
        domains: { type: "array", maxItems: DISCOVERY_DOMAINS.length, items: { type: "string", enum: [...DISCOVERY_DOMAINS] } },
        ...(actionIds.length && { actions: { type: "array", maxItems: actionIds.length, items: {
          type: "object", additionalProperties: false, required: ["id", "targets"], properties: {
            id: { type: "string", enum: actionIds },
            targets: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 120 } },
          },
        } } }),
      },
    },
  } };
}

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
}): Promise<{ domains: AssistantContextDomain[]; actionIds: string[]; actionTargets: Record<string, string[]>; discoveryUnavailable?: true }> {
  const { config, request, message, baseline, allowedActions, signal, deadline } = input;
  const strictDiscovery = config.provider === "sarvam" && config.model === SARVAM_DEFAULT_MODEL;
  const remaining = Math.min(DISCOVERY_TIMEOUT_MS, deadline - Date.now());
  if (remaining <= 0 || signal?.aborted) return { domains: [...baseline], actionIds: [], actionTargets: {},
    ...(strictDiscovery && { discoveryUnavailable: true as const }) };
  const timeout = AbortSignal.timeout(remaining);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let validated = false;
  const selection = await discoverCapabilitySelection({ message, baseline, allowedActions, signal: bounded,
    onValidated: () => { validated = true; }, classify: async (instruction, quotedRequest) => {
    const sarvam = config.provider === "sarvam";
    const response = await request(config.endpoint, {
      method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", ...(sarvam
        ? { "api-subscription-key": config.apiKey } : { Authorization: `Bearer ${config.apiKey}` }) },
      body: JSON.stringify({ model: config.model, stream: false, max_tokens: 1536,
        // 105B thinking consumes the completion budget even when no
        // classifier text is returned. This bounded classifier needs only
        // schema-constrained labels. Explicitly disable reasoning per provider.
        ...(strictDiscovery ? { reasoning_effort: null, temperature: 0.1, response_format: discoveryResponseFormat(allowedActions) }
          : sarvam ? { reasoning_effort: "low" } : {}), messages: [
          { role: "system", content: instruction }, { role: "user", content: quotedRequest },
        ] }),
    }, remaining, bounded);
    if (!response?.ok || bounded.aborted) return null;
    const value = await boundedCompletion(response, bounded);
    const envelope = jsonObject(value);
    if (strictDiscovery) {
      if (bounded.aborted || (envelope && Object.hasOwn(envelope, "model") && envelope.model !== config.model)) return null;
      const decision = readStrictPlannerDecision(value);
      const expectedKeys = allowedActions.length ? "actions,domains" : "domains";
      if (!decision || Object.keys(decision).sort().join(",") !== expectedKeys) return null;
      // Preserve the existing literal-title grounding and domain/action checks.
      return JSON.stringify(decision);
    }
    if (!Array.isArray(envelope?.choices) || envelope.choices.length !== 1) return null;
    const result = readCompletion(value);
    if (bounded.aborted || result.hasError || result.refusal || result.malformed || result.calls.length ||
        (result.reason && result.reason !== "stop")) return null;
    return result.content;
  } });
  // A legitimate empty classification is different from invalid/truncated
  // transport. Keep existing deterministic baseline capabilities but surface
  // the failure to callers that lack any independently selected operations.
  return { ...selection, ...(strictDiscovery && !validated && { discoveryUnavailable: true as const }) };
}

export async function discoverProviderDomains(input: Omit<Parameters<typeof discoverProviderSelection>[0], "allowedActions">): Promise<AssistantContextDomain[]> {
  return (await discoverProviderSelection({ ...input, allowedActions: [] })).domains;
}
