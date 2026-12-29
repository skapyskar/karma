import { ASSISTANT_CAPABILITY_METADATA } from "./capabilityRegistry";
import { conversationContextDomains } from "./contextPolicy";
import { normalizeUtterance, taskReference, type LocalCommand } from "./localCommands";

export type LocalRouteDecision = "local" | "online" | "clarify";

/** A parser result is executable only after the policy has accepted the whole utterance. */
export function mayExecuteLocalAction(route: LocalRouteDecision, hasAction: boolean) {
  return route === "local" && hasAction;
}

const LOCAL_COMMAND_CAPABILITIES: Partial<Record<LocalCommand["kind"], string[]>> = {
  list: ["search_tasks"], search: ["search_tasks"], next: ["search_tasks"], progress: ["get_productivity"],
  create: ["create_task"], duplicate: ["duplicate_task"], editFields: ["update_task"], compound: ["create_task", "duplicate_task"], complete: ["complete_task"], undo: ["uncomplete_task"],
  move: ["update_task"], repeat: ["update_task"], skipOccurrence: ["update_task"], restoreOccurrence: ["update_task"],
  rename: ["update_task"], prioritize: ["update_task"], delete: ["delete_task"], details: ["search_tasks"],
};

const LOCAL_DOMAINS = new Set<string>(Object.values(LOCAL_COMMAND_CAPABILITIES).flatMap(names =>
  names.flatMap(name => ASSISTANT_CAPABILITY_METADATA[name]?.contextDomains ?? [])));

const PROVIDER_DOMAINS = new Set<string>(Object.values(ASSISTANT_CAPABILITY_METADATA)
  .flatMap(capability => capability.contextDomains).filter(domain => !LOCAL_DOMAINS.has(domain)));

const MUTATING_COMMANDS = new Set<LocalCommand["kind"]>([
  "create", "duplicate", "editFields", "compound", "complete", "undo", "move", "repeat", "skipOccurrence", "restoreOccurrence", "rename", "prioritize", "delete",
]);

function memoryOrPreferenceRequest(input: string) {
  return /\b(?:saved?\s+preferences?|preferences?|skar\s+memory|assistant\s+memory|forget(?:ting)?\s+(?:my\s+)?(?:preference|memory)|remove\s+(?:my\s+)?(?:saved\s+)?(?:preference|memory)|delete\s+(?:my\s+)?(?:saved\s+)?(?:preference|memory)|change\s+(?:my\s+)?(?:saved\s+)?preference)\b/i.test(input);
}

export function isPreferenceManagementMutation(input: string) {
  return /\b(?:preferences?|skar\s+memory|assistant\s+memory)\b/i.test(input) &&
    /\b(?:remember|forget|remove|delete|change|replace|update|disable|enable|manage)\b/i.test(input);
}

function compoundMutation(input: string, command: LocalCommand) {
  if (command.kind === "compound") return false;
  if (!MUTATING_COMMANDS.has(command.kind)) return false;
  // A selected-day habit is one action; its weekday conjunction is recurrence data.
  if (command.kind === "create" && (command.list === "daily habit" || command.list === "weekly habit")) {
    const recurrence = input.match(/\b(?:every|on)\s+(.+)$/i)?.[1] ?? "";
    const withoutWeekdays = recurrence.replace(/\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat|weekdays|weekends)\b/gi, "");
    return Boolean(withoutWeekdays.replace(/\b(?:and|also|or|plus)\b|[,;\s]/gi, "").trim());
  }
  return /\b(?:and|also|then|but|except|unless|plus|as well as|while)\b/i.test(input) ||
    /\b(?:two|three|four|several|multiple|\d+)\s+(?:new\s+)?(?:tasks?|quests?)\b/i.test(input);
}

function isChoiceAnswer(input: string) {
  const normalized = normalizeUtterance(input).toLowerCase();
  return taskReference(normalized) !== null || /^(?:yes|sure|that one|go ahead|no|cancel|never mind)$/.test(normalized);
}

/**
 * The local parser is an offline convenience, not a general intent router.
 * Only execute its unambiguous single-domain result when it covers the whole
 * request. Provider-only domains and multi-action requests must not be reduced
 * to one local task mutation.
 */
export function localCommandRoute(input: string, command: LocalCommand | null, options: {
  onlineEnabled: boolean;
  history?: string[];
  hasPendingChoices?: boolean;
  confirmedChoice?: boolean;
  hasIncompleteMoveTarget?: boolean;
}): { route: LocalRouteDecision; reason: string } {
  const text = normalizeUtterance(input);
  if (memoryOrPreferenceRequest(text)) return { route: options.onlineEnabled ? "online" : "clarify", reason: "memory-domain" };
  if (command?.kind === "workflowStatus") return {route:"local",reason:"explicit-workflow-status"};
  if (options.hasPendingChoices) {
    if (options.confirmedChoice || isChoiceAnswer(text)) return { route: "local", reason: "clarification-response" };
    return { route: options.onlineEnabled ? "online" : "clarify", reason: "new-request-during-clarification" };
  }
  if (!command && options.hasIncompleteMoveTarget && !/\b(?:and|also|then|but|except|unless|while)\b/i.test(text)) {
    return { route: "local", reason: "incomplete-single-move-needs-date" };
  }
  if (!command) return { route: options.onlineEnabled ? "online" : "clarify", reason: "no-complete-local-command" };
  if (command.kind === "clarifyInventory") return { route: "local", reason: "ambiguous-inventory-terms" };
  if (compoundMutation(text, command)) return { route: options.onlineEnabled ? "online" : "clarify", reason: "multiple-action-clauses" };
  const domains = conversationContextDomains((options.history ?? []).map(content => ({ content })), text);
  // Simple habit creation is an existing offline task operation even though
  // weekday recurrence also tags the request as schedule-related.
  const localHabit = command.kind === "create" && (command.list === "daily habit" || command.list === "weekly habit");
  // A fully parsed list query reads the cached schedule/tasks and is a supported
  // offline path. Schedule mutations and planning still require the provider.
  const localScheduleRead = command.kind === "list";
  if (domains.some(domain => PROVIDER_DOMAINS.has(domain) && !(domain === "schedule" && (localHabit || localScheduleRead)))) {
    return { route: options.onlineEnabled ? "online" : "clarify", reason: "provider-only-domain" };
  }
  return { route: "local", reason: "complete-supported-command" };
}
