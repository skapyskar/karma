type JsonObject = Record<string, unknown>;

export function jsonObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function safeProviderValue(value: unknown, ancestors = new Set<object>(), depth = 0): boolean {
  if (depth > 16) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object") return true;
  if (ancestors.has(value)) return false;
  if (Array.isArray(value)) {
    if (value.length > 500) return false;
    ancestors.add(value);
    const safe = value.every(item => safeProviderValue(item, ancestors, depth + 1));
    ancestors.delete(value);
    return safe;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const entries = Object.entries(value);
  if (entries.length > 500 || entries.some(([key]) => ["__proto__", "prototype", "constructor"].includes(key))) return false;
  ancestors.add(value);
  const safe = entries.every(([, item]) => safeProviderValue(item, ancestors, depth + 1));
  ancestors.delete(value);
  return safe;
}

export function readToolArguments(value: unknown) {
  if (value == null || value === "") return undefined;
  try {
    const args = jsonObject(typeof value === "string" ? JSON.parse(value) : value);
    return args && safeProviderValue(args) ? args : undefined;
  } catch { return undefined; }
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown) => typeof value === "string" ? value : "";

export function readCompletion(json: unknown) {
  const body = jsonObject(json);
  const first = jsonObject(list(body?.choices)[0]);
  const message = jsonObject(first?.message);
  const error = jsonObject(body?.error) ?? jsonObject(first?.error);
  const content = typeof message?.content === "string" ? message.content :
    list(message?.content).map(part => {
      const value = jsonObject(part);
      return value?.type === "text" || value?.type === "output_text" ? string(value.text) : "";
    }).join("");
  const records = list(message?.tool_calls);
  const legacy = jsonObject(message?.function_call);
  const calls = records.length ? records.map(jsonObject) : legacy ? [{ function: legacy }] : [];
  const malformedEnvelope = (message?.tool_calls != null && !Array.isArray(message.tool_calls)) ||
    (message?.function_call != null && !legacy) || (records.length > 0 && !!legacy);
  const parsed = calls.map((call, index) => {
    const payload = jsonObject(call?.function);
    const name = string(payload?.name);
    const args = readToolArguments(payload?.arguments);
    const explicitId = call?.id;
    const validId = explicitId === undefined || (typeof explicitId === "string" && /^[!-~]{1,256}$/.test(explicitId));
    const id = typeof explicitId === "string" && explicitId.length > 0 ? explicitId : `karma_call_${index}`;
    const validType = call?.type === undefined || call.type === "function";
    return validType && validId && /^[a-zA-Z0-9_-]{1,64}$/.test(name) && args ? { id, name, args } : undefined;
  });
  const malformed = malformedEnvelope || calls.length > 8 || parsed.some(call => !call) ||
    new Set(parsed.map(call => call?.id)).size !== parsed.length;
  return {
    content: content.trim(),
    refusal: string(message?.refusal),
    reason: string(first?.finish_reason),
    errorCode: typeof error?.code === "string" || typeof error?.code === "number" ? error.code : undefined,
    hasError: !!error || first?.finish_reason === "error",
    malformed,
    calls: malformed ? [] : parsed.filter(call => call !== undefined),
    reasoningDetails: list(message?.reasoning_details),
  };
}

/** Strict Sarvam V2 wire mode. No generic text or native tool-call fallback. */
export function readStrictPlannerDecision(json: unknown): JsonObject | undefined {
  const body = jsonObject(json);
  if (!body || body.error != null || !Array.isArray(body.choices) || body.choices.length !== 1) return undefined;
  const choice = jsonObject(body.choices[0]);
  const message = jsonObject(choice?.message);
  if (!choice || choice.error != null || choice.finish_reason !== "stop" || !message ||
      (message.role !== undefined && message.role !== "assistant") ||
      typeof message.content !== "string" || message.refusal ||
      (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) ||
      message.function_call != null) return undefined;
  return readToolArguments(message.content);
}

export function readGeminiCompletion(json: unknown) {
  const body = jsonObject(json);
  const candidates = list(body?.candidates);
  const candidate = jsonObject(candidates[0]);
  const content = jsonObject(candidate?.content);
  const rawParts = content?.parts;
  const parts = list(rawParts);
  const reason = string(candidate?.finishReason);
  const safetyReasons = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"]);
  const finishReasons = new Set(["STOP", "MAX_TOKENS", ...safetyReasons]);
  const refusal = safetyReasons.has(reason) || !!jsonObject(body?.promptFeedback)?.blockReason;
  let malformed = candidates.length !== 1 || !candidate || !content || !Array.isArray(rawParts) ||
    (content.role !== undefined && content.role !== "model") ||
    (candidate?.finishReason !== undefined && !finishReasons.has(reason));
  const calls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
  const callIds = new Set<string>();
  let text = "";

  for (const item of parts) {
    const part = jsonObject(item);
    if (!part) {
      malformed = true;
      continue;
    }
    if (part.functionCall !== undefined) {
      const call = jsonObject(part.functionCall);
      const args = call && jsonObject(call.args);
      const id = call?.id;
      if (!call || typeof call.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(call.name) || !args ||
          part.thought === true || part.text !== undefined ||
          (id !== undefined && (typeof id !== "string" || !/^[!-~]{1,256}$/.test(id) || callIds.has(id)))) {
        malformed = true;
        continue;
      }
      if (typeof id === "string") callIds.add(id);
      calls.push({ ...(typeof id === "string" && { id }), name: call.name, args });
      continue;
    }
    if (typeof part.text === "string") {
      if (part.thought !== true) text += part.text;
      continue;
    }
    malformed = true;
  }

  const error = jsonObject(body?.error) ?? jsonObject(candidate?.error);
  const hasError = !!error;
  const reasonText = reason === "MAX_TOKENS" ? "length" : reason;
  return {
    content: text.trim(),
    refusal,
    reason: reasonText,
    errorCode: typeof error?.code === "string" || typeof error?.code === "number" ? error.code : undefined,
    hasError,
    malformed,
    calls: malformed || hasError || refusal || reasonText === "length" ? [] : calls,
    parts,
  };
}


/** Recognize short Focus success claims, including JSON-wrapped
 * model replies. Classification is never proof of execution. */
export function isBareFocusSuccessClaim(text: string): boolean {
  let value = text.trim();

  if (value.startsWith("{")) {
    try {
      const wrapper = jsonObject(JSON.parse(value));
      if (wrapper &&
          Object.keys(wrapper).length === 1 &&
          typeof wrapper.content === "string") {
        value = wrapper.content.trim();
      }
    } catch {
      // Preserve malformed or ordinary text for normal handling.
    }
  }

  return /^(?:paused|resumed|stopped|started|cancelled|canceled)\s+(?:(?:the|your|a|my)\s+)?(?:\d{1,3}[- ]minutes?\s+)?focus(?:\s+(?:timer|session))?\b/i.test(value);
}
