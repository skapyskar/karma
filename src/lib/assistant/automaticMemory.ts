/** Automatic learning accepts only bounded, structured, user-stated preferences.
 * Never persist free-form chat text, attachments, assistant replies, or tool outputs. */
export type MemoryMode = "off" | "manual" | "automatic";
export type AutomaticPreference = {
  key: "focus-duration" | "answer-style" | "study-time" | "answer-format" | "answer-language" | "focus-environment" | "planning-style";
  content: string;
  scope: "focus" | "communication" | "schedule";
};

export function memoryMode(settings: { memoryEnabled: boolean; memoryAutoVersion?: string | null } | null | undefined): MemoryMode {
  return !settings?.memoryEnabled ? "off" : settings.memoryAutoVersion ? "automatic" : "manual";
}

export function automaticPreference(text: string): AutomaticPreference | null {
  if (text.length > 180 || /[\r\n]/.test(text)) return null;
  const value = text.trim().toLowerCase().replace(/[.!]$/, "").trim()
    .replace(/^(?:actually,? |from now on,? |for future chats,? |generally,? )/, "");
  const focus = value.match(/^(?:i prefer|i usually do|my preferred focus duration is|i work best with) (\d{1,3})(?:-| )minute(?:s)?(?: focus (?:sessions|blocks|timers))?$/)
    ?? value.match(/^my usual focus (?:session|timer|block) (?:is|lasts) (\d{1,3}) minutes?$/);
  if (focus) {
    const minutes = Number(focus[1]);
    if (minutes >= 5 && minutes <= 180 && value.includes("focus")) {
      return { key: "focus-duration", content: `I prefer ${minutes}-minute focus sessions`, scope: "focus" };
    }
  }
  const style = value.match(/^(?:i prefer|i like|i usually prefer) (concise|short|brief|detailed) (?:answers|replies|responses|explanations)$/)
    ?? value.match(/^(?:please )?(?:always|generally) keep (?:your |the )?(?:answers|replies|responses) (concise|short|brief|detailed)$/);
  if (style) return { key: "answer-style", content: `I prefer ${style[1] === "detailed" ? "detailed" : "concise"} answers`, scope: "communication" };
  const study = value.match(/^i (?:prefer studying|usually study|study best) (?:in the |at )?(morning|afternoon|evening|night)$/);
  if (study) return { key: "study-time", content: `I prefer studying ${study[1] === "night" ? "at night" : `in the ${study[1]}`}`, scope: "schedule" };
  const format = value.match(/^i prefer (bullet points|paragraphs|step-by-step explanations)(?: (?:in|for) (?:your )?(?:answers|replies|responses))?$/);
  if (format) return { key: "answer-format", content: `I prefer ${format[1]} in answers`, scope: "communication" };
  const language = value.match(/^(?:i prefer (?:answers|replies|responses) in|(?:please )?always (?:answer|reply|respond) in) (english|hindi|hinglish|tamil|telugu|bengali|marathi|kannada|malayalam|spanish|french|german)$/);
  if (language) return { key: "answer-language", content: `I prefer answers in ${language[1][0].toUpperCase()}${language[1].slice(1)}`, scope: "communication" };
  const environment = value.match(/^i (?:prefer (?:working|studying|focusing)|focus best) (?:in|with) (silence|background music|white noise)$/);
  if (environment) return { key: "focus-environment", content: `I prefer focusing with ${environment[1]}`, scope: "focus" };
  const planning = value.match(/^i prefer (?:planning with )?(time blocking|flexible schedules|daily checklists)$/);
  if (planning) return { key: "planning-style", content: `I prefer planning with ${planning[1]}`, scope: "schedule" };
  return null;
}

/** Learn from clearly stated leading preferences in a normal message, not arbitrary
 * quoted, hypothetical, conditional, instructional or third-party text. Accept
 * only supported statements followed optionally by one ordinary question. */
export function automaticPreferences(text: string): AutomaticPreference[] {
  if (text.length > 1000 || /[\r\n`"“”‘’<>]|\b(?:password|passcode|credentials?|api[ -]?key|secret|token|otp|pin|example|hypothetical|suppose|pretend|roleplay|quote|translate|fiction|character)\b/i.test(text)) return [];
  const direct = automaticPreference(text);
  if (direct) return [direct];
  const parts = text.trim().match(/[^.!?;]+[.!?;]?/g) ?? [];
  const found = new Map<AutomaticPreference["key"], AutomaticPreference>();
  for (const [index, part] of parts.entries()) {
    const clause = part.trim();
    if (clause.endsWith("?") && index === parts.length - 1 && /^(?:what|how|when|where|which|can you|could you|would you)\b/i.test(clause)) break;
    const candidate = automaticPreference(clause.replace(/;$/, ""));
    if (!candidate) return [];
    // Contradictory statements in one message require clarification, not a guess.
    const earlier = found.get(candidate.key);
    if (earlier && earlier.content !== candidate.content) return [];
    found.set(candidate.key, candidate);
    if (found.size > 3) return [];
  }
  return [...found.values()];
}

/** Re-derive the candidate server-side; do not trust caller-supplied scope or metadata. */
export function canonicalAutomaticPreference(value: unknown): AutomaticPreference | null {
  if (typeof value !== "string") return null;
  const candidate = automaticPreference(value);
  return candidate?.content === value ? candidate : null;
}

export function canonicalAutomaticBatch(value: unknown): AutomaticPreference[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
  const result: AutomaticPreference[] = [];
  for (const item of value) {
    const candidate = canonicalAutomaticPreference(item);
    if (!candidate || result.some(existing => existing.key === candidate.key)) return null;
    result.push(candidate);
  }
  return result;
}

export async function learnAutomaticPreference(text: string, userId: string,
  activeAccount: () => string | null, request: typeof fetch = fetch): Promise<boolean> {
  const candidates = automaticPreferences(text);
  if (!candidates.length || activeAccount() !== userId) return false;
  const headers = { "X-Karma-Account": userId, "Content-Type": "application/json" };
  try {
    const response = await request("/api/assistant/memory?modeOnly=1", { headers, cache: "no-store" });
    if (!response.ok || activeAccount() !== userId) return false;
    const settings = await response.json();
    if (settings.mode !== "automatic" || typeof settings.autoVersion !== "string" || activeAccount() !== userId) return false;
    const body = candidates.length === 1 ? { content: candidates[0].content } : { contents: candidates.map(candidate => candidate.content) };
    const saved = await request("/api/assistant/memory", { method: "POST", headers,
      body: JSON.stringify({ automatic: true, ...body, autoVersion: settings.autoVersion }) });
    if (!saved.ok || activeAccount() !== userId) return false;
    return (await saved.json()).learned === true;
  } catch { return false; } // Best-effort; no retries or queued chat data.
}
