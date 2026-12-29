import { explicitCreationIntent, unresolvedMutationConstraint } from "./compositionIntent";
import { explicitTaskCopyBatch, explicitTaskCopyRequest, type TaskCopyDestination } from "./taskDuplication";
import type { ReviewedBatch } from "./compoundEdit";
type Day = "today" | "tomorrow";
type List = Day | "overdue" | "backlog" | "habits" | "all";
type SearchList = "all" | "backlog" | "habits";

export type LocalCommand =
  | ReviewedBatch
  | { kind: "compound"; actions: Array<Extract<LocalCommand, { kind: "create" | "duplicate" | "rename" | "prioritize" }>> }
  | { kind: "clarifyInventory"; prompt: string }
  | { kind: "help" | "progress" | "next" | "greet" | "thanks" | "syncStatus" | "workflowStatus" | "retrySync" }
  | { kind: "list"; list: List }
  | { kind: "list"; list: "weekday"; weekday: number; nextWeek: boolean }
  | { kind: "search"; query: string; list: SearchList | "today" | "tomorrow" | "overdue";
      status?: "open" | "completed" | "all"; tier?: "S" | "A" | "B" | "C";
      category?: "DEV" | "ACADEMICS" | "HEALTH" | "LIFE"; sortBy?: "priority" | "deadline" | "schedule" | "title" | "newest"; titlesOnly?: boolean }
  | { kind: "create"; title: string; list: Day | "backlog" | "daily habit" | "weekly habit"; repeatDays?: string }
  | { kind: "duplicate"; title: string; destination: TaskCopyDestination }
  | { kind: "editFields"; target: string; updates: {
      venue?: string | null; allocatedDuration?: number | null; frequency?: number;
      scheduledDate?: string | null; deadlineTime?: string | null;
    } }
  | { kind: "move"; target: string; day: Day }
  | { kind: "repeat"; target: string; repeatDays: string }
  | { kind: "skipOccurrence" | "restoreOccurrence"; target: string; occurrenceDate?: string }
  | { kind: "details"; target: string }
  | { kind: "rename"; target: string; title: string }
  | { kind: "prioritize"; target: string; tier: "S" | "A" | "B" | "C" }
  | { kind: "complete" | "undo" | "delete"; target: string };

export type LocalInterpretation = {
  intent: "single" | "compound" | "unresolved";
  actions: LocalCommand[];
  unresolvedClauses: string[];
  entities: string[];
  constraints: string[];
  clauses: Array<{ text: string; action: LocalCommand | null; entities: string[]; constraints: string[]; executable: boolean }>;
};

export type LocalFollowUpIntent = "what-changed" | "why-recommendation" | null;

/** Classify short follow-ups against the immediately preceding local turn. */
export function classifyLocalFollowUp(value: string): LocalFollowUpIntent {
  const text = value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const asksWhy = /\bwhy\b/.test(text) &&
    (/\b(?:recommend(?:ed|ation)?|suggest(?:ed|ion)?|choose|chose|pick|picked)\b/.test(text) ||
      /^why (?:that|this) (?:one|task|option)$/.test(text));
  if (asksWhy) return "why-recommendation";
  const asksWhatChanged = /\bwhat\b/.test(text) &&
    /\b(?:change|changed|changes|update|updated|updates|do|did|happen|saved?)\b/.test(text) &&
    (/\b(?:you|just|previous|previously|last|reply|response|earlier)\b/.test(text) ||
      /^what changed$/.test(text));
  return asksWhatChanged ? "what-changed" : null;
}

export function formatLocalChangeFollowUp(lastLocalAction?: string, lastLocalResponse?: string): string | null {
  if (lastLocalAction) return `My last local action was: ${lastLocalAction}`;
  if (lastLocalResponse) return `My previous local reply was: ${lastLocalResponse}`;
  return null;
}

export type LocalTaskMetadataChange = { taskId: string; expectedVersion: number; title?: string; tier?: "S" | "A" | "B" | "C" };

/** Resolve every metadata clause to a unique cached task before any local mutation is queued. */
export function resolveLocalTaskMetadataUpdates(
  actions: Array<Extract<LocalCommand, { kind: "rename" | "prioritize" }>>,
  tasks: Array<{ id: string; title: string; version: number }>,
): { updates: LocalTaskMetadataChange[] } | { error: "unsupported" | "missing_or_ambiguous" | "conflicting"; target?: string } {
  if (!actions.length || actions.length > 4) return { error: "unsupported" };
  const grouped = new Map<string, { task: { id: string; title: string; version: number }; title?: string; tier?: "S" | "A" | "B" | "C" }>();
  for (const action of actions) {
    const target = action.target.normalize("NFKC").toLocaleLowerCase().trim().replace(/\s+/g, " ");
    const matches = tasks.filter(task => task.title.normalize("NFKC").toLocaleLowerCase().trim().replace(/\s+/g, " ") === target);
    if (matches.length !== 1) return { error: "missing_or_ambiguous", target: action.target };
    const task = matches[0];
    if (!task.id || !Number.isSafeInteger(task.version)) return { error: "unsupported" };
    const entry = grouped.get(task.id) ?? { task };
    const key = action.kind === "rename" ? "title" : "tier";
    const value = action.kind === "rename" ? action.title.trim() : action.tier;
    if (key === "title" && (typeof value !== "string" || !value || value.length > 200) ||
        key === "tier" && value !== "S" && value !== "A" && value !== "B" && value !== "C") return { error: "unsupported" };
    if (key === "title" && entry.title !== undefined && entry.title !== value ||
        key === "tier" && entry.tier !== undefined && entry.tier !== value) return { error: "conflicting", target: task.title };
    if (key === "title") entry.title = value as string;
    else entry.tier = value as "S" | "A" | "B" | "C";
    grouped.set(task.id, entry);
  }
  return { updates: [...grouped.values()].map(({ task, title, tier }) => ({ taskId: task.id, expectedVersion: task.version,
    ...(title !== undefined && { title }), ...(tier !== undefined && { tier }) })) };
}

/** Parse a bounded compound request only when every clause independently maps to a supported command. */
export function interpretLocalRequest(input: string): LocalInterpretation {
  if (explicitCreationIntent(input) || unresolvedMutationConstraint(input)) {
    return { intent: "unresolved", actions: [], unresolvedClauses: [input], entities: [], constraints: [],
      clauses: [{ text: input, action: null, entities: [], constraints: [], executable: false }] };
  }
  const previousPromptCorrection = PREVIOUS_PROMPT_CORRECTION.exec(input.trim());
  if (previousPromptCorrection) {
    const corrected = interpretLocalRequest(previousPromptCorrection[1]);
    if (corrected.intent !== "unresolved" && corrected.actions.length > 0 &&
        corrected.actions.every(action => LOCAL_READ_COMMANDS.has(action.kind))) return corrected;
  }
  const normalized = normalizeUtterance(input);
  const pieces = splitLocalClauses(normalized).flatMap(text => {
    const multiple = parseCoordinatedTaskCreation(text);
    return multiple ? multiple.map(action => ({ text: action.title, action })) : [{ text, action: parseLocalCommand(text) }];
  });
  const resolved = pieces.flatMap(item => item.action ? [item.action] : []);
  const allCreates = resolved.length > 0 && resolved.every(item => item.kind === "create");
  const allMetadataUpdates = resolved.length > 0 && resolved.every(item => item.kind === "rename" || item.kind === "prioritize");
  const taskCreateAndMetadataUpdates = resolved.length > 0 &&
    resolved.every(item => item.kind === "create" || item.kind === "rename" || item.kind === "prioritize") &&
    resolved.some(item => item.kind === "create") && resolved.some(item => item.kind === "rename" || item.kind === "prioritize");
  // A phrase such as “create a 25-minute reading habit” must not fall through
  // the generic task parser as a one-off task title. The user asked for a
  // recurring habit, which needs recurrence details and a weekly-task shape.
  const ambiguousHabitClauses = pieces.filter(item => item.action?.kind === "create" &&
    item.action.list !== "daily habit" && item.action.list !== "weekly habit" &&
    /\bhabit\b/i.test(item.text) && !/\b(?:task|quest)\s+(?:called|named)\b/i.test(item.text));
  const ambiguousHabitText = new Set(ambiguousHabitClauses.map(item => item.text));
  const unresolvedClauses = pieces.filter(item => !item.action || ambiguousHabitText.has(item.text)).map(item => item.text);
  const negatedOrExcepted = hasNegationOrException(normalized);
  const completeSingle = pieces.length === 1 && resolved.length === 1 && unresolvedClauses.length === 0 && !negatedOrExcepted;
  const supportedCompound = resolved.length === pieces.length && unresolvedClauses.length === 0 && resolved.length > 1 && pieces.length <= 4 &&
    (allCreates || allMetadataUpdates || taskCreateAndMetadataUpdates) && !negatedOrExcepted;
  const supported = completeSingle || supportedCompound;
  const clauseEntities = (action: LocalCommand | null) => action ? action.kind === "create" ? [action.title] : "target" in action ? [action.target] : [] : [];
  const clauseConstraints = (text: string) => text.match(/\b(?:today|tomorrow|backlog|daily|weekly|every\s+[a-z, ]+)\b/gi) ?? [];
  const clauses = pieces.map(item => ({ text: item.text, action: item.action, entities: clauseEntities(item.action),
    constraints: clauseConstraints(item.text), executable: supported }));
  const constraints = clauses.flatMap(item => item.constraints);
  const entities = resolved.flatMap(item => item.kind === "create" ? [item.title] : "target" in item ? [item.target] : []);
  if (supported) return { intent: resolved.length > 1 ? "compound" : "single", actions: resolved, unresolvedClauses: [], entities, constraints, clauses };
  const unresolved = resolved.length === 0 || pieces.length > 1 || unresolvedClauses.length > 0 || negatedOrExcepted;
  if (unresolved) return { intent: "unresolved", actions: [], unresolvedClauses: pieces.map(item => item.text), entities, constraints, clauses };
  return { intent: "single", actions: resolved, unresolvedClauses: [], entities, constraints, clauses };
}

function splitLocalClauses(value: string) {
  return value.split(/\s*(?:;|\bthen\b|\band also\b|\balso\b|\bplus\b|\band\s+(?=(?:add|create|make|new|put|drop|save|move|complete|finish|rename|delete|remove|set|change|skip|restore)\b))\s*/i)
    .map(part => part.trim()).filter(Boolean);
}

function hasNegationOrException(value: string) {
  return /\b(?:don't|do not|never|without|except|unless|but)\b/i.test(value) ||
    /\bnot\s+(?:add|create|make|move|complete|finish|delete|remove|rename|set|change|skip|restore|save|schedule|start|pause|resume|stop)\b/i.test(value);
}

function parseCoordinatedTaskCreation(value: string): Array<Extract<LocalCommand, { kind: "create" }>> | null {
  const match = value.match(/^(?:add|create|make|new)\s+(two|three|four|2|3|4)\s+(?:new\s+)?(?:tasks?|quests?)\s*(?:(?:called|named)\s+|[:,]\s*)?(.+?)(?:\s+(?:to|in|into|for)\s+(?:my\s+)?(backlog|brain dump|today|tomorrow))?$/i);
  if (!match) return null;
  const count = Number(({ two: 2, three: 3, four: 4 } as Record<string, number>)[match[1].toLowerCase()] ?? match[1]);
  const titles = match[2].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(unquote).filter(Boolean);
  if (titles.length !== count || titles.some(title => title.length > 200 || /^(?:and|or|then|not)$/i.test(title))) return null;
  if (titles.some(title => /\b(?:to|in|into|for)\s+(?:my\s+)?(?:backlog|brain dump|today|tomorrow)\b/i.test(title))) return null;
  const destination = match[3]?.toLowerCase();
  const list = destination === "backlog" || destination === "brain dump" ? "backlog" : destination === "tomorrow" ? "tomorrow" : "today";
  return titles.map(title => ({ kind: "create", title, list }));
}

export const COMMAND_HELP = [
  "Show today's tasks, show overdue tasks, or ask “What should I work on next?”",
  "Ask “What classes do I have Monday?” to check a cached timetable day, or say “next Monday” for the following week.",
  "Show my habits to list recurring habits.",
  "Ask “show details for Software Engineering” to inspect a task, including its notes, venue, schedule and progress.",
  "Copy a named task to Dump, Today, or Habits; copies are queued offline and checked for schedule conflicts.",
  "Set or clear a task venue, set its duration in minutes, or change its repetition count.",
  "Find tasks about networks, or search the backlog for project notes (works offline on this device).",
  "Filter or sort cached tasks: “show completed tasks,” “show S-tier tasks,” or “sort my tasks by deadline.”",
  "Ask “what hasn't synced?” to review locally queued task changes, or “workflow status” for the latest reviewed multi-task edits.",
  "If the connection is back, ask “try syncing my changes again.” Conflicts still need review in the sync panel.",
  "Add a task called Finish assignment for tomorrow, create a daily habit called Read, or create a habit called Gym every Monday, Wednesday, Friday.",
  "Change habit Gym to Mondays and Wednesdays, weekdays, or weekends to update its repeat days.",
  "Move Finish assignment to tomorrow, complete Finish assignment, or undo completion of Finish assignment.",
  "Set Finish assignment to high priority, rename it by its full title, or ask to delete it.",
  "On mobile, open Focus, start or pause a focus timer, play or pause music, skip a track, or turn rain/fire/wind/ocean ambience on or off.",
  "Use dark mode or a named theme to change the appearance.",
].join("\n");

function unquote(value: string) {
  return value.trim().replace(/^["“](.+)["”]$/, "$1").trim();
}

/** Resolve a read-only backlog intent from domain and discourse cues, not a fixed full sentence. */
function inferBacklogRead(input: string): LocalCommand | null {
  const phrase = normalizeUtterance(input).toLowerCase().replace(/[?!.,]+$/g, "").trim();
  if (!/\b(?:backlog|brain dump|saved tasks|saved for later|put aside|for later)\b/.test(phrase)) return null;
  // Backlog reads may use a wider range of conversational verbs, but any
  // mutation or chained clause must be handled by entity-aware routing.
  if (/\b(?:add|create|make|new|put|drop|save|move|reschedule|complete|finish|delete|remove|rename|change|set|mark|archive|clear|empty|convert|turn)\b/.test(phrase) &&
    !/\bwhat (?:have|did) i put aside\b/.test(phrase)) return null;
  if (!/\b(?:show|list|find|search|what|which|anything|everything|tasks?|work|items?|have|got|need|left|in|from|on|any|pull|up|waiting|aside)\b/.test(phrase)) return null;
  if (/\b(?:how many|count|number of)\b/.test(phrase)) return { kind: "search", query: "", list: "backlog" };
  return { kind: "list", list: "backlog" };
}

/** Read a task inventory/count request without routing simple, offline facts to a model. */
function inferTaskInventoryRead(input: string): LocalCommand | null {
  const phrase = normalizeUtterance(input).toLowerCase().replace(/[?!.,]+$/g, "").trim();
  if (/\b(?:add|create|make|new|put|drop|save|move|reschedule|complete|finish|delete|remove|rename|change|set|mark|skip|restore|schedule|start|pause|resume|stop)\b/.test(phrase)) return null;
  const countRequest = /\b(?:how many|count|number of)\b/.test(phrase);
  const titleRequest = /\b(?:titles?|names?)\b/.test(phrase);
  const inventoryRequest = /\b(?:show|list|give|tell|what|which|have|got|open|pending|completed|done|total|all)\b/.test(phrase);
  if (!countRequest && !(titleRequest && inventoryRequest)) return null;
  const taskInventory = /\b(?:tasks?|quests?|to-dos?)\b/.test(phrase);
  const teamInventory = /\bteams?\b/.test(phrase);
  if (teamInventory && !taskInventory && /\b(?:open|pending|completed|done)\b/.test(phrase)) {
    return { kind: "clarifyInventory", prompt: "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names." };
  }
  if (!taskInventory) return null;
  const status = /\b(?:completed|done)\b/.test(phrase) ? "completed" as const :
    /\b(?:all|total)\b/.test(phrase) ? "all" as const : "open" as const;
  const titlesOnly = titleRequest && /\b(?:titles?|names?)\s+only\b/.test(phrase);
  return { kind: "search", query: "", list: "all", status, ...(titlesOnly && { titlesOnly: true }) };
}

/** Resolve a clear, read-only agenda question from date and question intent cues. */
function inferAgendaRead(input: string): LocalCommand | null {
  const phrase = normalizeUtterance(input).toLowerCase().replace(/[?!.,]+$/g, "").trim();
  if (/\b(?:add|create|make|new|put|drop|save|move|reschedule|complete|finish|delete|remove|rename|change|set|mark|start|schedule)\b/.test(phrase)) return null;
  const question = /\b(?:what|which|anything|any|show|list|check|how|do i|am i|what's|what is|tell me)\b/.test(phrase);
  if (!question) return null;
  if (/\b(?:overdue|late|past due)\b/.test(phrase)) return { kind: "list", list: "overdue" };
  const day = phrase.match(/\b(today|tomorrow)\b/);
  if (!day || !/\b(?:task|work|plan|agenda|list|due|left|coming up|plate|scheduled|planned|have|need|look|day)\b/.test(phrase)) return null;
  return { kind: "list", list: day[1] as Day };
}

function parseWeekdaySelection(input: string): string | null {
  if (/^(?:every\s+day|daily|all\s+(?:7|seven)\s+days(?:\s+of\s+the\s+week)?|across\s+all\s+(?:7|seven)\s+days(?:\s+of\s+the\s+week)?)$/i.test(input.trim())) {
    return "0,1,2,3,4,5,6";
  }
  const days: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const tokens = input.toLowerCase().replace(/\bevery\b/g, " ").replace(/\ball days\b/g, "weekdays weekend")
    .replace(/&/g, " and ").replace(/\band\b/g, ",").split(/[\s,]+/)
    .map(token => token.replace(/[^a-z]/g, "")).filter(Boolean);
  if (!tokens.length) return null;
  const selected = new Set<number>();
  for (const token of tokens) {
    if (token === "weekday" || token === "weekdays") { [1, 2, 3, 4, 5].forEach(day => selected.add(day)); continue; }
    if (token === "weekend" || token === "weekends") { [0, 6].forEach(day => selected.add(day)); continue; }
    const short = token.replace(/s$/, "").slice(0, 3);
    if (!(short in days)) return null;
    selected.add(days[short]);
  }
  return [...selected].sort((a, b) => a - b).join(",");
}

export function normalizeUtterance(input: string) {
  return input.trim().replace(/^(?:(?:hey git\s*(?:gud|good)|(?:hey\s+)?(?:skar|nova))[,!]?\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, "")
    .replace(/^(?:(?:actually|correction|what i meant was|i wanted to say|i meant)\s*[:,]?\s*)/i, "")
    .replace(/[.!?]+$/, "").replace(/,?\s+please$/i, "").trim();
}

export function isRepeatResponseRequest(input: string) {
  return /^(?:repeat(?: that| yourself| your last (?:answer|response)| the last (?:answer|response))?|say that again|one more time|what was that|what did you say)$/i
    .test(normalizeUtterance(input));
}

/** Local speech-control phrases. Keep the matcher narrow so task commands are not swallowed. */
export function isStopSpeakingRequest(input: string) {
  return /^(?:stop (?:talking|speaking)|be quiet|quiet|that's enough|that is enough|pause (?:your )?(?:voice|speech|talking))$/i
    .test(normalizeUtterance(input));
}

export function isWaitRequest(input: string) {
  return /^(?:wait|hold on|one moment|give me a moment|pause there)$/i.test(normalizeUtterance(input));
}

export function isContinueSpeakingRequest(input: string) {
  return /^(?:continue|go on|carry on|resume speaking|keep going)$/i.test(normalizeUtterance(input));
}

/** Resolve a weekday to its next occurrence, or the occurrence after that when explicitly asked for next week. */
export function resolveWeekdayDate(now: Date, weekday: number, nextWeek = false) {
  const date = new Date(now);
  const delta = (weekday - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + delta + (nextWeek ? 7 : 0));
  return date;
}

export type NavigationDestination = "today" | "tasks" | "habits" | "backlog" | "focus" | "analysis" | "fam" | "assistant" | "settings";

export interface ThemeOption { id: string; name: string }
export type AppearanceCommand = { kind: "wallpaper" | "characterAnimations"; enabled: boolean };

/** Resolve only explicit theme-selection phrases whose full name is in the supplied catalog. */
export function parseThemeCommand(input: string, themes: readonly ThemeOption[]) {
  const command = normalizeUtterance(input).toLowerCase();
  if (/\b(?:do not|don't|never|without|mat|nahi|nahin)\b|(?:नहीं|मत)/iu.test(command) ||
    (/\b(?:backlog|brain dump)\b/i.test(command) && /\b(?:delete|remove|complete|finish|rename|change|set|move)\b/i.test(command)) ||
    /\b(?:and then|then|but|except|unless|aur)\s+(?:use|switch|change|set|theme)\b|और\s+(?:theme|थीम)/iu.test(command)) return null;
  const selection = command.match(/^(?:use|apply) (?:the )?(?:theme )?(.+)$/i) ??
    command.match(/^(?:switch|change|set) (?:the )?(?:theme|appearance) to (.+)$/i) ??
    command.match(/^(?:switch|change) to (?:the )?theme (.+)$/i) ??
    command.match(/^(?:switch|change) to (.+?)(?: theme)?$/i) ??
    command.match(/^set appearance to (.+)$/i) ??
    command.match(/^(?:theme|थीम)\s+(?:ko|को)\s+(.+?)\s+(?:pe|par|पर)\s+(?:set\s+karo|set\s+kar\s+do|lagao|लागाओ|लगाओ|सेट\s+करो)$/iu);
  if (!selection) return null;
  const requested = unquote(selection[1].replace(/\s+theme$/i, "").trim()).toLocaleLowerCase();
  const match = themes.find(theme => theme.id.toLocaleLowerCase() === requested) ??
    themes.find(theme => theme.name.toLocaleLowerCase() === requested);
  return match ? { id: match.id, name: match.name } : null;
}

/** Accept only explicit on/off requests for settings already exposed by the app. */
export function parseAppearanceCommand(input: string): AppearanceCommand | null {
  const command = normalizeUtterance(input).toLowerCase();
  if (/\b(?:do not|don't|never|without|mat|nahi|nahin)\b|(?:नहीं|मत)/iu.test(command) ||
    /\b(?:and then|then|but|except|unless|aur)\s+(?:show|hide|enable|disable|turn|start|stop|reduce|lower|wallpaper|animation)\b|और\s+(?:wallpaper|वॉलपेपर|animation|एनिमेशन)/iu.test(command)) return null;
  if (/^(?:show|enable|turn on) (?:the )?(?:theme )?wallpapers?$/i.test(command)) return { kind: "wallpaper", enabled: true };
  if (/^(?:hide|disable|turn off) (?:the )?(?:theme )?wallpapers?$/i.test(command)) return { kind: "wallpaper", enabled: false };
  if (/^(?:(?:theme )?wallpaper (?:dikhao|dikha do|dikhāo|dikhā do)|(?:वॉलपेपर|थीम वॉलपेपर) दिखाओ|(?:theme )?wallpapers? (?:show|on) karo)$/iu.test(command)) return { kind: "wallpaper", enabled: true };
  if (/^(?:(?:theme )?wallpaper (?:chhupao|chhupa do|band karo)|(?:वॉलपेपर|थीम वॉलपेपर) (?:छुपाओ|छुपा दो|बंद करो)|(?:theme )?wallpapers? (?:hide|off) karo)$/iu.test(command)) return { kind: "wallpaper", enabled: false };
  if (/^(?:enable|turn on|start) (?:the )?(?:character )?animations?$/i.test(command) ||
    /^animate (?:the )?characters$/i.test(command) ||
    /^(?:character )?animations? (?:chalu|shuru) karo$|^(?:characters? animate karo|characters? ko animate karo)$/iu.test(command) ||
    /^(?:character )?एनिमेशन (?:चालू|शुरू) करो$/u.test(command)) return { kind: "characterAnimations", enabled: true };
  if (/^(?:disable|turn off|stop) (?:the )?(?:character )?animations?$/i.test(command) ||
    /^(?:reduce|lower) (?:the )?(?:character )?animations?(?: for (?:a )?low[- ]end device)?$/i.test(command)) {
    return { kind: "characterAnimations", enabled: false };
  }
  if (/^(?:character )?animations? (?:band|off) karo$|^(?:characters? animate karna band karo)$/iu.test(command) ||
    /^(?:character )?एनिमेशन बंद करो$/u.test(command)) return { kind: "characterAnimations", enabled: false };
  return null;
}

const navigationAliases: Record<NavigationDestination, string[]> = {
  today: ["today", "home", "overview", "dashboard"],
  tasks: ["tasks", "task", "quests", "quest"],
  habits: ["habits", "habit"],
  backlog: ["backlog", "dump", "brain dump"],
  focus: ["focus", "focus timer", "timer", "music", "audio"],
  analysis: ["analysis", "analytics", "stats", "statistics", "progress"],
  fam: ["fam", "family", "group", "community"],
  assistant: ["assistant", "nova", "skar", "chat"],
  settings: ["settings", "preferences", "appearance", "theme", "themes"],
};

/** Match only clear navigation requests so ordinary task language stays on its existing path. */
export function parseNavigationCommand(input: string): NavigationDestination | null {
  const phrase = normalizeUtterance(input).toLowerCase().replace(/[.!?]+$/, "").trim();
  const request = phrase.match(/^(?:open|show(?: me)?|go to|take me to|navigate to|switch to|bring up|let me see)\s+(.+)$/);
  if (!request) return null;
  const explicitPageCue = /\s+(?:tab|page|screen)$/.test(request[1]);
  const destination = request[1].replace(/\s+(?:tab|page|screen)$/, "").replace(/^(?:my|the)\s+/, "").trim();
  // “Show my task(s)” is a content request, and speech recognition often
  // drops the final plural marker. Require an explicit navigation verb or a
  // page cue before treating task aliases as navigation.
  if (["task", "tasks", "quest", "quests"].includes(destination) &&
      /^(?:show(?: me)?|let me see)\s+/.test(phrase) && !explicitPageCue) return null;
  const matches = (Object.entries(navigationAliases) as Array<[NavigationDestination, string[]]>)
    .filter(([, aliases]) => aliases.includes(destination));
  return matches.length === 1 ? matches[0][0] : null;
}

export function isReminderRequest(input: string) {
  return /^(?:remind me\b|set (?:a )?reminder\b|i need to remember\b)/i.test(normalizeUtterance(input));
}

export function isReminderListRequest(input: string) {
  return /^(?:(?:show|list|view|check|what are|what is|what's)\s+)?(?:my\s+)?(?:scheduled\s+)?reminders\s*\??$/i.test(normalizeUtterance(input));
}

/** Resolve a reminder cancellation only when the user names the reminder or explicitly asks to choose one. */
export function parseReminderCancellation(input: string): { title: string | null } | null {
  const phrase = normalizeUtterance(input).replace(/[?!.]+$/, "").trim();
  if (/\b(?:if|unless|when|after|before|and|then|or|not|never|instead of|also|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(phrase)) return null;
  const english = phrase.match(/^(?:cancel|remove|delete) (?:my )?(?:saved )?reminder(?: for| called| named)?(?:\s+(.+))?$/i);
  const hinglish = phrase.match(/^(?:(?:meri|mere|mera)\s+)?(?:reminder\s+)?(.+?)\s+(?:reminder\s+)?ko\s+(?:cancel|remove|delete|hata|hatana)\s+(?:kar\s+do|karo|do)$/i);
  const hindi = phrase.match(/^(?:(?:मेरी|मेरे|मेरा)\s+)?(?:reminder\s+)?(.+?)\s+(?:reminder\s+)?(?:को\s+)?(?:रद्द|हटा|मिटा)\s+कर\s+दो$/u);
  const match = english ?? hinglish ?? hindi;
  if (!match) return null;
  const title = match[1]?.trim().replace(/\s+reminder$/iu, "").replace(/^['“]|['”]$/g, "") ?? null;
  return { title: title && !/^(?:please|it|that)$/i.test(title) ? title : null };
}

function oneEditAway(left: string, right: string): boolean {
  if (left === right) return false;
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (left.length > right.length) i++;
    else if (right.length > left.length) j++;
    else { i++; j++; }
  }
  return edits + Number(i < left.length || j < right.length) <= 1;
}

const LOCAL_ACTION_VERBS = ["add", "create", "make", "new", "put", "drop", "save", "move", "shift", "reschedule",
  "complete", "finish", "mark", "check", "tick", "delete", "remove", "rename", "change", "set", "skip", "restore"];
const LOCAL_READ_COMMANDS = new Set(["list", "search", "next", "progress", "details", "syncStatus", "workflowStatus"]);
const PREVIOUS_PROMPT_CORRECTION = /^(?:i meant|actually|correction|what i meant was)\s+(.+?)\s+(?:in|on|from)\s+(?:my|the)\s+(?:last|previous|earlier)\s+(?:prompt|message|request)[.!?]*$/i;

function recoverLocalActionVerb(command: string): { parsed: LocalCommand; normalized: string } | null {
  const leadingVerb = command.match(/^([a-z]+)(\s+.+)$/i);
  if (!leadingVerb) return null;
  const candidates = LOCAL_ACTION_VERBS.filter(verb => oneEditAway(leadingVerb[1].toLowerCase(), verb))
    .map(verb => ({ verb, parsed: parseNormalizedLocalCommand(`${verb}${leadingVerb[2]}`, false) }))
    .filter((candidate): candidate is { verb: string; parsed: LocalCommand } => candidate.parsed !== null);
  const distinct = new Map(candidates.map(candidate => [JSON.stringify(candidate.parsed), candidate]));
  if (distinct.size !== 1) return null;
  const candidate = [...distinct.values()][0];
  return { parsed: candidate.parsed, normalized: `${candidate.verb}${leadingVerb[2]}` };
}

/** Return a corrected action phrase only when the local grammar has one unique
 * command interpretation after a single action-verb edit. */
export function recoverLocalActionVerbCorrection(input: string) {
  return recoverLocalActionVerb(normalizeUtterance(input));
}

export function reservedOfflineTaskCommand(input: string): boolean {
  return /^(?:prepare|create|cancel)\s+offline\s+task/i.test(input.trim());
}
export function parseLocalCommand(input: string): LocalCommand | null {
  if (explicitCreationIntent(input) || unresolvedMutationConstraint(input)) return null;
  const previousPromptCorrection = PREVIOUS_PROMPT_CORRECTION.exec(input.trim());
  if (previousPromptCorrection) {
    const intended = parseLocalCommand(previousPromptCorrection[1]);
    if (intended && LOCAL_READ_COMMANDS.has(intended.kind)) return intended;
  }
  return parseNormalizedLocalCommand(normalizeUtterance(input), true);
}

function parseTaskFieldEdit(command: string): Extract<LocalCommand, { kind: "editFields" }> | null {
  const localDateTime = (date: string, time = "12:00") => {
    const [hour, minute] = time.split(":").map(Number);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    const parsed = new Date(`${date}T${time}:00`);
    return Number.isFinite(parsed.getTime()) && parsed.getFullYear() === Number(date.slice(0, 4)) &&
      parsed.getMonth() + 1 === Number(date.slice(5, 7)) && parsed.getDate() === Number(date.slice(8, 10)) &&
      parsed.getHours() === hour && parsed.getMinutes() === minute
      ? parsed.toISOString() : null;
  };
  const venue = /^(?:set|change|update) (?:the )?venue for (?:task )?(.+?) to (.+)$/i.exec(command) ??
    /^(?:set|change|update) (?:task )?(.+?)['’]s venue to (.+)$/i.exec(command);
  if (venue) {
    const target = unquote(venue[1]), value = unquote(venue[2]);
    return target && target.length <= 120 && value && value.length <= 200 ? { kind: "editFields", target, updates: { venue: value } } : null;
  }
  const clearVenue = /^(?:clear|remove) (?:the )?venue for (?:task )?(.+)$/i.exec(command);
  if (clearVenue) {
    const target = unquote(clearVenue[1]);
    return target && target.length <= 120 ? { kind: "editFields", target, updates: { venue: null } } : null;
  }
  const duration = /^(?:set|change|update) (?:the )?(?:duration|minutes) for (?:task )?(.+?) to (\d{1,4})(?: minutes?)?$/i.exec(command);
  if (duration) {
    const target = unquote(duration[1]), minutes = Number(duration[2]);
    return target && target.length <= 120 && minutes >= 1 && minutes <= 1440
      ? { kind: "editFields", target, updates: { allocatedDuration: minutes } } : null;
  }
  const clearDuration = /^(?:clear|remove) (?:the )?(?:duration|minutes) for (?:task )?(.+)$/i.exec(command);
  if (clearDuration) {
    const target = unquote(clearDuration[1]);
    return target && target.length <= 120 ? { kind: "editFields", target, updates: { allocatedDuration: null } } : null;
  }
  const scheduleDate = /^(?:set|change|update) (?:the )?(?:scheduled day|schedule date) for (?:task )?(.+?) to (\d{4}-\d{2}-\d{2})$/i.exec(command);
  if (scheduleDate) {
    const target = unquote(scheduleDate[1]), date = localDateTime(scheduleDate[2]);
    return target && target.length <= 120 && date ? { kind: "editFields", target, updates: { scheduledDate: date } } : null;
  }
  const clearScheduleDate = /^(?:clear|remove) (?:the )?(?:scheduled day|schedule date) for (?:task )?(.+)$/i.exec(command);
  if (clearScheduleDate) {
    const target = unquote(clearScheduleDate[1]);
    return target && target.length <= 120 ? { kind: "editFields", target, updates: { scheduledDate: null } } : null;
  }
  const deadline = /^(?:set|change|update) (?:the )?deadline for (?:task )?(.+?) to (\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/i.exec(command);
  if (deadline) {
    const target = unquote(deadline[1]), date = localDateTime(deadline[2], deadline[3]);
    return target && target.length <= 120 && date ? { kind: "editFields", target, updates: { deadlineTime: date } } : null;
  }
  const clearDeadline = /^(?:clear|remove) (?:the )?deadline for (?:task )?(.+)$/i.exec(command);
  if (clearDeadline) {
    const target = unquote(clearDeadline[1]);
    return target && target.length <= 120 ? { kind: "editFields", target, updates: { deadlineTime: null } } : null;
  }
  const frequency = /^(?:set|change|update) (?:the )?(?:repetition count|repetitions|frequency) for (?:task )?(.+?) to (\d{1,2})$/i.exec(command);
  if (frequency) {
    const target = unquote(frequency[1]), count = Number(frequency[2]);
    return target && target.length <= 120 && count >= 1 && count <= 50
      ? { kind: "editFields", target, updates: { frequency: count } } : null;
  }
  const hinglishVenue = /^(.+?) ka venue (.+?) kar do$/i.exec(command);
  if (hinglishVenue) {
    const target = unquote(hinglishVenue[1]), value = unquote(hinglishVenue[2]);
    return target && target.length <= 120 && value && value.length <= 200
      ? { kind: "editFields", target, updates: { venue: value } } : null;
  }
  return null;
}

function parseNormalizedLocalCommand(command: string, allowTypoRecovery: boolean): LocalCommand | null {
  if (reservedOfflineTaskCommand(command)) return null;
  if (/^(?:(?:show|check)(?: me)? |what(?:['’]s| is) )?(?:(?:my|the) )?(?:latest |last )?workflow status$/i.test(command)) return {kind:"workflowStatus"};
  const copy = explicitTaskCopyRequest(command);
  if (copy) return { kind: "duplicate", ...copy };
  const copyBatch = explicitTaskCopyBatch(command);
  if (copyBatch.length) return { kind: "compound", actions: copyBatch.map(item => ({ kind: "duplicate", ...item })) };
  const fieldEdit = parseTaskFieldEdit(command);
  if (fieldEdit) return fieldEdit;
  const coordinated = parseCoordinatedTaskCreation(command);
  if (coordinated) return { kind: "compound", actions: coordinated };
  if (/^(?:add|create|make|new)\s+(?:two|three|four|\d+)\s+(?:new\s+)?(?:tasks?|quests?)\b/i.test(command)) return null;
  const clauses = splitLocalClauses(command);
  if (clauses.length > 1) {
    if (hasNegationOrException(command)) return null;
    const actions = clauses.flatMap(part => {
      const action = parseLocalCommand(part);
      return action?.kind === "compound" ? action.actions : [action];
    });
    const allCreates = actions.every((item): item is Extract<LocalCommand, { kind: "create" }> => item?.kind === "create");
    const allTaskCreations = actions.length > 0 && actions.every((item): item is Extract<LocalCommand, { kind: "create" | "duplicate" }> =>
      item?.kind === "create" || item?.kind === "duplicate");
    const allMetadataUpdates = actions.every((item): item is Extract<LocalCommand, { kind: "rename" | "prioritize" }> =>
      item?.kind === "rename" || item?.kind === "prioritize");
    const taskCreateAndMetadataUpdates = actions.every((item): item is Extract<LocalCommand, { kind: "create" | "rename" | "prioritize" }> =>
      item?.kind === "create" || item?.kind === "rename" || item?.kind === "prioritize") &&
      actions.some(item => item.kind === "create") && actions.some(item => item.kind === "rename" || item.kind === "prioritize");
    if (clauses.length <= 4 && (allCreates || allTaskCreations || allMetadataUpdates || taskCreateAndMetadataUpdates)) {
      return { kind: "compound", actions };
    }
    return null;
  }
  // A backlog-scoped lifecycle request needs entity resolution; never treat the
  // whole phrase as a task title for a destructive local fast path.
  if (/\b(?:backlog|brain dump)\b/i.test(command) &&
    /^(?:delete|remove|complete|finish|rename|change|set|move|archive|clear|empty)\b/i.test(command)) return null;
  // Fast paths must understand the whole utterance. Leave negation, exceptions,
  // and chained actions to clarification/online intent handling.
  if (hasNegationOrException(command) ||
    /\b(?:and then|then|but|except|unless)\s+(?:add|create|move|reschedule|push|shift|complete|finish|delete|remove|rename|set|make|start|pause|resume|stop|save|drop|put|plan|search|find|assign|learn|study|revise)\b/i.test(command) ||
    /\b(?:to|in|on) (?:my|the) (?:list|tasks)\b/i.test(command) ||
    /\b(?:routine|workflow|saved?\s+preferences?|preferences?|assistant\s+memory|skar\s+memory)\b/i.test(command) ||
    /\b(?:two|three|four|several|multiple|\d+)\s+(?:new\s+)?(?:tasks?|quests?)\b/i.test(command)) {
    return null;
  }
  if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: git\s*gud)?$/i.test(command)) return { kind: "greet" };
  if (/^(?:thanks|thank you|cheers|great thanks|nice)$/i.test(command)) return { kind: "thanks" };
  if (/^(?:help|commands|what can you do)$/i.test(command)) return { kind: "help" };
  if (/^(?:what should i (?:do|work on|tackle) (?:next|first)|what['’]s next|what(?:['’]s| is) my next task|where should i start|suggest (?:my next|a) task|give me something to work on)$/i.test(command)) return { kind: "next" };
  if (/^(?:show (?:me )?(?:my |the )?(?:progress|xp|level|streak)|how close am i to (?:my |the )?next level|how (?:am i doing|much xp do i have)|what['’]s my (?:level|streak))$/i.test(command)) {
    return { kind: "progress" };
  }
  const agenda = command.match(/^(?:what(?:['’]s| is) (?:on (?:my|the) (?:list|agenda)|due|coming up)|what (?:are my tasks|do i (?:need|have) to do)|do i have anything (?:due|planned)) (?:for )?(today|tomorrow)$/i);
  if (agenda) return { kind: "list", list: agenda[1].toLowerCase() as Day };
  if (/^(?:what|which) are my (?:open )?(?:tasks|quests|to-dos)$/i.test(command)) return { kind: "list", list: "all" };
  const weekdayNames: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
    sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
  };
  const weekdayToken = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)";
  const inventory = command.replace(/^(?:what|which) are (?:my|the) /i, "list my ").replace(/\?$/, "");
  const weekdayAgenda = inventory.match(new RegExp(`^(?:what(?:['’]s| is) (?:on (?:my |the )?(?:schedule|timetable|agenda)|planned|scheduled)|what (?:(?:classes|tasks) )?do i have|what (?:classes|tasks)|show(?: me)?|list)(?: (?:my|the))?(?: (?:classes|tasks|schedule|timetable|agenda))?(?: for| on)? (next )?${weekdayToken}(?:['’]s)?(?: tasks| classes)?\\??$`, "i")) ??
    command.match(new RegExp(`^(?:what|how) about (?:on )?(next )?${weekdayToken}\\??$`, "i")) ??
    command.match(new RegExp(`^(?:and )?(?:for|on) (next )?${weekdayToken}\\??$`, "i"));
  if (weekdayAgenda) {
    const weekday = weekdayAgenda[weekdayAgenda.length - 1].replace(/[?]+$/, "").replace(/['’]s$/, "").toLowerCase();
    const nextWeek = weekdayAgenda[weekdayAgenda.length - 2]?.toLowerCase() === "next ";
    return { kind: "list", list: "weekday", weekday: weekdayNames[weekday], nextWeek };
  }
  if (/^(?:what(?:['’]s| is) on (?:my )?plate today|show (?:me )?everything i need to do today|what(?:['’]s| is) due today|list what i have to do today)$/i.test(command)) {
    return { kind: "list", list: "today" };
  }
  if (/^(?:what(?:['’]s| is) overdue|am i behind on anything|which tasks are late)$/i.test(command)) return { kind: "list", list: "overdue" };
  if (/^(?:(?:what(?:['’]s| is| do i have) (?:left )?(?:for )?today)|(?:show|list) (?:me )?(?:my )?(?:today['’]s tasks|tasks (?:for )?today)|(?:my )?today['’]s tasks?)$/i.test(command)) {
    return { kind: "list", list: "today" };
  }
  if (/^(?:(?:try|retry) (?:sync(?:ing)?|upload(?:ing)?) (?:my )?(?:changes|tasks)(?: again)?|sync (?:my )?(?:pending )?(?:changes|tasks) again|upload (?:my )?(?:pending )?(?:changes|tasks))$/i.test(command)) {
    return { kind: "retrySync" };
  }
  const inferredAgenda = inferAgendaRead(command);
  if (inferredAgenda) return inferredAgenda;
  if (/^(?:(?:show|list|view) (?:me )?(?:my )?habits|what habits do i have|show (?:me )?my recurring habits)$/i.test(inventory)) {
    return { kind: "list", list: "habits" };
  }
  if (/^(?:(?:what|which)(?: tasks| changes)? (?:hasn't|has not|haven't|have not) synced|what(?:'s| is) waiting to sync|show (?:my )?(?:pending sync|unsynced changes|unsynced tasks)|is everything synced)$/i.test(command)) {
    return { kind: "syncStatus" };
  }
  const sortList = command.match(/^sort(?: my| the)? (tasks|quests|habits|backlog) by (priority|deadline|schedule|title|newest)$/i);
  if (sortList) {
    const listText = sortList[1].toLowerCase();
    return { kind: "search", query: "", list: listText === "habits" ? "habits" : listText === "backlog" ? "backlog" : "all",
      sortBy: sortList[2].toLowerCase() as "priority" | "deadline" | "schedule" | "title" | "newest" };
  }
  const filteredList = command.match(/^(?:show|list)(?: me)?(?: my| the)? (?:(open|pending|completed|done|all) )?(?:(?:tier )?([sabc])(?:[- ]tier)? )?(?:(dev|development|academic|academics|health|life) )?(tasks|quests|habits|backlog)(?: sorted by (priority|deadline|schedule|title|newest))?$/i);
  if (filteredList) {
    const [, statusText, tierText, categoryText, listText, sortBy] = filteredList;
    if (statusText || tierText || categoryText || sortBy) {
      const list = listText.toLowerCase();
      const category = categoryText?.toLowerCase();
      return { kind: "search", query: "", list: list === "habits" ? "habits" : list === "backlog" ? "backlog" : "all",
        ...(statusText && { status: statusText.toLowerCase() === "completed" || statusText.toLowerCase() === "done" ? "completed" as const : statusText.toLowerCase() === "all" ? "all" as const : "open" as const }),
        ...(tierText && { tier: tierText.toUpperCase() as "S" | "A" | "B" | "C" }),
        ...(categoryText && { category: category === "dev" || category === "development" ? "DEV" as const : category === "academic" || category === "academics" ? "ACADEMICS" as const : category.toUpperCase() as "HEALTH" | "LIFE" }),
        ...(sortBy && { sortBy: sortBy.toLowerCase() as "priority" | "deadline" | "schedule" | "title" | "newest" }),
      };
    }
  }
  const searchIn = command.match(/^search (?:my |the )?(tasks|backlog|habits) (?:for|about|matching) (.+)$/i);
  const find = command.match(/^find (?:me )?(?:my )?(?:tasks? )?(?:about|for|matching) (.+)$/i);
  const look = command.match(/^look for (.+) in (?:my |the )?(tasks|backlog|habits)$/i);
  if (searchIn || find || look) {
    const listText = (searchIn?.[1] ?? look?.[2] ?? "tasks").toLowerCase();
    const query = unquote(searchIn?.[2] ?? find?.[1] ?? look?.[1] ?? "");
    if (!query || query.length > 100) return null;
    return { kind: "search", query, list: listText === "backlog" ? "backlog" : listText === "habits" ? "habits" : "all" };
  }
  const list = command.match(/^(?:show|list) (?:me )?(?:my )?(tomorrow['’]s tasks?|tasks? (?:for )?tomorrow|overdue tasks?|backlog|(?:all )?tasks?)$/i);
  if (list) {
    const key = list[1].toLowerCase();
    return { kind: "list", list: key.includes("tomorrow") ? "tomorrow" : key.startsWith("overdue") ? "overdue" : key === "backlog" ? "backlog" : "all" };
  }
  if (/^(?:what(?:['’]s| is) (?:in|on) (?:my|the) backlog|what do i have in (?:my|the) backlog|show me (?:what(?:['’]s| is) )?in (?:my|the) backlog)\??$/i.test(command)) {
    return { kind: "list", list: "backlog" };
  }
  const inferredBacklogRead = inferBacklogRead(command);
  if (inferredBacklogRead) return inferredBacklogRead;
  const inferredTaskInventory = inferTaskInventoryRead(command);
  if (inferredTaskInventory) return inferredTaskInventory;
  if (/\bteams?\b/i.test(command) && !/\b(?:tasks?|quests?|to-dos?)\b/i.test(command)) return null;
  const habit = command.match(/^(?:add|create|new|make) (?:a )?(?:(daily|weekly) )?habit (?:called |named )?(.+?)(?: (every|on) (.+))?$/i);
  if (habit) {
    const cadence = habit[1]?.toLowerCase();
    const title = unquote(habit[2]);
    const daysPhrase = habit[4] ?? (title.match(/\s+(across all (?:7|seven) days(?: of the week)?)$/i)?.[1]);
    const cleanTitle = daysPhrase && !habit[4] ? title.slice(0, -daysPhrase.length).trim() : title;
    const repeatDays = daysPhrase && habit[3]?.toLowerCase() === "every" && /^day$/i.test(daysPhrase.trim())
      ? "0,1,2,3,4,5,6"
      : daysPhrase ? parseWeekdaySelection(daysPhrase) : null;
    // Schedule, tier and other unsupported fields must go through the richer
    // planner; never turn them into part of a habit title or partially create.
    if (/\b(?:from|between|at|around)\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|\btier\s+[sabc]\b/i.test(cleanTitle)) return null;
    if (/^(?:across all (?:7|seven) days(?: of the week)?|all (?:7|seven) days)$/i.test(cleanTitle)) return null;
    if (!cleanTitle || cleanTitle.length > 200) return null;
    if (daysPhrase) return repeatDays && (cadence !== "daily" || repeatDays === "0,1,2,3,4,5,6")
      ? { kind: "create", title: cleanTitle, list: "weekly habit", repeatDays } : null;
    if (cadence === "daily") return { kind: "create", title: cleanTitle, list: "daily habit" };
    return null;
  }
  if (/^(?:add|create|new|make) (?:a )?(?:weekly |daily )?habit\b/i.test(command)) return null;
  const repeatHabit = command.match(/^(?:change|update|set|reschedule) (?:the )?(?:days )?(?:for )?(?:my )?habit (.+?) (?:to|for|on) (.+)$/i) ??
    command.match(/^(?:change|update|set|reschedule) (?:my )?habit (.+?) (?:days )?(?:to|for|on) (.+)$/i);
  if (repeatHabit) {
    const target = unquote(repeatHabit[1]);
    const repeatDays = parseWeekdaySelection(repeatHabit[2]);
    if (target && target.length <= 200 && repeatDays) return { kind: "repeat", target, repeatDays };
    return null;
  }
  if (/^skip\b/i.test(command)) {
    const skipWeekday = command.match(/^skip (?:(?:my|the) )?(?:habit )?(?:(.+?) )?(?:on )?(?:(this|next) )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i);
    if (skipWeekday) {
      const target = unquote(skipWeekday[1] ?? "it");
      const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(skipWeekday[3].toLowerCase());
      const occurrenceDate = resolveWeekdayDate(new Date(), weekday, skipWeekday[2]?.toLowerCase() === "next");
      return target && target.length <= 200 ? { kind: "skipOccurrence", target, occurrenceDate: occurrenceDate.toISOString() } : null;
    }
    const skipOccurrence = command.match(/^skip today['’]s (?:(?:my|the) )?(?:habit )?(.+)$/i) ??
      command.match(/^skip (?:(?:my|the) )?(?:habit )?(.+?)(?: for)? today$/i);
    if (skipOccurrence) {
      const target = unquote(skipOccurrence[1]);
      return target && target.length <= 200 ? { kind: "skipOccurrence", target } : null;
    }
  }
  if (/^(?:restore|undo skip)\b/i.test(command)) {
    const restoreWeekday = command.match(/^(?:restore|undo skip(?: for)?) (?:(?:my|the) )?(?:habit )?(?:(.+?) )?(?:on )?(?:(this|next) )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i);
    if (restoreWeekday) {
      const target = unquote(restoreWeekday[1] ?? "it");
      const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(restoreWeekday[3].toLowerCase());
      const occurrenceDate = resolveWeekdayDate(new Date(), weekday, restoreWeekday[2]?.toLowerCase() === "next");
      return target && target.length <= 200 ? { kind: "restoreOccurrence", target, occurrenceDate: occurrenceDate.toISOString() } : null;
    }
    const restore = command.match(/^restore (?:(?:my|the) )?(?:habit )?(.+?)(?: for today| today)?$/i) ??
      command.match(/^undo skip(?: for)? (?:(?:my|the) )?(?:habit )?(.+?)(?: for today| today)?$/i);
    if (restore) {
      const target = unquote(restore[1]);
      return target && target.length <= 200 ? { kind: "restoreOccurrence", target } : null;
    }
    return null;
  }
  const backlog = command.match(/^(?:put|drop|save)\s+(.+?)\s+(?:in|into|on)\s+(?:my\s+)?backlog$/i);
  if (backlog) {
    const title = unquote(backlog[1]);
    return title && title.length <= 200 ? { kind: "create", title, list: "backlog" } : null;
  }

  if (/^(?:add|create|new)\s+(?:a\s+)?(?:new\s+)?(?:task|quest)(?:\s+(?:called|named))?$/i.test(command)) return null;
  const create = command.match(/^(?:add|create|new)\s+(?:(?:a\s+)?(?:new\s+)?(?:task|quest)(?:\s+(?:called|named))?\s+)?(.+?)(?:\s+(?:for\s+(today|tomorrow)|to\s+(?:my\s+|the\s+)?(backlog)))?$/i);
  if (create) {
    const title = unquote(create[1]);
    if (/^(?:a\s+)?(?:team|group|fam)(?:\s+(?:called|named)\b)/i.test(title)) return null;
    if (/^(?:a )?(?:task|quest)$/i.test(title) || /^(?:for )?(?:today|tomorrow)$/i.test(title) || /^(?:in|into|to|on) (?:my |the )?(?:backlog|brain dump)$/i.test(title) || !title || title.length > 200) return null;
    return { kind: "create", title, list: create[3] ? "backlog" : create[2]?.toLowerCase() === "tomorrow" ? "tomorrow" : "today" };
  }
  const move = command.match(/^put (.+?) off(?: (?:to|until|for))? (today|tomorrow)$/i) ??
    command.match(/^push (.+?) back(?: (?:to|until|for))? (today|tomorrow)$/i) ??
    command.match(/^(?:move|reschedule|push|shift)\s+(.+?)\s+(?:to|until|for)\s+(today|tomorrow)$/i) ??
    command.match(/^(?:move|reschedule|push|put off|bump|save) (.+?)(?: (?:to|until|for))? (today|tomorrow)$/i) ??
    command.match(/^let['’]s do (.+) (today|tomorrow) instead$/i);
  if (move) return { kind: "move", target: unquote(move[1]), day: move[2].toLowerCase() as Day };
  const rename = command.match(/^rename (.+?) to (.+)$/i);
  if (rename) return { kind: "rename", target: unquote(rename[1]), title: unquote(rename[2]) };
  const explicitTier = command.match(/^(?:make|set) (.+?) (?:to |as )?tier\s+([sabc])$/i) ??
    command.match(/^(?:change|update) (.+?) (?:to|as) tier\s+([sabc])$/i) ??
    command.match(/^the existing task (?:called|named) (.+?) (?:change|update) it to tier\s+([sabc])$/i);
  if (explicitTier && !/\b(?:and|also|then|but|except|unless|while)\b/i.test(explicitTier[1])) {
    return { kind: "prioritize", target: unquote(explicitTier[1]), tier: explicitTier[2].toUpperCase() as "S" | "A" | "B" | "C" };
  }
  const priority = command.match(/^set (.+?) to (urgent|high|medium|low) priority$/i) ??
    command.match(/^make (.+?) (urgent|high|medium|low)(?: priority)?$/i);
  if (priority) {
    const tiers = { urgent: "S", high: "A", medium: "B", low: "C" } as const;
    return { kind: "prioritize", target: unquote(priority[1]), tier: tiers[priority[2].toLowerCase() as keyof typeof tiers] };
  }
  const undo = command.match(/^undo completion (?:of|for) (.+)$/i);
  if (undo) return { kind: "undo", target: unquote(undo[1]) };
  const details = command.match(/^(?:show|view|open) details(?: for| of)? (.+)$/i) ??
    command.match(/^tell me more about (.+)$/i) ?? command.match(/^what are the details (?:for|of) (.+)$/i) ??
    command.match(/^describe (.+)$/i);
  if (details) {
    const target = unquote(details[1]);
    return target && !/^(?:for|of)$/i.test(target) && target.length <= 200 ? { kind: "details", target } : null;
  }
  const complete = command.match(/^(?:complete (.+)|mark (.+) (?:as )?(?:done|complete)|(?:check|tick) (.+) off|(?:i finished|i wrapped up|i['’]m done with|i got) (.+?)(?: done)?|finish (.+))$/i);
  if (complete) return { kind: "complete", target: unquote(complete[1] ?? complete[2] ?? complete[3] ?? complete[4] ?? complete[5]) };
  const deletion = command.match(/^(?:delete|remove) (.+)$/i);
  if (deletion) return { kind: "delete", target: unquote(deletion[1]) };
  if (!allowTypoRecovery) return null;
  return recoverLocalActionVerb(command)?.parsed ?? null;
}

export type TaskCommand = Extract<LocalCommand, { target: string }>;

/** A current-tier selector is not a request to change the destination tier. */
export function parseCurrentTierChoice(text: string): "S" | "A" | "B" | "C" | null {
  const match = normalizeUtterance(text).match(/^(?:(?:the task i want to change is |i mean |i meant )?the (?:task|one|item) (?:with|at|currently at) (?:tier\s+([sabc])|([sabc])[- ]tier))$/i);
  return match ? (match[1] ?? match[2]).toUpperCase() as "S" | "A" | "B" | "C" : null;
}

export function taskReference(text: string): "current" | "previous" | number | null {
  const value = normalizeUtterance(text).toLowerCase();
  if (/^(?:it|this|that)(?: (?:task|quest|one))?$/.test(value)) return "current";
  if (/^(?:the )?previous(?: (?:task|quest|one))?$/.test(value)) return "previous";
  if (/^(?:(?:the )?(?:one(?: (?:task|quest))?|task|quest)(?: (?:that|which))?(?: (?:you|i|we))?(?: just)? (?:found|created|mentioned|showed|selected)(?: me)?|that (?:one(?: (?:task|quest))?|task|quest)(?: (?:you|i|we))?(?: just)? (?:found|created|mentioned|showed|selected))$/.test(value)) return "current";
  if (/^(?:(?:the )?first(?: one)?|(?:option|number) (?:1|one))$/.test(value)) return 0;
  if (/^(?:(?:the )?second(?: one)?|(?:option|number) (?:2|two))$/.test(value)) return 1;
  if (/^(?:(?:the )?third(?: one)?|(?:option|number) (?:3|three))$/.test(value)) return 2;
  if (/^(?:(?:the )?fourth(?: one)?|(?:option|number) (?:4|four))$/.test(value)) return 3;
  if (/^(?:(?:the )?fifth(?: one)?|(?:option|number) (?:5|five))$/.test(value)) return 4;
  return null;
}
