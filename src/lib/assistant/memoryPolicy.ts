export const ASSISTANT_MEMORY_MAX_ITEMS = 30;
export const ASSISTANT_MEMORY_MAX_LENGTH = 500;

// Preferences should never be used as a place to keep credentials or financial identifiers.
const SENSITIVE_VALUE_PATTERNS = [
  /\b(?:password|passcode|api\s?key|secret|access\s?token|refresh\s?token)\s*(?:is|:|=)?\s*\S+/i,
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bsk-or-[A-Za-z0-9_-]{12,}\b/i,
  /\b\d{13,19}\b/,
];

export function validateAssistantMemory(value: unknown): { valid: true; content: string } | { valid: false; error: string } {
  if (typeof value !== "string") return { valid: false, error: "Enter a preference to remember." };
  const content = value.trim().replace(/\s+/g, " ");
  if (!content) return { valid: false, error: "Enter a preference to remember." };
  if (content.length > ASSISTANT_MEMORY_MAX_LENGTH) return { valid: false, error: `Preferences must be ${ASSISTANT_MEMORY_MAX_LENGTH} characters or fewer.` };
  if (SENSITIVE_VALUE_PATTERNS.some(pattern => pattern.test(content))) {
    return { valid: false, error: "Skar memory is for preferences, not passwords, API keys, tokens, or payment numbers." };
  }
  return { valid: true, content };
}

export function explicitPreferenceFromUtterance(value: string): string | null {
  const match = value.trim().match(/^(?:skar[, ]+)?remember(?: that)? (?:i prefer|i like|i want)\s+(.{1,500})[.!?]?$/i);
  if (!match) return null;
  const validated = validateAssistantMemory(match[1]);
  return validated.valid ? `I ${/\bi like\b/i.test(value) ? "like" : /\bi want\b/i.test(value) ? "want" : "prefer"} ${validated.content}` : null;
}

export function memoryForOnlineContext<T extends { content: string; scope: string }>(items: T[], domains: string[], enabled: boolean): T[] {
  if (!enabled) return [];
  const hasRelevantContext = domains.some(domain => ["tasks", "schedule", "productivity"].includes(domain));
  return items.filter(item => item.scope === "communication" || (hasRelevantContext && (item.scope === "general" ||
    (item.scope === "schedule" && domains.includes("schedule")) ||
    (item.scope === "focus" && domains.includes("tasks")))))
    .slice(0, 10);
}


export type PreferenceCommand =
  | { kind: "read"; query?: string }
  | { kind: "remove"; target: string }
  | { kind: "update"; target: string; content: string };

export function isContextualPreferenceTarget(value: string) {
  return /^(?:that|this|it|that preference|this preference|the preference|the one|the preference i just mentioned|the one i just mentioned|what i just said|i just mentioned)$/i
    .test(value.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " "));
}

/** Parse only explicit preference-management phrasing; never reinterpret it as a task command. */
export function parsePreferenceCommand(value: string): PreferenceCommand | null {
  const text = value.trim().replace(/[.!?]+$/, "").trim()
    .replace(/^(?:actually[,]?|wait[,]?|correction[:,]?|i meant)\s+/i, "");
  const read = text.match(/^(?:what do you remember(?: about)?|show|list)\s*(?:my\s+)?(?:saved\s+)?preferences?(?:\s+(?:about|for)\s+(.+))?$/i);
  if (read) return { kind: "read", ...(read[1] && { query: read[1].replace(/^[“"]|[”"]$/g, "").trim() }) };
  const remove = text.match(/^(?:forget|remove|delete)\s+(?:(?:that|this|my|the)\s+)?(?:saved\s+)?preference\s*(?:called\s*)?(?:[“"](.+?)[”"]|(.+))?$/i);
  if (remove) { const target = (remove[1] ?? remove[2] ?? "that").trim(); return target ? { kind: "remove", target } : null; }
  const contextualUpdate = text.match(/^(?:change|update|replace)\s+(that|this|it)\s+(?:saved\s+)?preference\s+to\s+(.+)$/i);
  if (contextualUpdate) {
    const validated = validateAssistantMemory(contextualUpdate[2]);
    return validated.valid ? { kind: "update", target: contextualUpdate[1], content: validated.content } : null;
  }
  const update = text.match(/^(?:change|update|replace)\s+(?:(?:my|the)\s+)?(?:saved\s+)?preference\s+(?:[“"](.+?)[”"]|(.+?))\s+to\s+(?:[“"](.+?)[”"]|(.+))$/i);
  if (update) { const target = (update[1] ?? update[2] ?? "").trim(); const content = (update[3] ?? update[4] ?? "").trim();
    const validated = validateAssistantMemory(content); return target && validated.valid ? { kind: "update", target, content: validated.content } : null; }
  return null;
}
