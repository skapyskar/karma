export type TaskSearchList = "today" | "tomorrow" | "habits" | "backlog" | "overdue" | "all";
export type TaskSearchStatus = "open" | "completed" | "all";
export type TaskSearchSort = "priority" | "deadline" | "schedule" | "title" | "newest";

export interface TaskSearchFilters {
  query?: string;
  list?: TaskSearchList;
  status?: TaskSearchStatus;
  tier?: "S" | "A" | "B" | "C";
  category?: "DEV" | "ACADEMICS" | "HEALTH" | "LIFE";
  sortBy?: TaskSearchSort;
  limit?: number;
  offset?: number;
}

export interface TaskSearchQuery {
  where: Record<string, unknown>;
  orderBy: Array<Record<string, unknown>>;
  take: number;
  skip: number;
}

const TASK_QUERY_FILLER = new Set([
  "a", "an", "and", "are", "called", "complete", "completed", "create", "delete", "do", "done", "find", "for",
  "finish", "finished", "from", "have", "i", "in", "is", "it", "list", "look", "mark", "me", "my", "of", "on",
  "please", "remove", "search", "set", "show", "task", "tasks", "tell", "the", "there", "to", "update", "up",
  "what", "which", "with",
]);

/** Keep search terms bounded and drop command scaffolding that is not part of an entity name. */
export function normalizeTaskSearchTerms(value: string) {
  return [...new Set(value.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    .filter(term => !TASK_QUERY_FILLER.has(term)).slice(0, 8).map(term => term.slice(0, 40));
}

/** Calendar date key in the user's IANA timezone (not the server timezone). */
export function localCalendarDateKey(instant: Date, timeZone = "UTC") {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Canonical UTC-midnight representation used by date-only task fields. */
export function localCalendarDateStart(instant: Date, timeZone = "UTC", offsetDays = 0) {
  const key = localCalendarDateKey(instant, timeZone);
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + offsetDays));
}

/** Calendar window follows the existing canonical date-only task search convention. */
export function taskSearchCalendarWindow(list: TaskSearchList | undefined, referenceDate: Date, timeZone: string) {
  if (list !== "today" && list !== "tomorrow") return null;
  const start = localCalendarDateStart(referenceDate, timeZone, list === "tomorrow" ? 1 : 0);
  return { start, end: new Date(start.getTime() + 86_400_000), weekday: String(start.getUTCDay()) };
}

/** Construct a user-scoped, bounded Prisma query for assistant task search.
 * For calendar lists, instantiatedTemplateIds must include all materialized occurrences,
 * even skipped/completed ones or those excluded by text and status filters.
 */
export function buildTaskSearchQuery(
  userId: string,
  filters: TaskSearchFilters,
  referenceDate = new Date(),
  timeZone = "UTC",
  instantiatedTemplateIds: readonly string[] = [],
): TaskSearchQuery {
  const where: Record<string, unknown> = { userId };
  const clauses: Record<string, unknown>[] = [];
  const list = filters.list ?? "all";

  if (filters.status !== "all") where.isCompleted = filters.status === "completed";
  where.isSkipped = false;
  if (filters.tier) where.tier = filters.tier;
  if (filters.category) where.category = filters.category;
  if (filters.query?.trim()) {
    const contains = filters.query.trim().slice(0, 120);
    const terms = normalizeTaskSearchTerms(contains);
    const fields = (term: string) => ({ OR: [
      { title: { contains: term, mode: "insensitive" } },
      { description: { contains: term, mode: "insensitive" } },
      { venue: { contains: term, mode: "insensitive" } },
    ] });
    if (terms.length) clauses.push(...terms.map(fields));
    else clauses.push(fields(contains));
  }

  if (list === "habits") where.type = "WEEKLY";
  else if (list === "backlog") where.type = "BACKLOG";
  else if (list === "today" || list === "tomorrow") {
    const { start, end, weekday } = taskSearchCalendarWindow(list, referenceDate, timeZone)!;
    const daily = { type: "DAILY", scheduledDate: { gte: start, lt: end } };
    if (filters.status === "completed") {
      // A template does not prove completion of any particular occurrence.
      Object.assign(where, daily);
    } else {
      clauses.push({ OR: [daily, {
        type: "WEEKLY", isCompleted: false,
        ...(instantiatedTemplateIds.length && { id: { notIn: [...new Set(instantiatedTemplateIds)] } }),
        OR: [
          { repeatDays: { equals: weekday } },
          { repeatDays: { startsWith: `${weekday},` } },
          { repeatDays: { endsWith: `,${weekday}` } },
          { repeatDays: { contains: `,${weekday},` } },
        ],
      }] });
    }
  } else if (list === "overdue") {
    where.deadline = { lt: referenceDate };
    clauses.push({ deadline: { not: null } });
  }

  if (clauses.length) where.AND = clauses;

  const orderBy: Array<Record<string, unknown>> = filters.sortBy === "title"
    ? [{ title: "asc" }, { id: "asc" }]
    : filters.sortBy === "schedule"
      ? [{ scheduledDate: "asc" }, { plannedStartTime: "asc" }, { id: "asc" }]
      : filters.sortBy === "newest"
        ? [{ createdAt: "desc" }, { id: "desc" }]
        : filters.sortBy === "deadline"
          ? [{ deadline: "asc" }, { id: "asc" }]
          : [{ tier: "asc" }, { deadline: "asc" }, { id: "asc" }];

  const limit = Number.isInteger(filters.limit) ? Math.min(20, Math.max(1, filters.limit!)) : 10;
  const offset = Number.isSafeInteger(filters.offset) ? Math.min(1000, Math.max(0, filters.offset!)) : 0;
  return { where, orderBy, take: limit + 1, skip: offset };
}
