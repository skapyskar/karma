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

const { classifyLocalFollowUp, formatLocalChangeFollowUp, interpretLocalRequest, isContinueSpeakingRequest, isReminderListRequest, isRepeatResponseRequest, isStopSpeakingRequest, isWaitRequest, normalizeUtterance, parseAppearanceCommand, parseLocalCommand, parseNavigationCommand, parseThemeCommand, resolveLocalTaskMetadataUpdates, resolveWeekdayDate, taskReference } = await import("../src/lib/assistant/localCommands.ts");
const { formatPendingSyncSummary } = await import("../src/lib/assistant/syncStatus.ts");
const { findOfflineTaskTitleCandidates, formatOfflineTaskDetails, formatTaskScheduleDetails, rankOfflineTaskTitleCandidates, recommendNextOfflineTask, searchOfflineTasks } = await import("../src/lib/assistant/localTaskSearch.ts");
const themes = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../src/app/components/themes.json", import.meta.url), "utf8"));

test("local conversational follow-ups resolve previous action and recommendation references", () => {
  for (const question of ["What exactly did you change in your previous response?", "What did you just update?", "What changed?"]) {
    assert.equal(classifyLocalFollowUp(question), "what-changed", question);
  }
  for (const question of ["Explain why you recommended that task", "Why did you suggest this one?", "Why that task?"]) {
    assert.equal(classifyLocalFollowUp(question), "why-recommendation", question);
  }
  assert.equal(classifyLocalFollowUp("What tasks are due tomorrow?"), null);
  assert.equal(classifyLocalFollowUp("Don't change the task"), null);
  assert.equal(formatLocalChangeFollowUp("Marked Compiler revision complete."), "My last local action was: Marked Compiler revision complete.");
  assert.equal(formatLocalChangeFollowUp(undefined, "I found three tasks."), "My previous local reply was: I found three tasks.");
  assert.equal(formatLocalChangeFollowUp(undefined, undefined), null);
});

test("offline commands recognize common natural variants without changing their intent", () => {
  assert.deepEqual(parseLocalCommand("Skar, what's on my plate today?"), { kind: "list", list: "today" });
  assert.deepEqual(parseLocalCommand("put Finish the lab report into my backlog"),
    { kind: "create", title: "Finish the lab report", list: "backlog" });
  assert.deepEqual(parseLocalCommand("shift submit the form to tomorrow"),
    { kind: "move", target: "submit the form", day: "tomorrow" });
  assert.deepEqual(parseLocalCommand("I wrapped up revise operating systems"),
    { kind: "complete", target: "revise operating systems" });
  assert.deepEqual(parseLocalCommand("finish read chapter 4"),
    { kind: "complete", target: "read chapter 4" });
});

test("offline task count and titles-only questions stay read-only across common speech substitutions", () => {
  const expected = { kind: "search", query: "", list: "all", status: "open", titlesOnly: true };
  assert.deepEqual(parseLocalCommand("How many open tasks do I have and give their titles only"), expected);
  assert.deepEqual(parseLocalCommand("How many open teams I have and give their titles only"), {
    kind: "clarifyInventory", prompt: "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names.",
  });
  assert.equal(parseLocalCommand("Show my teams"), null,
    "An unqualified team list stays on the Fam context path instead of becoming a task read.");
  assert.equal(parseLocalCommand("Create a team called project group"), null,
    "The speech correction applies only to read-only task inventory questions, never task mutations.");
});

test("offline structured interpretation accepts complete create compounds and rejects any unresolved or negated clause", () => {
  const parsed = parseLocalCommand("Create a daily habit called Reading and add Buy a notebook to my backlog");
  assert.deepEqual(parsed, { kind: "compound", actions: [
    { kind: "create", title: "Reading", list: "daily habit" },
    { kind: "create", title: "Buy a notebook", list: "backlog" },
  ] });
  assert.deepEqual(interpretLocalRequest("Create a daily habit called Reading and add Buy a notebook to my backlog").entities,
    ["Reading", "Buy a notebook"]);
  assert.equal(parseLocalCommand("Add revise OS and delete my old assignment"), null);
  assert.equal(parseLocalCommand("Add revise OS and don't add buy a book"), null);
});

test("offline structured interpretation accepts exact multi-task rename and priority updates only", () => {
  const text = "set Compiler revision to high priority and rename DBMS notes to Review query plans";
  assert.deepEqual(parseLocalCommand(text), { kind: "compound", actions: [
    { kind: "prioritize", target: "Compiler revision", tier: "A" },
    { kind: "rename", target: "DBMS notes", title: "Review query plans" },
  ] });
  assert.deepEqual(interpretLocalRequest(text).entities, ["Compiler revision", "DBMS notes"]);
  assert.equal(interpretLocalRequest(text).unresolvedClauses.length, 0);
  assert.equal(parseLocalCommand("rename Compiler revision to Compiler review and make DBMS notes low priority and delete old notes"), null);
  assert.equal(parseLocalCommand("set Compiler revision high priority and don't rename DBMS notes"), null);
  assert.equal(interpretLocalRequest("set Compiler to high priority and rename missing to Review").intent, "compound");
  assert.equal(interpretLocalRequest("set Compiler to high priority and rename missing to Review").unresolvedClauses.length, 0);
});

test("offline structured interpretation accepts bounded mixed create and metadata compounds", () => {
  const text = "add Read chapter 7 to my backlog and set Compiler revision to high priority";
  assert.deepEqual(parseLocalCommand(text), { kind: "compound", actions: [
    { kind: "create", title: "Read chapter 7", list: "backlog" },
    { kind: "prioritize", target: "Compiler revision", tier: "A" },
  ] });
  assert.deepEqual(interpretLocalRequest(text).unresolvedClauses, []);
  assert.equal(parseLocalCommand("add Read chapter 7 to my backlog and delete Compiler revision"), null);
});

test("offline interpretation preserves clause-level intent, entities, constraints, and fail-closed negation", () => {
  const compound = interpretLocalRequest("Actually, add two tasks called Read chapter 8 and Review notes to my backlog");
  assert.equal(compound.intent, "compound");
  assert.deepEqual(compound.actions, [
    { kind: "create", title: "Read chapter 8", list: "backlog" },
    { kind: "create", title: "Review notes", list: "backlog" },
  ]);
  assert.equal(compound.clauses.length, 2);
  assert.equal(compound.clauses.every(clause => clause.executable), true);
  assert.deepEqual(compound.clauses.map(clause => clause.entities), [["Read chapter 8"], ["Review notes"]]);
  assert.ok(compound.clauses.every(clause => clause.action?.kind === "create"));
  assert.deepEqual(parseLocalCommand("add two tasks called Read chapter 8 and Review notes"), { kind: "compound", actions: [
    { kind: "create", title: "Read chapter 8", list: "today" },
    { kind: "create", title: "Review notes", list: "today" },
  ] });
  assert.deepEqual(parseLocalCommand("add two tasks called Read chapter 8 and Review notes for my backlog"), { kind: "compound", actions: [
    { kind: "create", title: "Read chapter 8", list: "backlog" },
    { kind: "create", title: "Review notes", list: "backlog" },
  ] });
  assert.equal(parseLocalCommand("create two tasks: revise OS for today and learn Docker for my backlog"), null);
  const negated = interpretLocalRequest("add Read chapter 8 to my backlog and do not create Review notes");
  assert.equal(negated.intent, "unresolved");
  assert.deepEqual(negated.actions, []);
  assert.equal(negated.clauses.every(clause => !clause.executable), true);
  assert.ok(negated.unresolvedClauses.length >= 1);
  assert.equal(interpretLocalRequest("do something unusual offline").intent, "unresolved");
});

test("compound metadata resolution requires every unique target and rejects conflicts before queueing", () => {
  const tasks = [
    { id: "a", title: "Compiler revision", version: 2 },
    { id: "b", title: "DBMS notes", version: 4 },
    { id: "c", title: "DBMS notes", version: 1 },
  ];
  const command = parseLocalCommand("set Compiler revision to high priority and rename DBMS notes to Review query plans");
  assert.equal(command.kind, "compound");
  assert.deepEqual(resolveLocalTaskMetadataUpdates(command.actions, tasks), { error: "missing_or_ambiguous", target: "DBMS notes" });
  assert.deepEqual(resolveLocalTaskMetadataUpdates(command.actions, tasks.slice(0, 2)), { updates: [
    { taskId: "a", expectedVersion: 2, tier: "A" },
    { taskId: "b", expectedVersion: 4, title: "Review query plans" },
  ] });
  const conflicting = parseLocalCommand("set Compiler revision to high priority and set Compiler revision to low priority");
  assert.deepEqual(resolveLocalTaskMetadataUpdates(conflicting.actions, tasks), { error: "conflicting", target: "Compiler revision" });
});

test("repeat-answer control recognizes natural variants without catching task repeats", () => {
  for (const phrase of ["repeat", "repeat that", "Skar repeat your last answer", "repeat the last response",
    "could you say that again?", "one more time", "what was that?", "what did you say?"]) {
    assert.equal(isRepeatResponseRequest(phrase), true, phrase);
  }
  for (const phrase of ["repeat the task", "repeat DBMS every Monday", "what did you say about DBMS?"]) {
    assert.equal(isRepeatResponseRequest(phrase), false, phrase);
  }
});

test("offline next-task recommendation prefers overdue, then today's schedule, upcoming work, and backlog", () => {
  const now = new Date("2026-12-10T10:00:00");
  const task = (id, fields = {}) => ({ id, title: id, type: "DAILY", tier: "A", ...fields });
  const result = recommendNextOfflineTask([
    task("completed", { isCompleted: true, scheduledDate: "2026-12-10T08:00:00" }),
    task("backlog", { type: "BACKLOG", tier: "S" }),
    task("tomorrow", { scheduledDate: "2026-12-11T08:00:00", tier: "S" }),
    task("today-late", { scheduledDate: "2026-12-10T15:00:00", plannedStartTime: "2026-12-10T15:00:00", tier: "S" }),
    task("today-now", { scheduledDate: "2026-12-10T09:00:00", plannedStartTime: "2026-12-10T11:00:00", tier: "C" }),
    task("past", { scheduledDate: "2026-12-09T08:00:00", tier: "C" }),
  ], now);
  assert.deepEqual(result && { task: result.task.id, reason: result.reason }, { task: "past", reason: "overdue" });
  const withoutOverdue = recommendNextOfflineTask([
    task("backlog", { type: "BACKLOG", tier: "S" }),
    task("today-late", { scheduledDate: "2026-12-10T15:00:00", plannedStartTime: "2026-12-10T15:00:00", tier: "S" }),
    task("today-now", { scheduledDate: "2026-12-10T09:00:00", plannedStartTime: "2026-12-10T11:00:00", tier: "C" }),
    task("tomorrow", { scheduledDate: "2026-12-11T08:00:00", tier: "S" }),
  ], now);
  assert.deepEqual(withoutOverdue && { task: withoutOverdue.task.id, reason: withoutOverdue.reason }, { task: "today-now", reason: "scheduled-today" });
  assert.deepEqual(recommendNextOfflineTask([task("tomorrow", { scheduledDate: "2026-12-11T08:00:00" })], now)?.reason, "upcoming");
  assert.deepEqual(recommendNextOfflineTask([task("backlog", { type: "BACKLOG" })], now)?.reason, "backlog");
  assert.equal(recommendNextOfflineTask([task("skipped", { isSkipped: true })], now), null);
});

test("stop-speaking control recognizes direct phrases without swallowing task commands", () => {
  for (const phrase of ["stop talking", "Skar, stop speaking", "be quiet", "that's enough", "pause your voice"]) {
    assert.equal(isStopSpeakingRequest(phrase), true, phrase);
  }
  for (const phrase of ["stop my timer", "pause music", "quiet the room", "stop talking about DBMS"]) {
    assert.equal(isStopSpeakingRequest(phrase), false, phrase);
  }
});

test("wait and continue are narrow dialogue controls", () => {
  for (const phrase of ["wait", "Skar, hold on", "one moment", "pause there"]) {
    assert.equal(isWaitRequest(phrase), true, phrase);
  }
  for (const phrase of ["continue", "go on", "resume speaking", "keep going"]) {
    assert.equal(isContinueSpeakingRequest(phrase), true, phrase);
  }
  for (const phrase of ["wait for my class", "continue my task", "continue playing music"]) {
    assert.equal(isWaitRequest(phrase) || isContinueSpeakingRequest(phrase), false, phrase);
  }
});

test("offline timetable queries recognize weekdays and resolve to the intended occurrence", () => {
  for (const [phrase, weekday, nextWeek] of [
    ["what classes do I have Monday?", 1, false],
    ["what's on my timetable Friday", 5, false],
    ["show me Tuesday's tasks", 2, false],
    ["list tasks for next Wednesday", 3, true],
    ["what do I have on Thurs?", 4, false],
    ["What about Friday?", 5, false],
    ["How about next Sunday?", 0, true],
    ["show my Monday classes", 1, false],
  ]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "list", list: "weekday", weekday, nextWeek }, phrase);
  }
  const thursday = new Date("2026-12-03T09:00:00");
  assert.equal(resolveWeekdayDate(thursday, 4).toDateString(), thursday.toDateString());
  assert.equal(resolveWeekdayDate(thursday, 1).toDateString(), new Date("2026-12-07T09:00:00").toDateString());
  assert.equal(resolveWeekdayDate(thursday, 4, true).toDateString(), new Date("2026-12-10T09:00:00").toDateString());
});

test("offline habit listing recognizes explicit recurring-habit requests", () => {
  for (const phrase of ["show my habits", "list habits", "what habits do I have?", "Skar, show me my recurring habits"]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "list", list: "habits" }, phrase);
  }
  assert.deepEqual(parseLocalCommand("show my habits and then delete reading"), null);
});

test("offline habit creation supports daily and selected-weekday recurrence", () => {
  assert.deepEqual(parseLocalCommand("create a daily habit called Read"),
    { kind: "create", title: "Read", list: "daily habit" });
  assert.deepEqual(parseLocalCommand("make a habit called Gym every Monday, Wednesday and Friday"),
    { kind: "create", title: "Gym", list: "weekly habit", repeatDays: "1,3,5" });
  assert.deepEqual(parseLocalCommand("new weekly habit named Walk on weekends"),
    { kind: "create", title: "Walk", list: "weekly habit", repeatDays: "0,6" });
  assert.equal(parseLocalCommand("Create a daily habit across all 7 days"), null,
    "Recurrence wording without a title must clarify instead of becoming the task title.");
  assert.deepEqual(parseLocalCommand("Create a daily habit called Tea Time every day"),
    { kind: "create", title: "Tea Time", list: "weekly habit", repeatDays: "0,1,2,3,4,5,6" });
  assert.equal(parseLocalCommand("Create a habit called Tea Time across all seven days from 7pm to 8pm at tier A"), null,
    "Unmodeled schedule and priority clauses must not be embedded into a habit title.");
  assert.equal(parseLocalCommand("Create a habit called Tea Time every day from 7:00 p.m. to 8:00 p.m."), null,
    "Unmodeled clock times must not be embedded into a habit title.");
  assert.equal(parseLocalCommand("create a weekly habit called Gym every Monday and never skip"), null);
  assert.equal(parseLocalCommand("create a weekly habit called Gym every occasionally"), null);
});

test("offline assistant can change only an explicitly named habit's repeat days", () => {
  assert.deepEqual(parseLocalCommand("change habit Gym to Mondays, Wednesdays and Fridays"),
    { kind: "repeat", target: "Gym", repeatDays: "1,3,5" });
  assert.deepEqual(parseLocalCommand("set my habit Reading for weekdays"),
    { kind: "repeat", target: "Reading", repeatDays: "1,2,3,4,5" });
  assert.deepEqual(parseLocalCommand("reschedule habit Yoga on weekends"),
    { kind: "repeat", target: "Yoga", repeatDays: "0,6" });
  assert.equal(parseLocalCommand("change habit Gym to occasionally"), null);
  assert.equal(parseLocalCommand("change habit Gym to Mondays and then delete Reading"), null);
  assert.equal(parseLocalCommand("don't change habit Gym to weekdays"), null);
});

test("offline assistant can skip or restore one explicitly named habit occurrence", () => {
  assert.deepEqual(parseLocalCommand("skip today's habit Gym"), { kind: "skipOccurrence", target: "Gym" });
  assert.deepEqual(parseLocalCommand("skip Gym today"), { kind: "skipOccurrence", target: "Gym" });
  assert.deepEqual(parseLocalCommand("restore habit Gym"), { kind: "restoreOccurrence", target: "Gym" });
  assert.deepEqual(parseLocalCommand("undo skip for habit Gym today"), { kind: "restoreOccurrence", target: "Gym" });
  assert.equal(parseLocalCommand("skip Gym tomorrow"), null);
  assert.equal(parseLocalCommand("skip habit Gym and then delete Reading"), null);
  assert.equal(parseLocalCommand("don't skip Gym today"), null);
});

test("offline assistant resolves a single future weekday occurrence without changing recurrence", () => {
  for (const command of [parseLocalCommand("skip Gym this Sunday"), parseLocalCommand("skip it this Sunday")]) {
    assert.equal(command.kind, "skipOccurrence");
    assert.equal(command.occurrenceDate !== undefined, true);
    assert.equal(new Date(command.occurrenceDate).getDay(), 0);
    assert.ok(new Date(command.occurrenceDate).getTime() >= Date.now() - 60_000);
  }
  const restored = parseLocalCommand("restore habit Reading next Monday");
  assert.equal(restored.kind, "restoreOccurrence");
  assert.equal(new Date(restored.occurrenceDate).getDay(), 1);
  assert.ok(new Date(restored.occurrenceDate).getTime() > Date.now());
  assert.equal(parseLocalCommand("skip Gym next month"), null);
  assert.equal(parseLocalCommand("skip Gym this Sunday and delete Reading"), null);
});

test("offline sync status recognizes queue and conflict questions", () => {
  for (const phrase of ["what hasn't synced?", "which tasks have not synced", "what is waiting to sync", "show unsynced changes", "is everything synced?"]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "syncStatus" }, phrase);
  }
  assert.deepEqual(parseLocalCommand("show my tasks"), { kind: "list", list: "all" });
});

test("offline sync recovery requires an explicit retry request", () => {
  for (const text of ["try syncing my changes again", "retry upload tasks", "sync my pending changes again"]) {
    assert.deepEqual(parseLocalCommand(text), { kind: "retrySync" });
  }
  assert.equal(parseLocalCommand("what hasn't synced")?.kind, "syncStatus");
  assert.equal(parseLocalCommand("sync my changes automatically forever"), null);
});

test("offline backlog intent resolves varied read phrasing while mutations stay unresolved", () => {
  for (const phrase of [
    "What work is waiting in my backlog?",
    "Anything I can pick up from the brain dump",
    "Show everything saved for later",
    "Which backlog items are still open?",
    "What have I put aside for later?",
    "Can you pull up my brain dump?",
    "Anything waiting in the backlog?",
  ]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "list", list: "backlog" }, phrase);
  }
  assert.deepEqual(parseLocalCommand("How many tasks are in my backlog?"),
    { kind: "search", query: "", list: "backlog" });
  for (const phrase of [
    "Create a task in my backlog",
    "Move the task to my backlog",
    "Delete the old item from my backlog",
    "Archive the finished items in my backlog",
    "Clear out my backlog",
    "What is in my backlog, then move the first item to tomorrow",
    "Create a habit and add a task to my backlog",
  ]) assert.equal(parseLocalCommand(phrase), null, phrase);
});

test("offline agenda intent handles clear indirect questions and rejects mutation-shaped requests", () => {
  for (const phrase of ["Anything important on my plate today?", "How does tomorrow look for tasks?", "What work is still left today?"]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "list", list: phrase.includes("tomorrow") ? "tomorrow" : "today" }, phrase);
  }
  assert.deepEqual(parseLocalCommand("Which tasks are overdue?"), { kind: "list", list: "overdue" });
  for (const phrase of ["Create a task for today"]) {
    assert.equal(parseLocalCommand(phrase), null, phrase);
  }
  assert.deepEqual(parseLocalCommand("Move my task to tomorrow"), { kind: "move", target: "my task", day: "tomorrow" });
});

test("offline task search recognizes clear requests and filters the local task projection", () => {
  assert.deepEqual(parseLocalCommand("find tasks about networks"), { kind: "search", query: "networks", list: "all" });
  assert.deepEqual(parseLocalCommand("search the backlog for project notes"), { kind: "search", query: "project notes", list: "backlog" });
  assert.deepEqual(parseLocalCommand("look for lab in my habits"), { kind: "search", query: "lab", list: "habits" });
  assert.equal(parseLocalCommand("find tasks about networks and then delete one"), null);
  const tasks = [
    { id: "1", title: "Networks exam", type: "DAILY", description: "review notes", isCompleted: false },
    { id: "2", title: "Networks project", type: "BACKLOG", venue: "SJT423", isCompleted: false },
    { id: "3", title: "Networks habit", type: "WEEKLY", isCompleted: false },
    { id: "4", title: "Done networks", type: "DAILY", isCompleted: true },
    { id: "5", title: "Data Structures and Algorithms", type: "BACKLOG", isCompleted: false },
    { id: "6", title: "Software Engineering Lab", type: "BACKLOG", isCompleted: false },
    { id: "7", title: "Network Engineering", type: "BACKLOG", isCompleted: false },
  ];
  assert.deepEqual(searchOfflineTasks(tasks, "networks", "all").matches.map(task => task.id), ["1", "3", "2"]);
  assert.deepEqual(searchOfflineTasks(tasks, "networks", "backlog").matches.map(task => task.id), ["2"]);
  assert.deepEqual(searchOfflineTasks(tasks, "networks", "habits").matches.map(task => task.id), ["3"]);
  assert.deepEqual(searchOfflineTasks(tasks, "networks sjt423", "all").matches.map(task => task.id), ["2"]);
  assert.deepEqual(searchOfflineTasks(tasks, "DSA", "all").matches.map(task => task.id), ["5"]);
  assert.equal(searchOfflineTasks(tasks, "DSA", "today").total, 0, "Fuzzy candidates must still honor list scope.");
  assert.deepEqual(searchOfflineTasks(tasks, "softwre engneering", "all").matches.map(task => task.id), ["6", "7"],
    "The closest title ranks first while related fallback candidates remain visible for user disambiguation.");
  const manyTasks = Array.from({ length: 60 }, (_, index) => ({ id: `open-${index}`, title: `Open task ${index}`, isCompleted: false }));
  assert.equal(searchOfflineTasks(manyTasks, "", "all", { status: "open", limit: 50 }).matches.length, 50,
    "A titles-only inventory can return a bounded larger page without changing the default search page size.");
  assert.equal(searchOfflineTasks(manyTasks, "", "all", { status: "open", limit: 50 }).total, 60);
  assert.equal(searchOfflineTasks(manyTasks, "", "all", { status: "open" }).matches.length, 8);
  assert.deepEqual(searchOfflineTasks(tasks, "networks", "all").matches.map(task => task.id), ["1", "3", "2"],
    "Literal results take precedence over similar fallback candidates.");
  assert.equal(searchOfflineTasks(tasks, "missing", "all").total, 0);
});

test("fuzzy offline task titles only rank safe clarification candidates", () => {
  const tasks = [
    { id: "compiler", title: "Compiler revision" },
    { id: "database", title: "Database revision" },
    { id: "finished", title: "Compiler revision", isCompleted: true },
    { id: "skipped", title: "Operating systems revision", isSkipped: true },
  ];
  assert.deepEqual(rankOfflineTaskTitleCandidates(tasks, "my Compiler revision task").map(task => task.id), ["compiler", "finished", "database"]);
  assert.deepEqual(rankOfflineTaskTitleCandidates(tasks, "compiler revision", 1).map(task => task.id), ["compiler"]);
  assert.deepEqual(rankOfflineTaskTitleCandidates(tasks, "", 5), []);
});

test("natural task descriptions fall back from substring to clarification-only title ranking", () => {
  const tasks = [
    { id: "lab", title: "Software Engineering Lab", isCompleted: false },
    { id: "notes", title: "Software Engineering notes", isCompleted: false },
    { id: "math", title: "Math revision", isCompleted: false },
  ];

  // Regression from the physical acceptance report: the spoken description
  // is a meaningful subset of the title, but not a literal substring match.
  assert.deepEqual(findOfflineTaskTitleCandidates(tasks, "my software engineering task").map(task => task.id), ["lab", "notes"]);
  assert.deepEqual(findOfflineTaskTitleCandidates(tasks, "software engineering lab").map(task => task.id), ["lab"]);
  assert.deepEqual(findOfflineTaskTitleCandidates(tasks, "something unrelated"), []);
  assert.deepEqual(parseLocalCommand("Mark my software engineering task done"),
    { kind: "complete", target: "my software engineering task" });
  assert.deepEqual(parseLocalCommand("Mak my software engineering task done"),
    { kind: "complete", target: "my software engineering task" },
    "A single speech-recognition typo in the action verb is recoverable when only one complete command grammar matches.");
  assert.equal(parseLocalCommand("Mak my software engineering task"), null,
    "A typo without enough action context is not guessed into a mutation.");
});

test("lightweight title synonyms improve clarification candidates without exact-mutation authority", () => {
  const task = { id: "revision", title: "Compiler revision", version: 2 };
  assert.deepEqual(rankOfflineTaskTitleCandidates([task], "review"), [task]);
  assert.deepEqual(rankOfflineTaskTitleCandidates([task], "change"), []);
});

test("generated title initials and single-token recognition slips only suggest candidates", () => {
  const tasks = [
    { id: "dsa", title: "Data Structures and Algorithms" },
    { id: "software", title: "Software Engineering Lab" },
  ];
  assert.deepEqual(findOfflineTaskTitleCandidates(tasks, "DSA"), [tasks[0]]);
  assert.deepEqual(findOfflineTaskTitleCandidates(tasks, "softwre engneering"), [tasks[1]]);
});

test("offline task detail requests resolve to a read-only task inspection intent", () => {
  for (const phrase of ["show details for Software Engineering", "view details of Software Engineering", "tell me more about Software Engineering", "what are the details for Software Engineering", "describe Software Engineering"]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "details", target: "Software Engineering" }, phrase);
  }
  assert.equal(parseLocalCommand("show details for Software Engineering and then delete it"), null);
  assert.equal(parseLocalCommand("show details for"), null);
});

test("offline task detail formatting includes relevant habit and schedule fields", () => {
  const details = formatOfflineTaskDetails({ title: "Software Engineering", type: "WEEKLY", tier: "S", category: "ACADEMICS",
    repeatDays: "1,3,5", plannedStartTime: "2026-12-07T09:00:00+05:30", plannedEndTime: "2026-12-07T09:50:00+05:30",
    venue: "SJT423", frequency: 2, completedFrequency: 1, isCompleted: false, description: "Review lecture notes" });
  assert.match(details, /Habit · Tier S · Academics/);
  assert.match(details, /Repeats: Monday, Wednesday, Friday/);
  assert.match(details, /Time \/ venue: .*SJT423/);
  assert.match(details, /Progress: 1 of 2 repetitions/);
  assert.match(details, /Notes: Review lecture notes/);
  assert.match(details, /Status: Open/);
});

test("offline task filters and sorting match explicit status, tier, category, date, and sort requests", () => {
  assert.deepEqual(parseLocalCommand("show completed tasks"), { kind: "search", query: "", list: "all", status: "completed" });
  assert.deepEqual(parseLocalCommand("show S-tier tasks"), { kind: "search", query: "", list: "all", tier: "S" });
  assert.deepEqual(parseLocalCommand("list academic tasks sorted by deadline"),
    { kind: "search", query: "", list: "all", category: "ACADEMICS", sortBy: "deadline" });
  assert.deepEqual(parseLocalCommand("sort my tasks by newest"), { kind: "search", query: "", list: "all", sortBy: "newest" });
  const now = new Date("2026-12-03T12:00:00");
  const tasks = [
    { id: "low", title: "Zulu review", type: "DAILY", tier: "C", category: "ACADEMICS", isCompleted: false, deadline: "2026-12-04T00:00:00", scheduledDate: "2026-12-03T00:00:00", createdAt: "2026-12-01T00:00:00" },
    { id: "high", title: "Alpha exam", type: "DAILY", tier: "S", category: "ACADEMICS", isCompleted: false, deadline: "2026-12-03T10:00:00", scheduledDate: "2026-12-03T00:00:00", createdAt: "2026-12-02T00:00:00" },
    { id: "done", title: "Finished notes", type: "DAILY", tier: "S", category: "ACADEMICS", isCompleted: true, deadline: "2026-12-02T00:00:00" },
    { id: "other", title: "Workout", type: "DAILY", tier: "A", category: "HEALTH", isCompleted: false, scheduledDate: "2026-12-04T00:00:00" },
    { id: "class-template", title: "Software Engineering", type: "WEEKLY", tier: "S", isCompleted: false, repeatDays: "4" },
    { id: "class-instance", templateId: "class-template", title: "Software Engineering", type: "DAILY", tier: "S", isCompleted: false, scheduledDate: "2026-12-03T00:00:00" },
  ];
  assert.deepEqual(searchOfflineTasks(tasks, "", "all", { status: "completed", referenceDate: now }).matches.map(task => task.id), ["done"]);
  assert.deepEqual(searchOfflineTasks(tasks, "", "all", { tier: "S", category: "ACADEMICS", sortBy: "deadline", referenceDate: now }).matches.map(task => task.id), ["high"]);
  assert.deepEqual(searchOfflineTasks(tasks, "", "today", { status: "open", sortBy: "priority", referenceDate: now }).matches.map(task => task.id), ["high", "class-instance", "low"]);
});

test("offline timetable details show valid times and only a nonblank venue", () => {
  const details = formatTaskScheduleDetails({ plannedStartTime: "2026-12-03T08:00:00", plannedEndTime: "2026-12-03T08:50:00", venue: "  SJT423  " });
  assert.match(details, /\d{1,2}:\d{2}/);
  assert.match(details, /–/);
  assert.match(details, /SJT423/);
  assert.equal(formatTaskScheduleDetails({ plannedStartTime: null, plannedEndTime: null, venue: "  " }), "");
});

test("sync summary names local changes but never returns raw mutation errors or payloads", () => {
  const summary = formatPendingSyncSummary([
    { operation: "CREATE_TASK", entityId: "local-a", payload: { title: "Read notes", secret: "hidden" }, lastError: "raw server detail" },
    { operation: "UPDATE_TASK", entityId: "task-b", payload: {}, rejected: true, lastError: "private server response" },
  ], [{ id: "task-b", title: "Review lab" }]);
  assert.match(summary, /2 task changes not yet synced; 1 need attention/);
  assert.match(summary, /Added “Read notes” — waiting to sync/);
  assert.match(summary, /Updated “Review lab” — needs attention/);
  assert.doesNotMatch(summary, /hidden|server detail|private/);
});

test("wake-name normalization remains a prefix-only operation", () => {
  assert.equal(normalizeUtterance("Skar, move the lab to tomorrow"), "move the lab to tomorrow");
  assert.deepEqual(parseLocalCommand("schedule the class tomorrow"), null);
});

test("navigation intent recognizes explicit natural phrases and their aliases", () => {
  const examples = [
    ["Skar, take me to my quests", "tasks"],
    ["please open the analysis tab", "analysis"],
    ["switch to the brain dump page", "backlog"],
    ["go to family", "fam"],
    ["bring up my focus timer", "focus"],
    ["show me settings", "settings"],
    ["let me see the assistant", "assistant"],
  ];
  for (const [phrase, expected] of examples) {
    assert.equal(parseNavigationCommand(phrase), expected, phrase);
  }
});

test("navigation intent does not absorb ordinary task and agenda requests", () => {
  for (const phrase of ["show my tasks today", "what should I work on next?", "add a task called study", "tasks are hard"]) {
    assert.equal(parseNavigationCommand(phrase), null, phrase);
  }
  assert.deepEqual(parseLocalCommand("show my tasks today"), { kind: "list", list: "today" });
});

test("singular task-list speech transcripts remain reads instead of becoming navigation", () => {
  for (const phrase of ["Show my task", "Show me my task", "List my task"]) {
    assert.deepEqual(parseLocalCommand(phrase), { kind: "list", list: "all" }, phrase);
    assert.equal(parseNavigationCommand(phrase), null, phrase);
  }
  assert.equal(parseNavigationCommand("open my task"), "tasks");
  assert.equal(parseNavigationCommand("show me the tasks page"), "tasks");
});

test("offline theme commands resolve every shipped theme by full name or ID", () => {
  for (const theme of themes) {
    const byName = themes.find(item => item.name === theme.name);
    assert.deepEqual(parseThemeCommand(`use ${theme.name}`, themes), { id: byName.id, name: byName.name }, theme.name);
    assert.deepEqual(parseThemeCommand(`Skar, switch theme to ${theme.id}`, themes), { id: theme.id, name: theme.name }, theme.id);
  }
  assert.deepEqual(parseThemeCommand("change the appearance to Orchid", themes),
    { id: "orchid-01", name: "Orchid" });
  assert.deepEqual(parseThemeCommand("switch to theme Pastel Aurora", themes),
    { id: themes.find(theme => theme.name === "Pastel Aurora").id, name: "Pastel Aurora" });
  for (const theme of themes) {
    assert.deepEqual(parseThemeCommand(`theme ko ${theme.id} pe set karo`, themes), { id: theme.id, name: theme.name }, `Hinglish ${theme.id}`);
    assert.deepEqual(parseThemeCommand(`थीम को ${theme.id} पर लगाओ`, themes), { id: theme.id, name: theme.name }, `Hindi ${theme.id}`);
  }
  assert.equal(parseThemeCommand("use an imaginary theme", themes), null);
  assert.equal(parseThemeCommand("don't use Orchid", themes), null);
  assert.equal(parseThemeCommand("Orchid ko mat lagao", themes), null);
  assert.equal(parseThemeCommand("थीम को orchid-01 पर लगाओ और वॉलपेपर छुपाओ", themes), null);
  assert.equal(parseThemeCommand("tell me about the Orchid theme", themes), null);
});

test("offline appearance commands change only explicit wallpaper and mascot animation settings", () => {
  assert.deepEqual(parseAppearanceCommand("show the wallpaper"), { kind: "wallpaper", enabled: true });
  assert.deepEqual(parseAppearanceCommand("turn off theme wallpapers"), { kind: "wallpaper", enabled: false });
  assert.deepEqual(parseAppearanceCommand("animate the characters"), { kind: "characterAnimations", enabled: true });
  assert.deepEqual(parseAppearanceCommand("reduce animations for a low-end device"), { kind: "characterAnimations", enabled: false });
  assert.deepEqual(parseAppearanceCommand("turn off character animations"), { kind: "characterAnimations", enabled: false });
  assert.deepEqual(parseAppearanceCommand("wallpaper dikhao"), { kind: "wallpaper", enabled: true });
  assert.deepEqual(parseAppearanceCommand("वॉलपेपर दिखाओ"), { kind: "wallpaper", enabled: true });
  assert.deepEqual(parseAppearanceCommand("theme wallpaper chhupa do"), { kind: "wallpaper", enabled: false });
  assert.deepEqual(parseAppearanceCommand("character animations chalu karo"), { kind: "characterAnimations", enabled: true });
  assert.deepEqual(parseAppearanceCommand("character animation band karo"), { kind: "characterAnimations", enabled: false });
  assert.equal(parseAppearanceCommand("don't hide the wallpaper"), null);
  assert.equal(parseAppearanceCommand("wallpaper mat dikhao"), null);
  assert.equal(parseAppearanceCommand("वॉलपेपर दिखाओ और एनिमेशन चालू करो"), null);
  assert.equal(parseAppearanceCommand("hide wallpaper and then turn on animations"), null);
  assert.equal(parseAppearanceCommand("change my notification settings"), null);
});

test("reminder listing has a narrow offline intent matcher", () => {
  for (const phrase of ["show my reminders", "list reminders", "what are my scheduled reminders?", "check reminders"]) {
    assert.equal(isReminderListRequest(phrase), true, phrase);
  }
  assert.equal(isReminderListRequest("remind me to call home tomorrow at 8 PM"), false);
  assert.equal(isReminderListRequest("what should I remember?"), false);
});

test("spoken ordinal references resolve all five displayed task choices", () => {
  for (const [phrase, index] of [["first", 0], ["second one", 1], ["number 3", 2], ["option four", 3], ["the fifth", 4]]) {
    assert.equal(taskReference(phrase), index, phrase);
  }
  assert.equal(taskReference("sixth"), null);
});

test("natural references to a just-found or just-created task use only current selection", () => {
  for (const phrase of ["the one task you just found", "that task you found", "the task I just created",
    "the one you just showed me", "the task we just mentioned"]) {
    assert.equal(taskReference(phrase), "current", phrase);
  }
  assert.equal(taskReference("a task about compiler work"), null);
  assert.equal(taskReference("the task I mentioned last week"), null);
  const correction = parseLocalCommand("Make the one task you just found high priority");
  assert.deepEqual(correction, { kind: "prioritize", target: "the one task you just found", tier: "A" });
  assert.equal(taskReference(correction.target), "current");
});

test("offline fast path refuses to partially execute chained or negated requests", () => {
  assert.equal(parseLocalCommand("add reading and then move DBMS to tomorrow"), null);
  assert.equal(parseLocalCommand("don't complete the assignment"), null);
  assert.equal(parseLocalCommand("add bread and milk to my list"), null);
});

test("offline task corrections preserve contextual references for the latest single task", () => {
  assert.deepEqual(parseLocalCommand("Make it urgent"), { kind: "prioritize", target: "it", tier: "S" });
  assert.deepEqual(parseLocalCommand("Rename that to Review compiler diagnostics"),
    { kind: "rename", target: "that", title: "Review compiler diagnostics" });
  assert.equal(parseLocalCommand("Don't delete it"), null);
  assert.equal(parseLocalCommand("Make it urgent and then delete that"), null);
});

test("Nova priority requests update existing tasks instead of creating new ones", () => {
  assert.deepEqual(parseLocalCommand("Make the new task tier a"), { kind: "prioritize", target: "the new task", tier: "A" });
  assert.deepEqual(parseLocalCommand("The existing task called new task change it to tier a"), { kind: "prioritize", target: "new task", tier: "A" });
  assert.deepEqual(parseLocalCommand("Hey Nova, set DBMS to tier B"), { kind: "prioritize", target: "DBMS", tier: "B" });
  assert.equal(parseLocalCommand("Do not make the new task tier A"), null);
});

test("a current tier selection is not a destination priority", async () => {
  const { parseCurrentTierChoice } = await import("../src/lib/assistant/localCommands.ts");
  assert.equal(parseCurrentTierChoice("The task I want to change is the one with Tier C"), "C");
  assert.equal(parseCurrentTierChoice("the one with C tier"), "C");
  assert.equal(parseCurrentTierChoice("Change the task with tier C to tier A"), null);
});
