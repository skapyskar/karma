import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { buildTaskSearchQuery, localCalendarDateKey, localCalendarDateStart, normalizeTaskSearchTerms } = await import("../src/lib/assistant/taskSearch.ts");
const { normalizeScheduledTaskTitle } = await import("../src/lib/assistant/taskTitleNormalization.ts");

test("task search always scopes by account and bounded list/status filters", () => {
  const query = buildTaskSearchQuery("user-1", {
    list: "habits", status: "completed", tier: "S", category: "ACADEMICS", limit: 20,
  });
  assert.deepEqual(query.where, {
    userId: "user-1", isCompleted: true, isSkipped: false, type: "WEEKLY", tier: "S", category: "ACADEMICS",
  });
  assert.equal(query.take, 21);
  assert.equal(query.skip, 0);
  assert.deepEqual(query.orderBy, [{ tier: "asc" }, { deadline: "asc" }, { id: "asc" }]);
});

test("date filters use half-open local-day ranges and overdue excludes undated tasks", () => {
  const reference = new Date(2026, 11, 5, 16, 30);
  const today = buildTaskSearchQuery("u", { list: "today" }, reference);
  const range = today.where.AND[0].OR[0].scheduledDate;
  assert.equal(range.gte.toISOString(), "2026-12-05T00:00:00.000Z");
  assert.equal(range.lt.toISOString(), "2026-12-06T00:00:00.000Z");
  assert.equal(today.where.AND[0].OR[0].type, "DAILY");
  const overdue = buildTaskSearchQuery("u", { list: "overdue", status: "all" }, reference);
  assert.deepEqual(overdue.where.deadline, { lt: reference });
  assert.deepEqual(overdue.where.AND, [{ deadline: { not: null } }]);
  assert.equal("isCompleted" in overdue.where, false);
});

test("task search text is bounded, searches title/notes/venue, and sort choice is explicit", () => {
  const query = buildTaskSearchQuery("u", { query: `  ${"x".repeat(160)}  `, sortBy: "title", limit: 200 });
  const search = query.where.AND[0].OR;
  assert.equal(search[0].title.contains.length, 40);
  assert.equal(search[1].description.contains, search[0].title.contains);
  assert.equal(search[2].venue.contains, search[0].title.contains);
  assert.deepEqual(query.orderBy, [{ title: "asc" }, { id: "asc" }]);
  assert.equal(query.take, 21);
  assert.equal(buildTaskSearchQuery("u", { limit: 0 }).take, 2);
});

test("natural task references search meaningful words instead of requiring the whole phrase in a title", () => {
  const terms = normalizeTaskSearchTerms("Mark my software engineering task done");
  assert.deepEqual(terms, ["software", "engineering"]);
  assert.deepEqual(normalizeTaskSearchTerms("What are my software engineering tasks?"), ["software", "engineering"]);
  const query = buildTaskSearchQuery("account-1", { query: "my software engineering task" });
  assert.equal(query.where.userId, "account-1");
  assert.equal(query.where.AND.length, 2);
  assert.deepEqual(query.where.AND.map(clause => clause.OR[0].title.contains), ["software", "engineering"]);
  assert.equal(query.where.AND.every(clause => clause.OR.length === 3), true);
  assert.equal(query.where.isCompleted, false, "The search remains read-only and defaults to open tasks.");
});

test("task search paging is deterministic and bounded", () => {
  const first = buildTaskSearchQuery("u", { limit: 7, offset: 0 });
  const second = buildTaskSearchQuery("u", { limit: 7, offset: 7 });
  const beyondBound = buildTaskSearchQuery("u", { offset: 9000 });
  assert.equal(first.skip, 0);
  assert.equal(second.skip, 7);
  assert.equal(second.take, 8);
  assert.equal(beyondBound.skip, 1000);
});


test("date-only task searches use the account calendar day across UTC midnight", () => {
  const instant = new Date("2026-12-06T18:45:00.000Z"); // Dec 7 in Asia/Kolkata
  assert.equal(localCalendarDateKey(instant, "Asia/Kolkata"), "2026-12-07");
  assert.equal(localCalendarDateStart(instant, "Asia/Kolkata").toISOString(), "2026-12-07T00:00:00.000Z");
  assert.equal(localCalendarDateStart(instant, "Asia/Kolkata", 1).toISOString(), "2026-12-08T00:00:00.000Z");
  const today = buildTaskSearchQuery("u", { list: "today" }, instant, "Asia/Kolkata");
  assert.equal(today.where.AND[0].OR[0].scheduledDate.gte.toISOString(), "2026-12-07T00:00:00.000Z");
  assert.equal(today.where.AND[0].OR[0].scheduledDate.lt.toISOString(), "2026-12-08T00:00:00.000Z");
});

test("task title cleanup removes only suffixes represented by structured scheduling fields", () => {
  assert.deepEqual(normalizeScheduledTaskTitle("create_task", { title: "Buy folders to my backlog", type: "BACKLOG" }),
    { title: "Buy folders", type: "BACKLOG" });
  assert.deepEqual(normalizeScheduledTaskTitle("create_task", { title: "Read notes for today", type: "DAILY", scheduledDate: "2026-12-07" }),
    { title: "Read notes", type: "DAILY", scheduledDate: "2026-12-07" });
  assert.deepEqual(normalizeScheduledTaskTitle("create_task", { title: "Read every weekday", type: "WEEKLY", repeatDays: "1,2,3,4,5" }),
    { title: "Read", type: "WEEKLY", repeatDays: "1,2,3,4,5" });
  assert.deepEqual(normalizeScheduledTaskTitle("create_task", { title: "Read every weekday", type: "DAILY" }),
    { title: "Read every weekday", type: "DAILY" });
  assert.deepEqual(normalizeScheduledTaskTitle("create_task", { title: "Write for today", type: "DAILY" }),
    { title: "Write for today", type: "DAILY" });
});


test("calendar search includes due habits, suppresses all instantiated templates and retains account and text filters", () => {
  const reference = new Date("2026-12-20T20:00:00Z"); // Monday in India
  const query = buildTaskSearchQuery("owner", { list: "today", query: "physics", tier: "A", limit: 2, offset: 2 }, reference, "Asia/Kolkata", ["skipped", "completed", "renamed", "skipped"]);
  const [daily, habit] = query.where.AND.at(-1).OR;
  assert.equal(query.where.userId, "owner");
  assert.equal(query.where.isSkipped, false);
  assert.equal(query.where.isCompleted, false);
  assert.equal(query.where.tier, "A");
  assert.equal(query.where.AND[0].OR[0].title.contains, "physics");
  assert.equal(daily.scheduledDate.gte.toISOString(), "2026-12-21T00:00:00.000Z");
  assert.deepEqual(habit.id.notIn, ["skipped", "completed", "renamed"]);
  assert.deepEqual(habit.OR.map(x=>x.repeatDays), [{equals:"1"},{startsWith:"1,"},{endsWith:",1"},{contains:",1,"}]);
  assert.equal(query.take, 3);
  assert.equal(query.skip, 2);
});

test("tomorrow uses the next local weekday and completed searches only return real occurrences", () => {
  const reference = new Date("2026-12-20T20:00:00Z");
  const all = buildTaskSearchQuery("owner", { list: "tomorrow", status: "all" }, reference, "Asia/Kolkata");
  assert.equal(all.where.AND[0].OR[1].OR[0].repeatDays.equals, "2");
  assert.equal(all.where.AND[0].OR[1].isCompleted, false);
  const done = buildTaskSearchQuery("owner", { list: "today", status: "completed" }, reference, "Asia/Kolkata");
  assert.equal(done.where.type, "DAILY");
  assert.equal(done.where.isCompleted, true);
  assert.equal(done.where.scheduledDate.gte.toISOString(), "2026-12-21T00:00:00.000Z");
});
