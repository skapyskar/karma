export interface OfflineSearchTask {
  id?: unknown;
  templateId?: unknown;
  title: string;
  description?: unknown;
  venue?: unknown;
  category?: unknown;
  type?: unknown;
  isCompleted?: unknown;
  isSkipped?: unknown;
  tier?: unknown;
  deadline?: unknown;
  deadlineTime?: unknown;
  scheduledDate?: unknown;
  plannedStartTime?: unknown;
  plannedEndTime?: unknown;
  createdAt?: unknown;
  repeatDays?: unknown;
  frequency?: unknown;
  completedFrequency?: unknown;
}

const ENTITY_FILLER_WORDS = new Set(["a", "an", "and", "called", "do", "for", "from", "i", "in", "it", "me", "my", "of", "on", "please", "task", "tasks", "the", "to", "with"]);

function entityTerms(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(term => !ENTITY_FILLER_WORDS.has(term)) ?? [];
}

const TITLE_TERM_GROUPS = [
  ["revise", "revision", "review"],
  ["assignment", "homework", "coursework"],
  ["buy", "purchase"],
] as const;
const TITLE_TERM_CANONICAL = new Map<string, string>(TITLE_TERM_GROUPS.flatMap(([canonical, ...variants]) =>
  [canonical, ...variants].map(term => [term, canonical] as [string, string])));

function canonicalTitleTerms(value: string) {
  return entityTerms(value).map(term => TITLE_TERM_CANONICAL.get(term) ?? term);
}

function oneEditApart(left: string, right: string) {
  const a = Array.from(left);
  const b = Array.from(right);
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + Number(i < a.length || j < b.length) <= 1;
}

function titleTokensMatch(left: string, right: string) {
  return left === right || oneEditApart(left, right);
}

function titleAcronym(terms: readonly string[]) {
  return terms.length > 1 ? terms.map(term => Array.from(term)[0] ?? "").join("") : "";
}

/** Suggest title candidates for clarification only; callers must not execute fuzzy matches directly. */
export function rankOfflineTaskTitleCandidates<T extends OfflineSearchTask>(tasks: readonly T[], spokenTitle: string, limit = 5) {
  const queryTerms = new Set(canonicalTitleTerms(spokenTitle));
  if (!queryTerms.size) return [];
  return tasks.flatMap(task => {
    if (task.isSkipped === true) return [];
    const titleTerms = new Set(canonicalTitleTerms(task.title));
    const unmatchedTitleTerms = new Set(titleTerms);
    let overlap = 0;
    for (const term of queryTerms) {
      const exact = [...unmatchedTitleTerms].find(candidate => candidate === term);
      const match = exact ?? [...unmatchedTitleTerms].find(candidate => titleTokensMatch(candidate, term));
      if (match) {
        overlap++;
        unmatchedTitleTerms.delete(match);
      }
    }
    const baseSimilarity = overlap / (queryTerms.size + titleTerms.size - overlap);
    const query = [...queryTerms];
    const title = [...titleTerms];
    const acronymMatch = query.length === 1 && titleAcronym(title) === query[0] ||
      title.length === 1 && titleAcronym(query) === title[0];
    if (!overlap && !acronymMatch) return [];
    const similarity = acronymMatch ? Math.max(baseSimilarity, 0.7) : baseSimilarity;
    return similarity >= 0.3 ? [{ task, similarity }] : [];
  }).sort((a, b) => b.similarity - a.similarity || a.task.title.localeCompare(b.task.title)).slice(0, limit).map(result => result.task);
}

/**
 * Resolve a spoken task description to candidates for the caller to confirm.
 * Substring matches are preferred, but a shorter natural-language description
 * must still reach the same bounded fuzzy candidate ranker. This never grants
 * a fuzzy match authority to mutate a task; callers must present candidates.
 */
export function findOfflineTaskTitleCandidates<T extends OfflineSearchTask>(tasks: readonly T[], spokenTitle: string, limit = 5) {
  const query = spokenTitle.normalize("NFKC").toLocaleLowerCase().trim().replace(/\s+/g, " ");
  if (!query) return [];
  const eligible = tasks.filter(task => task.isSkipped !== true);
  const substringMatches = eligible.filter(task =>
    task.title.normalize("NFKC").toLocaleLowerCase().includes(query));
  // Return one extra item so the UI can distinguish a bounded result list
  // from an over-broad match set and ask for a narrower description.
  if (substringMatches.length) return substringMatches.slice(0, limit + 1);
  return rankOfflineTaskTitleCandidates(eligible, spokenTitle, limit + 1);
}

export type OfflineSearchList = "all" | "backlog" | "habits" | "today" | "tomorrow" | "overdue";
export type OfflineSearchOptions = {
  status?: "open" | "completed" | "all";
  tier?: "S" | "A" | "B" | "C";
  category?: "DEV" | "ACADEMICS" | "HEALTH" | "LIFE";
  sortBy?: "priority" | "deadline" | "schedule" | "title" | "newest";
  referenceDate?: Date;
  limit?: number;
};

export type NextTaskRecommendation<T extends OfflineSearchTask> = {
  task: T;
  reason: "overdue" | "scheduled-today" | "upcoming" | "backlog";
};

/** Rank cached open work without network access or side effects. Calendar dates follow the device's local timezone. */
export function recommendNextOfflineTask<T extends OfflineSearchTask>(tasks: readonly T[], referenceDate = new Date()): NextTaskRecommendation<T> | null {
  const startOfToday = new Date(referenceDate);
  startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = new Date(startOfToday);
  endOfToday.setDate(endOfToday.getDate() + 1);
  const priority = (task: T) => ({ S: 0, A: 1, B: 2, C: 3 } as Record<string, number>)[String(task.tier)] ?? 4;
  const dayOccurrence = (value: unknown) => {
    const timestampValue = timestamp(value);
    return Number.isFinite(timestampValue) && timestampValue >= startOfToday.getTime() && timestampValue < endOfToday.getTime();
  };
  const recommendation = tasks.flatMap(task => {
    if (task.isCompleted === true || task.isSkipped === true) return [];
    const due = Math.min(timestamp(task.deadline), timestamp(task.deadlineTime));
    const scheduled = timestamp(task.scheduledDate);
    let reason: NextTaskRecommendation<T>["reason"];
    let date: number;
    if (Number.isFinite(due) && due < startOfToday.getTime() ||
      task.type !== "WEEKLY" && Number.isFinite(scheduled) && scheduled < startOfToday.getTime() && !Number.isFinite(due)) {
      reason = "overdue";
      date = Number.isFinite(due) && due < startOfToday.getTime() ? due : scheduled;
    } else if (task.type === "WEEKLY" && String(task.repeatDays ?? "").split(",").includes(String(referenceDate.getDay())) ||
      task.type !== "WEEKLY" && dayOccurrence(task.scheduledDate) || dayOccurrence(task.deadline) || dayOccurrence(task.deadlineTime)) {
      reason = "scheduled-today";
      date = Number.isFinite(due) ? due : endOfToday.getTime();
    } else if (task.type !== "BACKLOG" && task.type !== "WEEKLY" && Number.isFinite(scheduled) && scheduled >= endOfToday.getTime()) {
      reason = "upcoming";
      date = scheduled;
    } else if (task.type === "BACKLOG") {
      reason = "backlog";
      date = Number.isFinite(due) ? due : Number.isFinite(scheduled) ? scheduled : Number.POSITIVE_INFINITY;
    } else return [];
    const timeSlot = timestamp(task.plannedStartTime);
    return [{ task, reason, date, priority: priority(task), timeSlot }];
  }).sort((a, b) => {
    const rank = { overdue: 0, "scheduled-today": 1, upcoming: 2, backlog: 3 };
    return rank[a.reason] - rank[b.reason] || a.date - b.date || a.timeSlot - b.timeSlot || a.priority - b.priority || a.task.title.localeCompare(b.task.title);
  });
  const best = recommendation[0];
  return best ? { task: best.task, reason: best.reason } : null;
}

function timestamp(value: unknown) {
  const time = value ? new Date(String(value)).getTime() : Number.NaN;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

export function formatTaskScheduleDetails(task: Pick<OfflineSearchTask, "plannedStartTime" | "plannedEndTime" | "venue">) {
  const start = new Date(String(task.plannedStartTime ?? ""));
  const end = new Date(String(task.plannedEndTime ?? ""));
  const validStart = typeof task.plannedStartTime === "string" && Number.isFinite(start.getTime());
  const validEnd = typeof task.plannedEndTime === "string" && Number.isFinite(end.getTime());
  const time = validStart ? `${start.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${validEnd ? `–${end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}` : null;
  const venue = typeof task.venue === "string" && task.venue.trim() ? task.venue.trim() : null;
  return [time, venue].filter(Boolean).join(" · ");
}

export function formatOfflineTaskDetails(task: OfflineSearchTask) {
  const categoryNames: Record<string, string> = { DEV: "Development", ACADEMICS: "Academics", HEALTH: "Health", LIFE: "Life" };
  const kind = task.type === "WEEKLY" ? "Habit" : task.type === "BACKLOG" ? "Backlog" : "Quest";
  const tier = typeof task.tier === "string" ? task.tier : "C";
  const lines = [`${task.title}`, `${kind} · Tier ${tier}${categoryNames[String(task.category)] ? ` · ${categoryNames[String(task.category)]}` : ""}`];
  if (task.type === "WEEKLY") {
    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const days = String(task.repeatDays ?? "").split(",").map(Number).map(day => dayNames[day]).filter(Boolean);
    lines.push(`Repeats: ${days.length === 7 ? "Every day" : days.length ? days.join(", ") : "No repeat days set"}`);
  } else {
    const scheduled = timestamp(task.scheduledDate);
    if (Number.isFinite(scheduled)) lines.push(`Scheduled: ${new Date(scheduled).toLocaleDateString([], { dateStyle: "medium" })}`);
  }
  const schedule = formatTaskScheduleDetails(task);
  if (schedule) lines.push(`Time / venue: ${schedule}`);
  const deadline = task.deadlineTime ?? task.deadline;
  if (deadline) {
    const date = new Date(String(deadline));
    if (Number.isFinite(date.getTime())) lines.push(`Deadline: ${date.toLocaleString([], { dateStyle: "medium", ...(task.deadlineTime ? { timeStyle: "short" as const } : {}) })}`);
  }
  const frequency = Math.max(1, Number(task.frequency ?? 1));
  if (frequency > 1) lines.push(`Progress: ${Number(task.completedFrequency ?? 0)} of ${frequency} repetitions`);
  lines.push(`Status: ${task.isCompleted === true ? "Completed" : "Open"}`);
  if (typeof task.description === "string" && task.description.trim()) lines.push(`Notes: ${task.description.trim().slice(0, 500)}`);
  return lines.join("\n");
}

/** Search only the caller-supplied local projection; never performs network access. */
export function searchOfflineTasks<T extends OfflineSearchTask>(tasks: readonly T[], query: string, list: OfflineSearchList, options: OfflineSearchOptions = {}) {
  const requestedLimit = Number.isSafeInteger(options.limit) ? Number(options.limit) : 8;
  const resultLimit = Math.max(1, Math.min(100, requestedLimit));
  const terms = query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const referenceDate = options.referenceDate ?? new Date();
  const today = new Date(referenceDate);
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  if (list === "tomorrow") start.setDate(start.getDate() + 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const instantiatedTemplates = new Set(tasks.filter(task => {
    const scheduled = timestamp(task.scheduledDate);
    return scheduled >= start.getTime() && scheduled < end.getTime() && typeof task.templateId === "string";
  }).map(task => task.templateId));
  const eligible = tasks.filter(task => {
    if (task.isSkipped === true) return false;
    if (!terms.length && !options.status && !options.tier && !options.category && !options.sortBy) return false;
    if (options.status !== "all" && (task.isCompleted === true) !== (options.status === "completed")) return false;
    if (list === "backlog" && task.type !== "BACKLOG") return false;
    if (list === "habits" && task.type !== "WEEKLY") return false;
    if (list === "today" || list === "tomorrow") {
      const scheduled = timestamp(task.scheduledDate);
      const recurringToday = task.type === "WEEKLY" && String(task.repeatDays ?? "").split(",").includes(String(start.getDay()));
      if (task.type === "WEEKLY" && typeof task.id === "string" && instantiatedTemplates.has(task.id)) return false;
      if (!recurringToday && !(scheduled >= start.getTime() && scheduled < end.getTime())) return false;
    }
    if (list === "overdue") {
      const due = Math.min(timestamp(task.deadline), timestamp(task.deadlineTime));
      if (!Number.isFinite(due) || due >= referenceDate.getTime()) return false;
    }
    if (options.tier && task.tier !== options.tier) return false;
    if (options.category && task.category !== options.category) return false;
    return true;
  });
  const literalMatches = terms.length ? eligible.filter(task => {
    const text = [task.title, task.description, task.venue, task.category]
      .filter((value): value is string => typeof value === "string")
      .join(" ").normalize("NFKC").toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  }) : eligible;
  // Prefer literal hits. When they are absent, use the same bounded title
  // candidate matcher as mutation clarification; search remains read-only.
  const usedCandidates = terms.length > 0 && literalMatches.length === 0;
  const matches = usedCandidates ? rankOfflineTaskTitleCandidates(eligible, query, 8) : literalMatches;
  const orderedMatches = usedCandidates && !options.sortBy ? matches : matches.sort((a, b) => {
    const compareDate = (left: number, right: number) => left - right;
    const priority = (task: T) => ({ S: 0, A: 1, B: 2, C: 3 } as Record<string, number>)[String(task.tier)] ?? 4;
    if (options.sortBy === "priority" && priority(a) !== priority(b)) return priority(a) - priority(b);
    if (options.sortBy === "deadline") {
      const diff = compareDate(Math.min(timestamp(a.deadline), timestamp(a.deadlineTime)), Math.min(timestamp(b.deadline), timestamp(b.deadlineTime)));
      if (diff) return diff;
    }
    if (options.sortBy === "schedule") {
      const diff = compareDate(timestamp(a.scheduledDate), timestamp(b.scheduledDate)) || compareDate(timestamp(a.plannedStartTime), timestamp(b.plannedStartTime));
      if (diff) return diff;
    }
    if (options.sortBy === "newest") {
      const diff = compareDate(timestamp(b.createdAt), timestamp(a.createdAt));
      if (diff) return diff;
    }
    return a.title.localeCompare(b.title);
  });
  return { matches: orderedMatches.slice(0, resultLimit), total: orderedMatches.length };
}
