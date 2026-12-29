/** Deterministic evidence for a bounded subset of compound task creation.
 * A model still chooses the ordinary capability; this guard only verifies
 * literal title/tier bindings and prevents unsupported conditions becoming writes.
 * Do not treat a classifier's interpretation as user authorization. */
export type ExplicitCreation = { title: string; tier?: "S" | "A" | "B" | "C"; type: "DAILY" | "BACKLOG"; onlyIfAbsent?: true };
export type CreationIntent = { kind: "create"; tasks: ExplicitCreation[]; remainingClauses?: string[] } | { kind: "clarify"; reply: string };
const CREATE = /^(?:add|create|make)\s+/i;
const TASK_PREFIX = /^(?:(?:a|another|one|new)\s+)?(?:task|quest)\s+(?:(?:called|named|for)\s+)?/i;
const BATCH_TITLE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _.'’()/-]{0,119}$/u;
const CONTROL_WORDS = /\b(?:if|unless|when|after|before|then|else|otherwise|instead|except|not|never|and|or|assign|set|delete|remove|complete|rename|move|remind|pause|start|stop|create|add|make|tier|priority|today|tomorrow|daily|weekly|backlog|dump|task|tasks|habit|habits|schedule|deadline)\b/i;
const tidy = (text: string) => text.trim().replace(/^(?:please\s+|(?:can|could|would) you\s+)/i, "").replace(/[, ]+please[.!]?$/i, "").replace(/[.!]$/, "").trim();
const key = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
function titleValue(text: string): string | null {
  const value = text.trim();
  const quoted = /^(["“])(.+)["”]$/u.exec(value);
  const title = quoted ? quoted[2].trim() : value;
  if (!BATCH_TITLE.test(title) || (!quoted && CONTROL_WORDS.test(title))) return null;
  return title;
}
function parseCreationPart(text: string, requireVerb: boolean): ExplicitCreation | null {
  const verb = CREATE.test(text);
  if (requireVerb && !verb) return null;
  let part = text.replace(CREATE, "").replace(TASK_PREFIX, "").trim();
  const destination = /\s+(?:in|into|to)\s+(?:(?:my|the)\s+)?(?:backlog|dump)$/i.test(part);
  if (destination) part = part.replace(/\s+(?:in|into|to)\s+(?:(?:my|the)\s+)?(?:backlog|dump)$/i, "");
  const tier = /\s+(?:as\s+|at\s+|with\s+)?(?:tier|priority)\s+([SABC])$/i.exec(part);
  if (tier) part = part.slice(0, tier.index);
  const title = titleValue(part);
  return title ? { title, type: destination ? "BACKLOG" : "DAILY", ...(tier && { tier: tier[1].toUpperCase() as ExplicitCreation["tier"] }) } : null;
}

function parseHindiHinglishCreationPart(text: string): ExplicitCreation | null {
  const match = /^(.+?)\s+(?:ko|को)\s+(?:tier\s*)?([SABC])\s+(?:(?:ka|की|के|का)\s+)?(?:task|टास्क)\s+(?:banao|बनाओ|bana\s+do|बना\s+दो|create\s+karo|add\s+karo)$/iu.exec(text.trim());
  if (!match) return null;
  const title = titleValue(match[1]);
  return title ? { title, tier: match[2].toUpperCase() as ExplicitCreation["tier"], type: "DAILY" } : null;
}

/** Only admit two to four independently named, explicitly tiered creations or
 * a standalone create-if-absent request. Ordinary local task creation is unchanged. */
export function explicitCreationIntent(message: string): CreationIntent | null {
  if (message.length > 800 || /[\r\n\u0000-\u001f\u007f?]/.test(message)) return null;
  const text = tidy(message);
  const absent = /^(?:add|create|make)\s+(?:(?:a|new)\s+)?(?:task|quest)\s+(?:(?:called|named|for)\s+)?(.+?)\s+(?:only\s+)?if\s+(?:it\s+(?:does not|doesn't)\s+(?:already\s+)?exist|(?:there is|there's)\s+no\s+(?:existing\s+)?task\s+with\s+(?:the\s+)?same\s+(?:title|name))$/i.exec(text);
  if (absent) {
    const parsed = parseCreationPart(`create ${absent[1]}`, true);
    if (parsed) return { kind: "create", tasks: [{ ...parsed, onlyIfAbsent: true }] };
  }
  const prefix = /^if\s+there\s+is\s+no\s+(?:existing\s+)?task\s+(?:called|named)\s+(.+?),\s*((?:create|add|make)\s+.+)$/i.exec(text);
  if (prefix) {
    const condition = titleValue(prefix[1]), parsed = parseCreationPart(prefix[2], true);
    if (condition && parsed && key(condition) === key(parsed.title)) return { kind: "create", tasks: [{ ...parsed, onlyIfAbsent: true }] };
  }
  // Admit only repeated, explicit title → tier clauses. The `aur`/`और`
  // separator is accepted only when every clause independently matches the
  // same strict form; this prevents task-title text from implying assignment.
  if (/\b(?:banao|bana\s+do|create\s+karo|add\s+karo)\b|बनाओ|बना\s+दो/u.test(text) &&
      /\b(?:tier|priority)\s*[SABC]\b/i.test(text) && /\b(?:aur|and)\b|और/u.test(text)) {
    const paired = /^(.+?)\s+(?:ko|को)\s+(?:tier\s*)?([SABC])\s+(?:aur|और)\s+(.+?)\s+(?:ko|को)\s+(?:tier\s*)?([SABC])\s+(?:(?:ka|के|का)\s+)?(?:tasks?|टास्क)\s+(?:banao|बनाओ|bana\s+do|बना\s+दो)$/iu.exec(text);
    if (paired) {
      const first = titleValue(paired[1]), second = titleValue(paired[3]);
      if (first && second) {
        if (key(first) === key(second)) return { kind: "clarify", reply: "You named the same task more than once. Please clarify whether you want distinct tasks. No tasks have been created." };
        return { kind: "create", tasks: [
          { title: first, tier: paired[2].toUpperCase() as ExplicitCreation["tier"], type: "DAILY" },
          { title: second, tier: paired[4].toUpperCase() as ExplicitCreation["tier"], type: "DAILY" },
        ] };
      }
    }
    const pieces = text.split(/\s+(?:aur|and|और)\s+/iu);
    if (pieces.length >= 2 && pieces.length <= 4) {
      const tasks = pieces.map(parseHindiHinglishCreationPart);
      if (tasks.every((task): task is ExplicitCreation => task !== null)) {
        if (new Set(tasks.map(task => key(task.title))).size !== tasks.length) {
          return { kind: "clarify", reply: "You named the same task more than once. Please clarify whether you want distinct tasks. No tasks have been created." };
        }
        return { kind: "create", tasks };
      }
      if (pieces.some(piece => /\b(?:tier|priority)\s*[SABC]\b/i.test(piece)) ||
          (text.match(/\b(?:tier|priority)\s*[SABC]\b/gi)?.length ?? 0) > 1) {
        return { kind: "clarify", reply: "Please state each task's exact title and tier in its own clause. No tasks have been created." };
      }
    }
  }
  if (!CREATE.test(text) || !/\band\b|;/.test(text.toLowerCase())) return null;
  const tiered = /\b(?:tier|priority)\b/i.test(text);
  if (tiered && /\b(?:assign|give|set)\s+(?:one|either|each)\b/i.test(text) && /\b(?:other|another|remaining)\b/i.test(text)) {
    return { kind: "clarify", reply: "Which task should receive each tier? Please name each task and its tier explicitly. No tasks have been created." };
  }
  // A conjunction inside a quoted name is deliberately not split: unsupported
  // syntax must be clarified, rather than risk inventing a second task.
  const pieces = text.split(/\s+and(?:\s+then)?\s+|,\s*then\s+|;\s*/i);
  // The literal tier guard is not a dedicated workflow generator. Preserve
  // independently expressed non-creation clauses for the shared planner.
  // Do not split quoted names or reinterpret conditional/negated clauses.
  if (pieces.length >= 2 && pieces.length <= 8 && !/["“”]/u.test(text) &&
      !/\b(?:if|unless|when|after|before|once|otherwise|except|without|never|not|don't|instead)\b/i.test(text)) {
    const tasks: ExplicitCreation[] = [];
    const remainingClauses: string[] = [];
    for (const raw of pieces) {
      const part = raw.trim();
      const task = parseCreationPart(part, tasks.length === 0);
      if (task && (task.tier || CREATE.test(part) && TASK_PREFIX.test(part.replace(CREATE, "")))) tasks.push(task);
      else remainingClauses.push(part);
    }
    if (tasks.length && tasks.length <= 4 && remainingClauses.length &&
        remainingClauses.every(part => /^(?:start|begin|pause|resume|stop|hold|play|next|previous|set|increase|decrease|extend|shorten|turn on|turn off|enable|disable|show|what|how much)\b/i.test(part) &&
          /\b(?:focus|timer|music|playlist|track|song|volume|ambience|rain|ocean|wind|fire)\b/i.test(part)) &&
        new Set(tasks.map(task => key(task.title))).size === tasks.length) {
      return { kind: "create", tasks, remainingClauses };
    }
  }
  if (!tiered) return null;
  const namedBatch = (text.match(/\b(?:create|add|make)\s+(?:(?:a|another|one|new)\s+)?(?:task|quest)\b/gi)?.length ?? 0) > 1 ||
    Boolean(parseCreationPart(pieces[0].trim(), true)?.tier);
  const clarify = { kind: "clarify" as const, reply: "Please specify each task's exact title and tier in a separate clause. No tasks have been created." };
  if (pieces.length < 2 || pieces.length > 4) return namedBatch ? clarify : null;
  const tasks = pieces.map((part, index) => parseCreationPart(part.trim(), index === 0));
  if (tasks.some(task => !task?.tier)) return namedBatch ? clarify : null;
  const resolved = tasks as ExplicitCreation[];
  if (new Set(resolved.map(task => key(task.title))).size !== resolved.length) {
    return { kind: "clarify", reply: "You named the same task more than once. Please clarify whether you want distinct tasks. No tasks have been created." };
  }
  return { kind: "create", tasks: resolved };
}

type CreationHistoryTurn = { role: "user" | "assistant"; content: string };

function pendingCreationTitles(message: string): ExplicitCreation[] | null {
  const assignment = /(?:,|;|\s)\s*(?:assign|give|set)\s+(?:one|either|each)\b|(?:,|;|\s)\s*(?:ek|एक)\s+(?:ko|को)\s+.{0,100}\b(?:tier|priority)\b/iu.exec(message);
  if (!assignment) return null;
  let prefix = message.slice(0, assignment.index).trim().replace(/[,;]+$/, "").trim();
  prefix = prefix.replace(/\s+(?:(?:ke|ka)\s+)?(?:tasks?|quests?|टास्क)\s+(?:banao|bana\s+do|बनाओ|बना\s+दो)$/iu, "").trim();
  const pieces = prefix.split(/\s+(?:and|aur|और)\s+/iu);
  if (pieces.length < 2 || pieces.length > 4) return null;
  const titles = pieces.map(piece => parseCreationPart(piece, false));
  if (titles.some(task => !task || task.tier)) return null;
  const resolved = titles as ExplicitCreation[];
  if (new Set(resolved.map(task => key(task.title))).size !== resolved.length) return null;
  return resolved;
}

function creationClarificationAnswer(tasks: ExplicitCreation[], answer: string): ExplicitCreation[] | null {
  if (!answer || answer.length > 800 || /[\r\n\u0000-\u001f\u007f?]/.test(answer) ||
      /\b(?:if|unless|when|after|once|then|otherwise|agar|jab|mat|nahi|nahin)\b|(?:अगर|जब|मत|नहीं)/iu.test(answer)) return null;
  const clauses = answer.trim().split(/\s+(?:and|aur|और)\s+|[,;]\s*/iu).map(part => part.trim()).filter(Boolean);
  if (clauses.length !== tasks.length) return null;
  const matched = new Set<string>();
  const resolved: ExplicitCreation[] = [];
  for (const clause of clauses) {
    const normalized = key(clause);
    const candidates = tasks.filter(task => normalized.includes(key(task.title)));
    const tiers = [...clause.matchAll(/\b(?:tier|priority)\s*([SABC])\b/giu)];
    if (candidates.length !== 1 || tiers.length !== 1) return null;
    const task = candidates[0];
    const title = key(task.title);
    if (matched.has(title)) return null;
    const residue = normalized.replace(title, " ")
      .replace(/\b(?:tier|priority)\s*[sabc]\b/giu, " ")
      .replace(/\b(?:ko|as|is|to|for|the|ka|ki|ke)\b|(?:को|का|की|के)/giu, " ")
      .replace(/[,:;.!]+/g, " ").trim();
    if (residue) return null;
    matched.add(title);
    resolved.push({ ...task, tier: tiers[0][1].toUpperCase() as ExplicitCreation["tier"] });
  }
  return matched.size === tasks.length ? resolved : null;
}

/** Bind an answer only to the immediately preceding, explicit two-to-four-task
 * tier clarification. History cannot authorize a new write by itself. */
export function resolveCreationClarification(history: readonly CreationHistoryTurn[], message: string): CreationIntent | null {
  if (explicitCreationIntent(message)) return null;
  const assistant = history.at(-1);
  const request = history.at(-2);
  if (assistant?.role !== "assistant" || request?.role !== "user" ||
      !/Which task should receive each tier\?|Please state each task's exact title and tier in its own clause\./i.test(assistant.content) ||
      explicitCreationIntent(request.content)?.kind !== "clarify") return null;
  const titles = pendingCreationTitles(request.content);
  const tasks = titles && creationClarificationAnswer(titles, message);
  return tasks ? { kind: "create", tasks } : null;
}

/** Turn a strictly bound follow-up into a complete current request for the server.
 * Separators and quoted literal titles keep the normal shared server validator in charge. */
export function creationIntentRequest(intent: CreationIntent | null): string | null {
  if (!intent || intent.kind !== "create" || intent.remainingClauses?.length || intent.tasks.length < 2 || intent.tasks.length > 4 ||
      intent.tasks.some(task => !task.tier || task.onlyIfAbsent)) return null;
  return intent.tasks.map(task => `Create a task called "${task.title}" as Tier ${task.tier}${task.type === "BACKLOG" ? " in my backlog" : ""}`)
    .join("; ");
}

/** Do not reduce an unsupported conditional/event-triggered mutation to an
 * immediate action. Existing reviewed local workflows are routed by their own
 * explicit admission before this conservative multilingual boundary. */
export function unresolvedMutationConstraint(message: string): boolean {
  const text = tidy(message);
  const hasAction = /\b(?:create|add|make|delete|remove|complete|finish|update|move|rename|set|change|start|pause|resume|stop|enable|disable|mark|schedule|remind|run|banao|bana\s+do|karo|kar\s+do)\b|(?:बनाओ|बना\s+दो|करो|कर\s+दो|हटाओ|पूरा\s+करो)/iu.test(text);
  const appDomain = /\b(?:tasks?|quests?|habits?|backlog|dump|focus|timer|reminders?|routines?|music|priority|tiers?|task|kaam|habit|yaad\s+dilao)\b|(?:टास्क|काम|आदत|रिमाइंडर|फोकस|प्राथमिकता|बैकलॉग)/iu.test(text);
  const condition = /\b(?:if|unless|provided that|only when|as soon as)\b/i.test(text) ||
    /\b(?:when|once|after)\b.{0,100}\b(?:finish(?:es|ed)?|ends?|complet(?:e|es|ed|ion)|expires?|reaches?)\b/i.test(text) ||
    /\b(?:agar|jab|baad\s+mein|jaise\s+hi|sirf\s+tab)\b|(?:अगर|जब|बाद\s+में|जैसे\s+ही|तभी)/iu.test(text);
  return hasAction && appDomain && condition && explicitCreationIntent(message)?.kind !== "create";
}

/** The parsed literal evidence must match the entire provider plan. No extra
 * inputs, omitted names, swapped tiers, unasked conditions or partial batches. */
export function creationPlanMismatch(intent: CreationIntent | null, steps: ReadonlyArray<{ capabilityId: string; input: Record<string, unknown>; dependsOn: readonly string[] }>): string | null {
  if (!intent || intent.kind !== "create") {
    return steps.some(step => Object.hasOwn(step.input, "onlyIfAbsent")) ? "A conditional creation must be explicitly requested with the exact task title." : null;
  }
  const creations = steps.filter(step => step.capabilityId === "tasks.create");
  if (creations.length !== intent.tasks.length || creations.some(step => step.dependsOn.length) ||
      (!intent.remainingClauses?.length && steps.length !== creations.length)) {
    return "Include every named task in one complete creation plan, without extra actions.";
  }
  const pending = new Map(intent.tasks.map(task => [key(task.title), task]));
  for (const step of creations) {
    const args = step.input;
    const task = typeof args.title === "string" ? pending.get(key(args.title)) : undefined;
    if (!task || Object.keys(args).some(field => !["title", "tier", "type", "onlyIfAbsent"].includes(field)) ||
        (args.type ?? "DAILY") !== task.type || args.tier !== task.tier || args.onlyIfAbsent !== task.onlyIfAbsent) {
      return "A proposed title, tier, destination or condition does not match the request. Please clarify before creating tasks.";
    }
    pending.delete(key(task.title));
  }
  return pending.size ? "The plan omitted a requested task." : null;
}
