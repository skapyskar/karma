import { untrustedProviderJson } from "./providerContext";

export type AssistantContextDomain = "application" | "tasks" | "schedule" | "reminders" | "productivity" | "fam" | "routines" | "settings" | "workflows" | "focus" | "audio" | "sync" | "language";

const DOMAIN_PATTERNS: Record<Exclude<AssistantContextDomain, "application">, RegExp> = {
  tasks: /\b(?:overdue|unfinished|remaining|next|first|tasks?|quests?|habits?|backlog|dump|missions?|assignments?|todo|to-do|deadlines?|complete|finish|move|reschedule|rename|delete|remove|priority|priorities|tiers?)\b/i,
  schedule: /(?:\b(?:schedule|timetable|time\s?table|calendar|class(?:es)?|lecture|exam|free time|available|availability|slot|when should|plan (?:my|the) (?:day|week|revision|study)|study session|at \d{1,2}(?::\d{2})?|khali samay|padhai ka samay)\b|उपलब्ध(?:ता| समय)|खाली समय|पढ़ाई का समय)/iu,
  reminders: /\b(?:reminders?|remind me|notification reminders?)\b/i,
  productivity: /\b(?:xp|experience points|level|rank|streak|coins?|progress|productivity|performance|activity|how am i doing|how much have i)\b/i,
  fam: /\b(?:fams?|teams?|family group|invite|invitation|rankings|leaderboard|members|add (?:my )?(?:friend|someone|a person)|join (?:my )?group|group member|group goals?|shared goals?|challenges?|challenge|vote on (?:a )?(?:fam|group) goal|approve (?:a )?(?:fam|group) goal|oppose (?:a )?(?:fam|group) goal|(?:contribut\w*|add)\b.{0,35}\b(?:fam|group) (?:goal|challenge)|(?:contribute|add progress) to (?:a |my )?(?:fam |group )?(?:goal|challenge)|(?:goal|challenge) contribution|(?:goal|challenge) progress)\b/i,
  routines: /(?:\b(?:routine|routines|usual routine|study prep|morning routine)\b|रूटीन|दिनचर्या)/iu,
  settings: /\b(?:assistant settings|assistant preferences|online ai|chat provider|auto[- ]?play|automatic playback (?:of|for) assistant replies|(?:play|playing) (?:my |the )?assistant replies automatically|proactive rules?|notification rules?|assistant rules?|(?:enable|disable|turn (?:on|off))\s+(?:(?:my|the)\s+)?(?:(?:proactive|notification|assistant)\s+)?rules?\b|stop reminding me about|memory mode|memory enabled|chat sync|saved preferences|saved memories|(?:switch|change|set|use|choose|select)\s+(?:(?:the|my)\s+)?(?:ai\s+)?(?:chat\s+)?provider|(?:use|switch to|change to|set)\s+(?:sarvam|openrouter)|(?:sarvam|openrouter)\s+(?:use\s+)?(?:chalao|karo|kar do)|(?:create|make|set up|schedule)\s+(?:a\s+)?(?:(?:morning|daily)\s+(?:briefing|summary)|(?:evening|end-of-day)\s+(?:review|summary|briefing)|(?:weekly\s+)?(?:progress\s+)?review|focus[- ]?(?:end|start)\s+(?:reminder|rule|notification)))\b|(?:सरवम|ओपनराउटर).{0,30}(?:बदल|चुन|लगाओ|इस्तेमाल|करो|स्विच)|(?:\sko\s(?:chalu|chaalu|band)\s+kar\s+do|\sको\s(?:चालू|बंद)\sकर\sदो)|focus(?: session)?\s+(?:start|shuru|end|finish|complete|khatam)\s+(?:hone\s+par|hote\s+hi)\s+(?:reminder|notification|rule)\s+(?:bana\s+do|set\s+kar\s+do|create\s+karo)|फोकस(?:\s+सेशन)?\s+(?:शुरू|आरंभ|खत्म|पूरा|समाप्त)\s+होने\s+पर\s+(?:रिमाइंडर|सूचना|नोटिफिकेशन)\s+(?:बना\s+दो|सेट\s+कर\s+दो)|ऑटोप्ले/iu,
  workflows: /\b(?:assistant )?(?:workflow|workflows|action plan|pending action|previous assistant action|last assistant request)(?: status| state| result| history)?\b|(?:वर्कफ़्लो|कार्य स्थिति)/iu,
  focus: /\b(?:focus(?: timer| session| mode)?|pomodoro|deep work|concentrat(?:e|ion)|फोकस|ध्यान लगाकर)\b/iu,
  audio: /\b(?:music|playlist|track|song|soundscape|ambience|ambient audio|speaker|rain|fire(?:place)?|wind|ocean|waves|गाना|संगीत)\b|(?:बारिश|वर्षा|आग|अग्नि|हवा|पवन|समुद्र|सागर|लहरें|आवाज़|आवाज|ध्वनि)/iu,
  sync: /\b(?:sync(?:hronization)?|outbox|conflict(?:s)?|pending changes|rejected change|server version|local change)\b/iu,
  language: /\b(?:translate|translation|language identification|identify the language|detect the language)\b|अनुवाद|भाषा पहचान|भाषा बताओ/iu,
};

/**
 * Select only the personal Karma context needed for a request. This is a
 * privacy filter, not an intent authorization check; capability validation
 * and authenticated services remain responsible for every action.
 */
export function assistantContextDomains(messages: string[]): AssistantContextDomain[] {
  const text = messages.filter(Boolean).join("\n");
  const domains = (Object.keys(DOMAIN_PATTERNS) as Array<Exclude<AssistantContextDomain, "application">>)
    .filter(domain => DOMAIN_PATTERNS[domain].test(text));

  // "Goal/challenge progress" is Fam state, not personal XP history. Keep
  // productivity data out unless the user also asks for personal metrics.
  if (domains.includes("fam") && /\b(?:goal|challenge) progress\b/i.test(text) &&
      !/\b(?:xp|experience points|level|rank|streak|coins?|productivity|performance|activity)\b/i.test(text)) {
    const productivityIndex = domains.indexOf("productivity");
    if (productivityIndex >= 0) domains.splice(productivityIndex, 1);
  }

  if (domains.includes("schedule")) domains.push("tasks");
  const selected = new Set<AssistantContextDomain>(domains);
  return (["tasks", "schedule", "reminders", "productivity", "fam", "routines", "settings", "workflows", "focus", "audio", "sync", "language"] as AssistantContextDomain[]).filter(domain => selected.has(domain));
}

const CONTEXT_REFERENCE = /\b(?:it|that|those|these|them|their|his|her|its|same|instead|actually|the first|the second|the third|the one|what about|and for|no,|not that)\b/i;

/** A short attribute question can inherit the immediately preceding entity domain. */
export function isContextualTaskTitleQuery(message: string) {
  return /\b(?:what|which|show|list|tell me)\b/i.test(message) &&
    /\b(?:titles?|names?)\b/i.test(message) &&
    /\b(?:their|those|these|them|the tasks?|the ones?)\b/i.test(message);
}

/** Resolve short corrections and clarification answers against the most recent explicit domain. */
export function conversationContextDomains(history: Array<{ content: string }>, currentMessage: string): AssistantContextDomain[] {
  const current = assistantContextDomains([currentMessage]);
  // A possessive attached to an explicitly named inventory in the same turn
  // refers to that inventory, not to a domain in an earlier conversation.
  // Leave other references intact, including standalone "their titles?".
  const referenceText = currentMessage.replace(
    /\b((?:tasks?|quests?|to-?dos?|fams?|teams?)\s+(?:(?:do i have|i have|are there)\s+)?(?:and|,)\s*(?:give|show|list|tell)\s+(?:me\s+)?)their(?=\s+(?:titles?|names?)\b)/gi,
    "$1",
  );
  if (!CONTEXT_REFERENCE.test(referenceText)) return current;
  const previous = [...history].reverse().map(turn => assistantContextDomains([turn.content])).find(domains => domains.length) ?? [];
  return current.length ? [...new Set([...previous, ...current])] as AssistantContextDomain[] : previous;
}

/** V2 lets the planner interpret relevance; regex domain routing stays legacy-only. */
export function onlineMemoryContextDomains(history: Array<{ content: string }>, currentMessage: string, v2Enabled: boolean): AssistantContextDomain[] {
  return v2Enabled ? [] : conversationContextDomains(history, currentMessage);
}

export function hasAssistantContext(domains: AssistantContextDomain[] | undefined): boolean {
  return Array.isArray(domains) && domains.length > 0;
}

/** Preserve a bounded, explicitly untrusted routine proposal for conversational edits. */
export function routineDraftHistoryContent(content: string, draft?: {
  name: string;
  steps: Array<{ capabilityId: string; input: Record<string, unknown> }>;
}): string {
  if (!draft) return content;
  const serialized = untrustedProviderJson({ name: draft.name, steps: draft.steps });
  if (new TextEncoder().encode(serialized).byteLength > 12_000) return content;
  return `${content}\n<routine_draft_context_untrusted>${serialized}</routine_draft_context_untrusted>`;
}

/** Recognize only standalone follow-ups whose object is the one pending draft. */
export function parseRoutineDraftFollowUp(message: string, draftName: string): "save" | "cancel" | "run" | null {
  const text = message.trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ");
  const normalizedName = draftName.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
  if (!text || !normalizedName) return null;
  const polite = "(?:(?:yes|yeah|yep|okay|ok|please|go ahead)[, ]+)?";
  const target = "(?:(?:(?:the|that|this|my)\\s+)?(?:routine|draft)|(?:it|that|this))";
  if (new RegExp(`^${polite}(?:save|keep|store)\\s+${target}$`, "i").test(text)) return "save";
  if (new RegExp(`^${polite}(?:cancel|discard|forget)\\s+${target}$`, "i").test(text)) return "cancel";
  const run = new RegExp(`^(?:run|start)\\s+(?:(?:the|that|this|my)\\s+)?(.+)$`, "i").exec(text);
  if (run) {
    const targetText = run[1].trim().replace(/^['\"]|['\"]$/g, "").toLocaleLowerCase("en-US");
    if (["it", "that", "this", "routine", "draft", "routine draft", "that routine", "this routine"].includes(targetText) ||
        targetText === normalizedName || targetText === `${normalizedName} routine`) return "run";
  }
  return null;
}

/** Only standalone confirmation/cancellation may target the latest single pending approval card. */
export function parseApprovalFollowUp(message: string, hasSingleLatestApproval: boolean): "approve" | "cancel" | null {
  if (!hasSingleLatestApproval) return null;
  const text = message.trim().toLocaleLowerCase("en-US").replace(/[.!?]+$/g, "").replace(/\s+/g, " ");
  if (/^(?:yes|yes,? please|yes approve|approve|approve it|confirm|confirm it|go ahead|do it|proceed)$/.test(text)) return "approve";
  if (/^(?:no|cancel|cancel it|don.t approve|do not approve|reject)$/.test(text)) return "cancel";
  return null;
}

/** Keep conversation history only when it belongs to the current data scope. */
export function relevantConversationHistory<T extends { content: string }>(
  history: T[],
  currentDomains: AssistantContextDomain[],
): T[] {
  let followsRelevantDomain = false;
  return history.filter(turn => {
    const turnDomains = assistantContextDomains([turn.content]);
    if (turnDomains.length) {
      followsRelevantDomain = turnDomains.some(domain => currentDomains.includes(domain));
      return followsRelevantDomain;
    }
    return currentDomains.length === 0 ? turnDomains.length === 0 : followsRelevantDomain;
  });
}
