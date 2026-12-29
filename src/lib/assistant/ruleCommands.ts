import type { AssistantRuleDefinition } from "./rulePolicy";

export type AssistantRuleCommand =
  | { kind: "list" }
  | { kind: "disable"; name: string }
  | { kind: "create"; triggerType: "DAY_START" | "DAY_END" | "WEEK_REVIEW" | "FOCUS_STARTED" | "FOCUS_ENDED"; triggerTime: string | null; weekdays: number[]; name: string };

export type AssistantRuleCreateCommand = Extract<AssistantRuleCommand, { kind: "create" }>;

/** Intent-only guard for the read-only custom-rule preview. Model planning supplies
 * the typed definition; this guard requires a concrete create request, not advice. */
export function explicitProactiveRuleCreateIntent(input: string): boolean {
  const text = input.normalize("NFKC").trim();
  if (!text || text.length > 4000 || /\b(?:should i|how do i|can you explain|what if|don't|do not|never|instead of|if i|unless i)\b|(?:क्या मुझे|कैसे|अगर|मत बनाओ|नहीं बनाना)/iu.test(text)) return false;
  const noun = /\b(?:notification\s+)?(?:rule|automation)\b|नोटिफिकेशन\s*(?:नियम|रूल)|नियम|रूल/iu.test(text);
  const action = /\b(?:create|add|make|set up|schedule)\b|\b(?:banana|banao|bana\s+do|set\s+kar\s+do|schedule\s+karo)\b|(?:बना(?:ओ|एं| दो)|सेट\s+कर(?:ो|\s+दो)|शेड्यूल\s+कर(?:ो|\s+दो))/iu.test(text);
  return noun && action;
}

export function parseAssistantRuleCommand(input: string): AssistantRuleCommand | null {
  const phrase = input.trim().replace(/[.!?]+$/, "").trim();
  if (/^(?:what (?:automations|notification rules)(?: are enabled)?|which (?:automations|notification rules) (?:are )?enabled|list (?:my )?(?:automations|notification rules)|show (?:my )?(?:enabled )?(?:automations|notification rules))$/i.test(phrase)) {
    return { kind: "list" };
  }
  const disable = phrase.match(/^(?:stop reminding me about|disable|turn off)\s+["“]?(.+?)["”]?$/i);
  if (disable) return { kind: "disable", name: disable[1].trim() };

  const morning = phrase.match(/^(?:create|make|set up|schedule)\s+(?:a\s+)?(?:morning|daily)\s+(?:briefing|summary)(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?(?:\s+(?:on\s+|every\s+)?(weekdays?|weekends?|day|daily))?$/i);
  if (morning) {
    let hour = Number(morning[1] ?? 8);
    const minute = Number(morning[2] ?? 0);
    const meridiem = morning[3]?.toLowerCase();
    if (minute > 59 || hour > (meridiem ? 12 : 23) || hour < (meridiem ? 1 : 0)) return null;
    if (meridiem) hour = hour % 12 + (meridiem === "pm" ? 12 : 0);
    const schedule = morning[4]?.toLowerCase();
    const weekdays = schedule?.startsWith("weekday") ? [1, 2, 3, 4, 5] : schedule?.startsWith("weekend") ? [0, 6] : [0, 1, 2, 3, 4, 5, 6];
    return { kind: "create", triggerType: "DAY_START", triggerTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      weekdays, name: schedule?.startsWith("weekday") ? "Weekday morning briefing" : schedule?.startsWith("weekend") ? "Weekend morning briefing" : "Morning briefing" };
  }
  if (/^(?:create|make|set up)\s+(?:a\s+)?(?:focus-end|focus end|focus completion)\s+(?:reminder|rule|notification)$/i.test(phrase)) {
    return { kind: "create", triggerType: "FOCUS_ENDED", triggerTime: null, weekdays: [], name: "Focus-end reminder" };
  }
  if (/^(?:create|make|set up)\s+(?:a\s+)?(?:focus-start|focus start|focus beginning)\s+(?:reminder|rule|notification)$/i.test(phrase)) {
    return { kind: "create", triggerType: "FOCUS_STARTED", triggerTime: null, weekdays: [], name: "Focus-start reminder" };
  }
  const hinglishFocusEvent = phrase.match(/^focus(?:\s+session)?\s+(start|shuru|end|finish|complete|khatam)\s+(?:hone\s+par|hote\s+hi)\s+(?:reminder|notification|rule)\s+(?:bana\s+do|set\s+kar\s+do|create\s+karo)$/i);
  const hindiFocusEvent = phrase.match(/^फोकस(?:\s+सेशन)?\s+(शुरू|आरंभ|खत्म|पूरा|समाप्त)\s+होने\s+पर\s+(?:रिमाइंडर|सूचना|नोटिफिकेशन)\s+(?:बना\s+दो|सेट\s+कर\s+दो)$/u);
  const focusEvent = hinglishFocusEvent?.[1] ?? hindiFocusEvent?.[1];
  if (focusEvent) {
    const starts = /^(?:start|shuru|शुरू|आरंभ)$/iu.test(focusEvent);
    return { kind: "create", triggerType: starts ? "FOCUS_STARTED" : "FOCUS_ENDED", triggerTime: null, weekdays: [],
      name: starts ? "Focus-start reminder" : "Focus-end reminder" };
  }
  const evening = phrase.match(/^(?:create|make|set up|schedule)\s+(?:(?:a|an)\s+)?(?:daily\s+)?(?:evening|end-of-day)\s+(?:review|summary|briefing)(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i);
  if (evening) {
    let hour = Number(evening[1] ?? 20);
    const minute = Number(evening[2] ?? 0);
    const meridiem = evening[3]?.toLowerCase();
    if (minute > 59 || hour > (meridiem ? 12 : 23) || hour < (meridiem ? 1 : 0)) return null;
    if (meridiem) hour = hour % 12 + (meridiem === "pm" ? 12 : 0);
    return { kind: "create", triggerType: "DAY_END", triggerTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      weekdays: [0, 1, 2, 3, 4, 5, 6], name: "Evening review" };
  }
  const weekly = phrase.match(/^(?:create|make|set up|schedule)\s+(?:(?:a|an)\s+)?(?:weekly\s+)?(?:progress\s+)?review(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i);
  if (weekly) {
    let hour = Number(weekly[1] ?? 18);
    const minute = Number(weekly[2] ?? 0);
    const meridiem = weekly[3]?.toLowerCase();
    if (minute > 59 || hour > (meridiem ? 12 : 23) || hour < (meridiem ? 1 : 0)) return null;
    if (meridiem) hour = hour % 12 + (meridiem === "pm" ? 12 : 0);
    return { kind: "create", triggerType: "WEEK_REVIEW", triggerTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      weekdays: [0], name: "Weekly progress review" };
  }
  return null;
}

/** Build the same bounded, default notification definition for local and provider execution. */
export function assistantRuleDefinitionForCommand(command: AssistantRuleCreateCommand, timeZone: string): AssistantRuleDefinition {
  const scheduled = command.triggerType === "DAY_START" || command.triggerType === "DAY_END" || command.triggerType === "WEEK_REVIEW";
  return scheduled ? {
    name: command.name,
    triggerType: command.triggerType,
    notificationTitle: command.triggerType === "DAY_START" ? "Your day is ready" : command.triggerType === "DAY_END" ? "Day review" : "Weekly review",
    notificationBody: command.triggerType === "DAY_START" ? "Open Karma to review today's tasks and plan your next step." : command.triggerType === "DAY_END" ? "Take a moment to review what you completed and choose a next step for tomorrow." : "Review your progress from this week and choose a focus for the next one.",
    timeZone, triggerTime: command.triggerTime, weekdays: command.weekdays,
    quietHoursStart: "22:00", quietHoursEnd: "07:00", maxPerDay: 1, expiresAt: null,
  } : {
    name: command.name,
    triggerType: command.triggerType,
    notificationTitle: command.triggerType === "FOCUS_STARTED" ? "Focus session started" : "Focus session complete",
    notificationBody: command.triggerType === "FOCUS_STARTED" ? "Your focus session is underway. Keep your attention on the task you chose." : "Take a short break, then choose what you want to do next.",
    timeZone, triggerTime: null, weekdays: [],
    quietHoursStart: "22:00", quietHoursEnd: "07:00", maxPerDay: 1, expiresAt: null,
  };
}

export async function runAssistantRuleCommand(userId: string, input: string): Promise<string | null> {
  const command = parseAssistantRuleCommand(input);
  if (!command) return null;
  const headers = { "Content-Type": "application/json", "X-Karma-Account": userId };
  const request = async (method = "GET", body?: Record<string, unknown>) => {
    const response = await fetch("/api/assistant/rules", { method, cache: "no-store", headers,
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? "Could not update Skar notification rules.");
    return data;
  };
  try {
    if (command.kind === "list") {
      const data = await request();
      const rules: Array<{ enabled: boolean; name: string; triggerType: string; triggerTime: string | null; weekdays: number[] }> = Array.isArray(data?.rules) ? data.rules : [];
      const enabled = rules.filter(rule => rule.enabled);
      return enabled.length ? `Enabled notifications: ${enabled.map(rule => `${rule.name} (${rule.triggerTime ? `at ${rule.triggerTime} on ${rule.weekdays.map(day => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]).join(", ")}` : rule.triggerType === "FOCUS_STARTED" ? "when focus starts" : "when focus ends"})`).join("; ")}.` : "There are no enabled Skar notification rules.";
    }
    if (command.kind === "disable") {
      const data = await request();
      const rules = Array.isArray(data.rules) ? data.rules as Array<{ id: string; name: string; version: number; enabled: boolean }> : [];
      const name = command.name.replace(/["“”]/g, "").trim().toLocaleLowerCase();
      if (!name || ["that", "it", "this"].includes(name)) return "Which rule should I stop? Say its exact rule name or open Assistant settings.";
      const matches = rules.filter(rule => rule.enabled && rule.name.toLocaleLowerCase() === name);
      if (matches.length !== 1) return matches.length ? "More than one rule matches. Please use the full rule name." : "I couldn't find an enabled rule with that exact name.";
      await request("PATCH", { id: matches[0].id, expectedVersion: matches[0].version, enabled: false });
      window.dispatchEvent(new Event("karma:assistant-rules-updated"));
      return `Stopped “${matches[0].name}”.`;
    }
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const scheduled = command.triggerType === "DAY_START" || command.triggerType === "DAY_END" || command.triggerType === "WEEK_REVIEW";
    const definition = assistantRuleDefinitionForCommand(command, timeZone);
    await request("POST", { definition, confirmed: true });
    window.dispatchEvent(new Event("karma:assistant-rules-updated"));
    return scheduled
      ? `Created “${command.name}” for ${command.triggerTime} ${timeZone}. Android will schedule its next four notifications when the app syncs.`
      : `Created “${command.name}”. It will notify you when the app observes a focus session ${command.triggerType === "FOCUS_STARTED" ? "starting" : "completing"}.`;
  } catch (error) { return error instanceof Error ? error.message : "I couldn't update Skar notification rules."; }
}
