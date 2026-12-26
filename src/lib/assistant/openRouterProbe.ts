const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const PROBE_TOOL = {
  type: "function",
  function: {
    name: "skar_probe",
    description: "A harmless capability check. Never performs an application action.",
    strict: true,
    parameters: {
      type: "object",
      properties: { accepted: { type: "boolean" }, nonce: { type: "string", enum: ["skar-probe-v1"] } },
      required: ["accepted", "nonce"],
      additionalProperties: false,
    },
  },
} as const;
const MAX_STREAM_BYTES = 48 * 1024;

type ProbeCheck = { supported: boolean | null; code?: string };
export type OpenRouterProbeResult = {
  model: string;
  checkedAt: string;
  checks: {
    plainChat: ProbeCheck;
    strictToolCall: ProbeCheck;
    toolResultRoundTrip: ProbeCheck;
    streaming: ProbeCheck;
  };
};

function failureCode(status: number) {
  if (status === 401 || status === 403) return "provider_rejected_key";
  if (status === 402) return "provider_credit_limit";
  if (status === 404) return "model_or_endpoint_unavailable";
  if (status === 429) return "provider_rate_limited";
  return status >= 500 ? "provider_unavailable" : "probe_request_rejected";
}

async function postProbe(fetchImpl: typeof fetch, apiKey: string, model: string, body: Record<string, unknown>) {
  return fetchImpl(OPENROUTER_CHAT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 32, temperature: 0, ...body }),
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
    cache: "no-store",
  });
}

async function readCompletion(response: Response) {
  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object") return null;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return null;
  const message = (choices[0] as { message?: unknown }).message;
  return message && typeof message === "object" ? message as Record<string, unknown> : null;
}

function errorResult(result: OpenRouterProbeResult, key: keyof OpenRouterProbeResult["checks"], code: string) {
  result.checks[key] = { supported: false, code };
}

export async function probeOpenRouterModel(input: {
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
}): Promise<OpenRouterProbeResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const result: OpenRouterProbeResult = {
    model: input.model,
    checkedAt: new Date().toISOString(),
    checks: {
      plainChat: { supported: null }, strictToolCall: { supported: null },
      toolResultRoundTrip: { supported: null }, streaming: { supported: null },
    },
  };

  let response: Response;
  try {
    response = await postProbe(fetchImpl, input.apiKey, input.model, {
      messages: [{ role: "user", content: "Reply with the exact text SKAR_PLAIN_OK" }],
    });
  } catch {
    errorResult(result, "plainChat", "network_or_timeout");
    return result;
  }
  if (!response.ok) {
    errorResult(result, "plainChat", failureCode(response.status));
    return result;
  }
  const plain = await readCompletion(response);
  result.checks.plainChat = { supported: typeof plain?.content === "string" && plain.content.trim().length > 0 };
  if (!result.checks.plainChat.supported) {
    errorResult(result, "plainChat", "empty_or_malformed_response");
    return result;
  }

  let toolMessage: Record<string, unknown> | null = null;
  try {
    response = await postProbe(fetchImpl, input.apiKey, input.model, {
      messages: [{ role: "user", content: "Call skar_probe exactly once with accepted=true and nonce=skar-probe-v1." }],
      tools: [PROBE_TOOL],
      tool_choice: { type: "function", function: { name: "skar_probe" } },
      parallel_tool_calls: false,
    });
  } catch {
    errorResult(result, "strictToolCall", "network_or_timeout");
    result.checks.toolResultRoundTrip = { supported: null };
    result.checks.streaming = { supported: null };
    return result;
  }
  if (!response.ok) {
    errorResult(result, "strictToolCall", failureCode(response.status));
    result.checks.toolResultRoundTrip = { supported: null };
    result.checks.streaming = { supported: null };
    return result;
  }
  toolMessage = await readCompletion(response);
  const calls = Array.isArray(toolMessage?.tool_calls) ? toolMessage.tool_calls : [];
  const firstCall = calls[0] && typeof calls[0] === "object" ? calls[0] as Record<string, unknown> : null;
  const functionCall = firstCall?.function && typeof firstCall.function === "object"
    ? firstCall.function as Record<string, unknown> : null;
  let toolArguments: unknown = null;
  try { toolArguments = JSON.parse(String(functionCall?.arguments ?? "")); } catch { /* malformed model arguments */ }
  const validArgs = toolArguments && typeof toolArguments === "object" && !Array.isArray(toolArguments) &&
    (toolArguments as Record<string, unknown>).accepted === true && (toolArguments as Record<string, unknown>).nonce === "skar-probe-v1" &&
    Object.keys(toolArguments as Record<string, unknown>).length === 2;
  const validCall = calls.length === 1 && functionCall?.name === "skar_probe" && validArgs &&
    typeof firstCall?.id === "string" && firstCall.id.length <= 128;
  result.checks.strictToolCall = { supported: Boolean(validCall), ...(!validCall ? { code: "strict_tool_call_not_honored" } : {}) };
  if (!validCall) {
    result.checks.toolResultRoundTrip = { supported: null };
    result.checks.streaming = { supported: null };
    return result;
  }

  try {
    response = await postProbe(fetchImpl, input.apiKey, input.model, {
      tools: [PROBE_TOOL],
      messages: [
        { role: "user", content: "Run the harmless capability probe." },
        { role: "assistant", tool_calls: calls },
        { role: "tool", tool_call_id: firstCall!.id, name: "skar_probe", content: "SKAR_TOOL_RESULT_OK" },
        { role: "user", content: "Repeat the exact result token returned by the probe." },
      ],
    });
    if (!response.ok) errorResult(result, "toolResultRoundTrip", failureCode(response.status));
    else {
      const followup = await readCompletion(response);
      result.checks.toolResultRoundTrip = { supported: typeof followup?.content === "string" && followup.content.trim() === "SKAR_TOOL_RESULT_OK",
        ...(!(typeof followup?.content === "string" && followup.content.trim() === "SKAR_TOOL_RESULT_OK") ? { code: "tool_result_not_followed" } : {}) };
    }
  } catch {
    errorResult(result, "toolResultRoundTrip", "network_or_timeout");
  }

  try {
    response = await postProbe(fetchImpl, input.apiKey, input.model, {
      stream: true,
      messages: [{ role: "user", content: "Reply with the exact text SKAR_STREAM_OK" }],
    });
    if (!response.ok || !response.body) {
      errorResult(result, "streaming", response.ok ? "stream_body_missing" : failureCode(response.status));
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      let buffer = "";
      let sawEvent = false;
      let sawContent = false;
      let done = false;
      while (!done) {
        const { value, done: ended } = await reader.read();
        done = ended;
        if (!value) continue;
        bytes += value.byteLength;
        if (bytes > MAX_STREAM_BYTES) {
          await reader.cancel();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          sawEvent = true;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const event = JSON.parse(data) as { choices?: Array<{ delta?: { content?: unknown } }> };
            if (typeof event.choices?.[0]?.delta?.content === "string") sawContent = true;
          } catch { /* Ignore non-JSON SSE metadata, but do not count it as generated content. */ }
        }
      }
      result.checks.streaming = { supported: sawEvent && sawContent, ...(!(sawEvent && sawContent) ? { code: "stream_events_missing" } : {}) };
    }
  } catch {
    errorResult(result, "streaming", "network_or_timeout");
  }
  return result;
}
