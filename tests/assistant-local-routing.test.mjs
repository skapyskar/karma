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

const { isPreferenceManagementMutation, localCommandRoute, mayExecuteLocalAction } = await import("../src/lib/assistant/localRoutingPolicy.ts");
const { interpretLocalRequest, parseLocalCommand } = await import("../src/lib/assistant/localCommands.ts");

const interpretedCommand = text => {
  const interpretation = interpretLocalRequest(text);
  if (interpretation.intent === "unresolved" || !interpretation.actions.length) return null;
  return interpretation.actions.length === 1 ? interpretation.actions[0] :
    { kind: "compound", actions: interpretation.actions };
};
const route = (text, options = {}) => localCommandRoute(text, interpretedCommand(text), { onlineEnabled: true, ...options });

test("complete single-action commands stay on the offline fast path", () => {
  assert.equal(route("show my backlog").route, "local");
  for (const text of ["what's in my backlog", "what is in the backlog", "what do I have in my backlog", "show me what's in my backlog"]) {
    assert.deepEqual(parseLocalCommand(text), { kind: "list", list: "backlog" }, text);
    assert.equal(route(text).route, "local", text);
  }
  assert.equal(route("add a task called revise OS to my backlog").route, "local");
  assert.equal(route("create a habit called reading every Monday and Wednesday").route, "local");
  assert.equal(route("Mak my software engineering task done").route, "local",
    "A unique one-edit action-verb correction remains deterministic and does not require online AI.");
});

test("explicit task copy requests share one offline primitive across destinations and languages", () => {
  assert.deepEqual(parseLocalCommand("Copy task called Compiler to Backlog"),
    { kind: "duplicate", title: "Compiler", destination: "BACKLOG" });
  assert.deepEqual(parseLocalCommand("Copy task called Compiler to Daily"),
    { kind: "duplicate", title: "Compiler", destination: "DAILY" });
  assert.deepEqual(parseLocalCommand("Copy task called Compiler to Habits"),
    { kind: "duplicate", title: "Compiler", destination: "WEEKLY" });
  assert.deepEqual(parseLocalCommand("Compiler task ko backlog me copy karo"),
    { kind: "duplicate", title: "Compiler", destination: "BACKLOG" });
  assert.deepEqual(parseLocalCommand("Compiler task को डंप में कॉपी कर दो"),
    { kind: "duplicate", title: "Compiler", destination: "BACKLOG" });
  assert.deepEqual(route("Copy task called Compiler to Daily"), { route: "local", reason: "complete-supported-command" });
});

test("independent explicit local copies compose through repeated duplicate primitives", () => {
  assert.deepEqual(parseLocalCommand("Copy task called Compiler to Backlog and copy task called Review to Daily"), {
    kind: "compound", actions: [
      { kind: "duplicate", title: "Compiler", destination: "BACKLOG" },
      { kind: "duplicate", title: "Review", destination: "DAILY" },
    ],
  });
  assert.deepEqual(route("Copy task called Compiler to Backlog and copy task called Review to Daily"),
    { route: "local", reason: "complete-supported-command" });
});

test("bounded manual task fields parse as one reusable offline edit primitive", () => {
  assert.deepEqual(parseLocalCommand("Set the venue for Compiler to Room 402"),
    { kind: "editFields", target: "Compiler", updates: { venue: "Room 402" } });
  assert.deepEqual(parseLocalCommand("Set duration for Compiler to 25 minutes"),
    { kind: "editFields", target: "Compiler", updates: { allocatedDuration: 25 } });
  assert.deepEqual(parseLocalCommand("Set repetition count for Compiler to 3"),
    { kind: "editFields", target: "Compiler", updates: { frequency: 3 } });
  assert.deepEqual(parseLocalCommand("Clear venue for Compiler"),
    { kind: "editFields", target: "Compiler", updates: { venue: null } });
  assert.deepEqual(parseLocalCommand("Clear duration for Compiler"),
    { kind: "editFields", target: "Compiler", updates: { allocatedDuration: null } });
  assert.deepEqual(parseLocalCommand("Set scheduled day for Compiler to 2026-12-30"),
    { kind: "editFields", target: "Compiler", updates: { scheduledDate: new Date("2026-12-30T12:00:00").toISOString() } });
  assert.deepEqual(parseLocalCommand("Clear deadline for Compiler"),
    { kind: "editFields", target: "Compiler", updates: { deadlineTime: null } });
  assert.deepEqual(parseLocalCommand("Set deadline for Compiler to 2026-12-30 17:00"),
    { kind: "editFields", target: "Compiler", updates: { deadlineTime: new Date("2026-12-30T17:00:00").toISOString() } });
  assert.equal(parseLocalCommand("Set scheduled day for Compiler to 2026-02-30"), null);
  assert.equal(parseLocalCommand("Set deadline for Compiler to 2026-12-30 17:75"), null);
  assert.deepEqual(parseLocalCommand("Compiler ka venue Room 402 kar do"),
    { kind: "editFields", target: "Compiler", updates: { venue: "Room 402" } });
  assert.deepEqual(route("Set duration for Compiler to 25 minutes"),
    { route: "local", reason: "complete-supported-command" });
});

test("a read-only correction to a prior request resolves today's task list locally", () => {
  const message = "I meant today's task in my last prompt";
  const parsed = parseLocalCommand(message);
  assert.deepEqual(parsed, { kind: "list", list: "today" });
  const decision = route(message, { history: ["How many open teams do I have and give their titles only?"] });
  assert.equal(decision.route, "local");
  assert.equal(mayExecuteLocalAction(decision.route, true), true,
    "This correction is a read-only task listing; unresolved corrections must still fail closed.");
  const mutationCorrection = route("I meant mark the task done in my last prompt", { history: ["Show my tasks"] });
  assert.notEqual(mutationCorrection.route, "local",
    "Previous-prompt correction recovery must never make a mutation executable on an incomplete reference.");
});

test("ambiguous open-team inventory asks a local clarification instead of listing tasks", () => {
  const text = "How many open teams I have and give their titles only";
  const command = interpretedCommand(text);
  assert.deepEqual(command, { kind: "clarifyInventory", prompt: "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names." });
  assert.equal(localCommandRoute(text, command, { onlineEnabled: true }).route, "local");
  assert.equal(localCommandRoute(text, command, { onlineEnabled: false }).route, "local");
  assert.equal(parseLocalCommand("Show my teams"), null);
  assert.equal(route("Show my teams").route, "online",
    "A clear Fam/team inventory request reaches its account-scoped Fam read path rather than task search.");
});

test("a recognition-dropped plural still routes task listing as a read, not navigation", () => {
  for (const text of ["Show my task", "Show my tasks", "List my task"]) {
    assert.deepEqual(interpretedCommand(text), { kind: "list", list: "all" }, text);
    assert.equal(route(text).route, "local", text);
  }
});

test("explicit timetable day reads use the cached offline schedule instead of provider routing", () => {
  for (const text of ["What classes do I have Monday?", "What is on my timetable Monday?", "Show my schedule Friday"]) {
    const command = interpretedCommand(text);
    assert.equal(command?.kind, "list", text);
    assert.equal(localCommandRoute(text, command, { onlineEnabled: true }).route, "local", text);
    assert.equal(interpretLocalRequest(text).clauses.every(clause => clause.executable), true, text);
  }
});

test("routines, unsupported multi-action requests, and preference management do not become one local task", () => {
  for (const text of [
    "create a study routine that finds my highest priority task and starts a focus session",
    "create two tasks: revise OS for today and learn Docker for my backlog",
    "remove that saved preference",
  ]) {
    assert.notEqual(parseLocalCommand(text)?.kind, "create", text);
    assert.equal(route(text).route, "online", text);
  }
});

test("a duration-bearing habit compound is not misread as a one-off daily task", () => {
  const text = "Create a 25-minute reading habit and add buy a book to my backlog";
  assert.equal(interpretLocalRequest(text).intent, "unresolved");
  assert.ok(interpretLocalRequest(text).unresolvedClauses.some(clause => /habit/i.test(clause)));
  assert.equal(route(text).route, "online");
  assert.equal(parseLocalCommand(text)?.kind, "compound"); // legacy helper is never a route fallback
});

test("a title-shaped parser fallback cannot make an unresolved compound executable offline", () => {
  const text = "add two tasks called milk and do not delete math";
  assert.equal(interpretLocalRequest(text).intent, "unresolved");
  assert.equal(interpretedCommand(text), null);
  assert.equal(route(text).route, "online");
});

test("exported title-less habit requests never become local task mutations", () => {
  const missingTitle = "Create a daily habit across all 7 days";
  const interpretation = interpretLocalRequest(missingTitle);
  assert.equal(interpretation.intent, "unresolved");
  assert.deepEqual(interpretation.actions, []);
  assert.equal(interpretedCommand(missingTitle), null);
  const online = localCommandRoute(missingTitle, null, { onlineEnabled: true });
  assert.equal(online.route, "online");
  assert.equal(mayExecuteLocalAction(online.route, false), false);
  const offline = localCommandRoute(missingTitle, null, { onlineEnabled: false });
  assert.equal(offline.route, "clarify");
  assert.equal(mayExecuteLocalAction(offline.route, false), false);

  const compound = "Remove this early habit and add a daily habit across all 7 days of the week which is named tea time from 7:00 p.m. to 8:00 p.m. at tier A";
  assert.equal(interpretLocalRequest(compound).intent, "unresolved");
  assert.deepEqual(interpretLocalRequest(compound).actions, [],
    "Neither a partial deletion nor a malformed habit create may execute offline.");
  assert.equal(route(compound).route, "online");
  assert.equal(localCommandRoute(compound, null, { onlineEnabled: false }).route, "clarify");
});

test("fully resolved multi-task metadata updates stay offline while unsupported compounds route away", () => {
  assert.equal(route("set Compiler revision to high priority and rename DBMS notes to Review query plans").route, "local");
  assert.equal(route("add Read chapter 7 to my backlog and set Compiler revision to high priority").route, "local");
  assert.equal(route("rename Compiler revision to Compiler review and make DBMS notes low priority and delete old notes").route, "online");
  assert.equal(route("add Read chapter 7 to my backlog and delete Compiler revision").route, "online");
});

test("an explicit sync retry stays local while ambiguous recovery language does not", () => {
  assert.equal(route("try syncing my changes again").route, "local");
  assert.equal(route("what hasn't synced").route, "local");
  assert.equal(route("automatically fix all my sync problems").route, "online");
});

test("a new request is not trapped by a pending choice; a genuine answer remains local", () => {
  assert.equal(route("show my backlog", { hasPendingChoices: true }).route, "online");
  assert.equal(route("the second one", { history: ["Which task did you mean?"], hasPendingChoices: true }).route, "local");
  assert.equal(route("cancel", { hasPendingChoices: true }).route, "local");
});

test("offline clarification cannot execute a partially understood mutation; tapped choices are explicit", () => {
  const create = { kind: "create", title: "Read chapter 4", list: "today" };
  const blocked = localCommandRoute("create a task called Read chapter 4 and start focus", create, { onlineEnabled: false });
  assert.equal(blocked.route, "clarify");
  assert.equal(mayExecuteLocalAction(blocked.route, true), false);
  const selected = localCommandRoute("Software Engineering Lab", null, {
    onlineEnabled: true, hasPendingChoices: true, confirmedChoice: true,
  });
  assert.deepEqual(selected, { route: "local", reason: "clarification-response" });
});

test("contextual task corrections stay local and are limited to the current selection", () => {
  const text = "Make the one task you just found high priority";
  assert.equal(route(text).route, "local");
  assert.equal(parseLocalCommand(text)?.kind, "prioritize");
});

test("incomplete move clarification does not consume unrelated requests or chained actions", () => {
  assert.equal(localCommandRoute("Could you put it off?", null, { onlineEnabled: true, hasIncompleteMoveTarget: true }).route, "local");
  assert.equal(route("show my backlog", { hasIncompleteMoveTarget: true }).route, "local");
  assert.equal(parseLocalCommand("show my backlog")?.kind, "list");
  assert.equal(localCommandRoute("move it and create another task", null, { onlineEnabled: true, hasIncompleteMoveTarget: true }).route, "online");
});

test("context-dependent device controls stay on the conversational route", () => {
  assert.equal(route("pause it", { history: ["Start a focus timer for 25 minutes"] }).route, "online");
});

test("online-disabled complex requests clarify while supported commands remain offline", () => {
  const complex = "create a study routine that reviews my task and starts focus";
  assert.equal(route(complex, { onlineEnabled: false }).route, "clarify");
  assert.equal(route("show my backlog", { onlineEnabled: false }).route, "local");
  assert.equal(route("forget my saved preference", { onlineEnabled: false }).route, "clarify");
});

test("preference changes are recognized separately from task actions", () => {
  for (const text of ["remove that saved preference", "forget my assistant memory", "update my preference"]) {
    assert.equal(isPreferenceManagementMutation(text), true, text);
  }
  assert.equal(isPreferenceManagementMutation("I prefer studying in the morning"), false);
});

test("possessive weekday and habit questions stay local even with a provider", () => {
  for (const [text, expected] of [
    ["what are my monday tasks?", { kind: "list", list: "weekday", weekday: 1, nextWeek: false }],
    ["what are my habits?", { kind: "list", list: "habits" }],
    ["Which are my next Friday tasks?", { kind: "list", list: "weekday", weekday: 5, nextWeek: true }],
  ]) {
    const command = interpretedCommand(text);
    assert.deepEqual(command, expected, text);
    for (const onlineEnabled of [false, true]) assert.equal(localCommandRoute(text, command, { onlineEnabled, history: [] }).route, "local");
  }
});


test("an explicit task inventory after a task-or-Fam clarification remains local", () => {
  const history = ["How many open teams I have and give their titles only", "Do you mean open tasks, or your Fams (teams)? I can list task titles or Fam names."];
  const text = "How many open tasks do I have and give their titles only";
  assert.deepEqual(interpretedCommand(text), { kind: "search", query: "", list: "all", status: "open", titlesOnly: true });
  for (const onlineEnabled of [false, true]) assert.equal(route(text, { history, onlineEnabled }).route, "local");
  assert.equal(route("How many teams do I have and give their names only", { history }).route, "online");
  assert.equal(route("How many open tasks do I have and give their titles only and show my Fams", { history }).route, "online");
});
