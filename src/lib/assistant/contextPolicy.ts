import { untrustedProviderJson } from "./providerContext";

export type AssistantContextDomain = "tasks" | "schedule" | "reminders" | "productivity" | "fam" | "routines";

const DOMAIN_PATTERNS: Record<AssistantContextDomain, RegExp> = {
  tasks: /\b(?:overdue|unfinished|remaining|next|first|tasks?|quests?|habits?|backlog|dump|missions?|assignments?|todo|to-do|deadlines?|complete|finish|move|reschedule|rename|delete|remove|priority|priorities|tiers?)\b/i,
  schedule: /\b(?:schedule|timetable|time\s?table|calendar|class(?:es)?|lecture|exam|free time|available|availability|slot|when should|plan (?:my|the) (?:day|week|revision|study)|study session|at \d{1,2}(?::\d{2})?)\b/i,
  reminders: /\b(?:reminders?|remind me|notification reminders?)\b/i,
  productivity: /\b(?:xp|experience points|level|rank|streak|coins?|progress|productivity|performance|activity|how am i doing|how much have i)\b/i,
  fam: /\b(?:fams?|teams?|family group|invite|invitation|rankings|leaderboard|members|add (?:my )?(?:friend|someone|a person)|join (?:my )?group|group member|group goals?|shared goals?|challenges?|challenge|vote on (?:a )?(?:fam|group) goal|approve (?:a )?(?:fam|group) goal|oppose (?:a )?(?:fam|group) goal|(?:contribut\w*|add)\b.{0,35}\b(?:fam|group) (?:goal|challenge)|(?:contribute|add progress) to (?:a |my )?(?:fam |group )?(?:goal|challenge)|(?:goal|challenge) contribution|(?:goal|challenge) progress)\b/i,
  routines: /\b(?:routine|routines|usual routine|study prep|morning routine)\b/i,
};

/**
 * Select only the personal Karma context needed for a request. This is a
 * privacy filter, not an intent authorization check; capability validation
 * and authenticated services remain responsible for every action.
 */
export function assistantContextDomains(messages: string[]): AssistantContextDomain[] {
  const text = messages.filter(Boolean).join("\n");
  const domains = (Object.keys(DOMAIN_PATTERNS) as AssistantContextDomain[])
    .filter(domain => DOMAIN_PATTERNS[domain].test(text));

  // "Goal/challenge progress" is Fam state, not personal XP history. Keep
  // productivity data out unless the user also asks for personal metrics.
  if (domains.includes("fam") && /\b(?:goal|challenge) progress\b/i.test(text) &&
      !/\b(?:xp|experience points|level|rank|streak|coins?|productivity|performance|activity)\b/i.test(text)) {
    const productivityIndex = domains.indexOf("productivity");
    if (productivityIndex >= 0) domains.splice(productivityIndex, 1);
  }

  if (domains.includes("schedule")) domains.push("tasks");
  const selected = new Set(domains);
  return (["tasks", "schedule", "reminders", "productivity", "fam", "routines"] as AssistantContextDomain[]).filter(domain => selected.has(domain));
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
