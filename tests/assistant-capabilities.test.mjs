import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { ASSISTANT_CAPABILITY_METADATA, capabilitiesForV2Planning, capabilityAvailableInContext, normalizeCapabilityArguments, normalizeWeekdaySet, registerAssistantCapabilities, toolsForContext, validateCapabilityInput, validateTaskScheduleArguments } = await import("../src/lib/assistant/capabilityRegistry.ts");
const { assistantContextDomains } = await import("../src/lib/assistant/contextPolicy.ts");

test("provider preference requests select only the settings capability in English, Hindi, and Hinglish", () => {
  for (const message of ["Switch my AI chat provider to Sarvam", "Sarvam use karo", "ओपनराउटर से सरवम पर स्विच करो"]) {
    assert.deepEqual(assistantContextDomains([message]), ["settings"], message);
  }
  const settingCapability = registerAssistantCapabilities([{ name: "set_ai_chat_provider", description: "Set provider", parameters: { type: "object", properties: {} } }]);
  const settingsTools = toolsForContext(settingCapability, ["settings"]).map(tool => tool.name);
  assert.ok(settingsTools.includes("set_ai_chat_provider"));
  assert.equal(toolsForContext(settingCapability, ["tasks"]).some(tool => tool.name === "set_ai_chat_provider"), false);
});

test("routine draft uses a declared typed preview result and remains scoped to routine requests", async () => {
  const [capability] = registerAssistantCapabilities([{ name: "draft_routine", description: "Draft routine", parameters: {
    type: "object", required: ["name", "steps"], properties: { name: { type: "string" }, steps: { type: "array" } },
  } }]);
  assert.equal(capability.id, "assistant.routines.draft");
  assert.equal(capability.outputSchemaStatus, "declared");
  assert.deepEqual(capability.outputSchema.required, ["routineDraft"]);
  assert.deepEqual(capability.outputSchema.properties.routineDraft.required, ["name", "steps", "preview"]);
  assert.deepEqual(toolsForContext([capability], []).map(tool => tool.name), []);
  assert.deepEqual(toolsForContext([capability], ["routines"]).map(tool => tool.name), ["draft_routine"]);
  const inventory = JSON.parse(await readFile(new URL("../docs/skar/capability-inventory.json", import.meta.url), "utf8"));
  const documented = inventory.capabilities.find(item => item.id === "assistant.routines.draft");
  assert.equal(documented.resultSchemaStatus, capability.outputSchemaStatus);
  assert.equal(documented.schemaSource.resultStatus, capability.outputSchemaStatus);
  assert.match(documented.limitations[0], /Routine drafts contain one to eight steps/);
});

test("productivity, reminders and routine-run reads declare their executor result shapes", async () => {
  const definitions = [
    ["get_productivity", "Read productivity history"],
    ["list_reminders", "Read saved reminders"],
    ["preview_routine_run", "Preview a routine run"],
    ["get_fam_analytics", "Read Fam analytics"],
    ["get_fam_achievements", "Read Fam achievements"],
    ["get_fam_activity", "Read Fam activity"],
    ["get_fam_rank", "Read Fam rank"],
    ["get_fam_rankings", "Read Fam rankings"],
    ["propose_fam_invite", "Preview Fam invite"],
    ["propose_fam_goal", "Preview Fam goal"],
    ["propose_fam_goal_vote", "Preview Fam goal vote"],
    ["propose_fam_goal_contribution", "Preview Fam goal contribution"],
    ["propose_fam_challenge", "Preview Fam challenge"],
    ["propose_fam_challenge_response", "Preview Fam challenge response"],
    ["propose_fam_challenge_contribution", "Preview Fam challenge contribution"],
    ["update_task", "Preview task scheduling and metadata changes"],
    ["delete_task", "Preview task deletion"],
    ["uncomplete_task", "Preview task progress undo"],
    ["apply_schedule_plan", "Apply reviewed schedule plan"],
    ["preview_bulk_move", "Preview bulk move"],
    ["undo_last_action", "Preview undo of the last action"],
    ["get_scene", "Read selected application context"],
    ["plan_schedule", "Preview a schedule"],
    ["preview_timetable", "Preview timetable import"],
    ["preview_vellore_timetable", "Preview Vellore timetable import"],
  ].map(([name, description]) => ({ name, description, parameters: { type: "object", properties: {} } }));
  const capabilities = registerAssistantCapabilities(definitions);
  const inventory = JSON.parse(await readFile(new URL("../docs/skar/capability-inventory.json", import.meta.url), "utf8"));
  for (const capability of capabilities) {
    assert.equal(capability.outputSchemaStatus, "declared", capability.id);
    const documented = inventory.capabilities.find(item => item.id === capability.id);
    assert.equal(documented.resultSchemaStatus, "declared", capability.id);
    assert.equal(documented.schemaSource.resultStatus, "declared", capability.id);
  }
  assert.deepEqual(capabilities.find(item => item.id === "productivity.history.read").outputSchema.required,
    ["days", "activity", "xp", "completedTasks", "current"]);
  assert.deepEqual(capabilities.find(item => item.id === "assistant.reminders.read").outputSchema.required,
    ["reminders", "mayBeTruncated", "deliveryDisclaimer"]);
  assert.ok(Object.hasOwn(capabilities.find(item => item.id === "assistant.routines.run.preview").outputSchema.properties, "routineRunProposal"));
  assert.deepEqual(capabilities.find(item => item.id === "fam.analytics.read").outputSchema.properties.weeklyMomentum.maxItems, 7);
  assert.deepEqual(capabilities.find(item => item.id === "fam.achievements.read").outputSchema.properties.achievements.maxItems, 20);
  assert.deepEqual(capabilities.find(item => item.id === "fam.activity.read").outputSchema.properties.activities.maxItems, 30);
  assert.equal(capabilities.find(item => item.id === "fam.activity.read").outputSchema.properties.nextCursor.type, "string");
  assert.equal(capabilities.find(item => item.id === "fam.activity.read").outputSchema.properties.nextCursor.minLength, 0);
  assert.deepEqual(capabilities.find(item => item.id === "fam.rank.read").outputSchema.properties.globalRank.required, ["rank", "totalFams", "score"]);
  assert.deepEqual(capabilities.find(item => item.id === "fam.rankings.read").outputSchema.properties.rankings.maxItems, 20);
  for (const key of ["famInviteProposal", "famGoalProposal", "famGoalVoteProposal", "famGoalContributionProposal",
    "famChallengeProposal", "famChallengeResponseProposal", "famChallengeContributionProposal"]) {
    assert.ok(capabilities.some(item => Object.hasOwn(item.outputSchema.properties, key)), key);
  }
  for (const id of ["tasks.update", "tasks.delete", "tasks.progress.undo", "schedule.plan.apply", "actions.undo.last"]) {
    const capability = capabilities.find(item => item.id === id);
    const expected = ["alreadyApplied", "approvalId", "appliedCount", "changes", "error", "requiresConfirmation"];
    if (id === "actions.undo.last") expected.push("reason", "undone");
    assert.deepEqual(Object.keys(capability.outputSchema.properties).sort(), expected.sort(), id);
  }
  assert.ok(Object.hasOwn(capabilities.find(item => item.id === "tasks.bulk_move.preview").outputSchema.properties, "bulkMoveSummary"));
  const applicationContext = capabilities.find(item => item.id === "context.application.read");
  assert.deepEqual(applicationContext.outputSchema.required, ["screen", "activeDate", "today"]);
  assert.ok(Object.hasOwn(applicationContext.outputSchema.properties,"pendingTasks"),"legacy/routine scene contract stays available");
  const v2 = capabilitiesForV2Planning(capabilities);
  const v2Application = v2.find(item => item.id === "context.application.read");
  assert.deepEqual(Object.keys(v2Application.outputSchema.properties).sort(), ["activeDate","screen","timeZone","today"]);
  assert.match(v2Application.tool.description,/does not read saved tasks/);
  assert.equal(Object.hasOwn(applicationContext.outputSchema.properties,"pendingTasks"),true,"projection cannot mutate legacy metadata");
  assert.equal(v2.find(item => item.id === "tasks.update"),capabilities.find(item => item.id === "tasks.update"));


  const plan = capabilities.find(item => item.id === "schedule.plan.preview");
  assert.equal(plan.outputSchema.properties.previewOnly.enum[0], true);
  assert.ok(Object.hasOwn(plan.outputSchema.properties, "focusRecommendations"));
  for (const id of ["schedule.timetable.preview", "schedule.vellore_timetable.preview"]) {
    const capability = capabilities.find(item => item.id === id);
    assert.ok(Object.hasOwn(capability.outputSchema.properties, "changes"), id);
    assert.ok(Object.hasOwn(capability.outputSchema.properties, "requiresConfirmation"), id);
  }
});

test("weekday names and ranges normalize to canonical Sunday-zero indices", () => {
  assert.equal(normalizeWeekdaySet("Monday through Friday"), "1,2,3,4,5");
  assert.equal(normalizeWeekdaySet("Mon-Fri"), "1,2,3,4,5");
  assert.equal(normalizeWeekdaySet("weekends"), "0,6");
  assert.equal(normalizeWeekdaySet("1,2,3,4,5"), "1,2,3,4,5");
  assert.equal(normalizeWeekdaySet("Monday plus Funday"), null);
  assert.deepEqual(normalizeCapabilityArguments("create_task", { title: "Read", type: "WEEKLY", repeatDays: "Mon,Tue,Wed,Thu,Fri" }),
    { title: "Read", type: "WEEKLY", repeatDays: "1,2,3,4,5" });
  assert.deepEqual(normalizeCapabilityArguments("create_task", { title: "Run", type: "DAILY", repeatDays: "weekdays" }),
    { title: "Run", type: "WEEKLY", repeatDays: "1,2,3,4,5" });
});

test("backlog and routine-name aliases normalize only when meaning is unambiguous", () => {
  assert.deepEqual(normalizeCapabilityArguments("search_tasks", { status: "BACKLOG" }), { list: "backlog" });
  assert.deepEqual(normalizeCapabilityArguments("create_task", { title: "Buy a book", status: "backlog" }),
    { title: "Buy a book", type: "BACKLOG" });
  assert.deepEqual(normalizeCapabilityArguments("draft_routine", { routine_name: "  Study   reset  " }), { name: "Study reset" });
  assert.deepEqual(normalizeCapabilityArguments("draft_routine", { name: "A", routineName: "B" }), { name: "A", routineName: "B" });
  assert.deepEqual(normalizeCapabilityArguments("search_tasks", { status: "backlog", list: "daily" }),
    { status: "backlog", list: "daily" });
});

test("task search pagination is bounded to the published tool contract", () => {
  assert.deepEqual(normalizeCapabilityArguments("search_tasks", { limit: 100, offset: 5000 }), { limit: 20, offset: 1000 });
  assert.deepEqual(normalizeCapabilityArguments("search_tasks", { limit: 0, offset: -1 }), { limit: 1, offset: 0 });
  assert.deepEqual(normalizeCapabilityArguments("search_tasks", { limit: "20" }), { limit: "20" });
});

test("unrecognized weekday encodings fail schema validation after normalization", () => {
  const [capability] = registerAssistantCapabilities([{ name: "create_task", description: "Create task", parameters: {
    type: "object", required: ["title"], properties: { title: { type: "string" }, repeatDays: {
      type: "string", pattern: "^(?:[0-6](?:,[0-6]){0,6})?$",
    } },
  } }]);
  const malformed = normalizeCapabilityArguments("create_task", { title: "Read", repeatDays: "0123456" });
  assert.equal(validateCapabilityInput(capability, malformed).valid, false);
  const normalized = normalizeCapabilityArguments("create_task", { title: "Read", repeatDays: "Monday-Friday" });
  assert.equal(validateCapabilityInput(capability, normalized).valid, true);
});

test("capability registration gives tools stable IDs and explicit policies", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "create_task", description: "Create task",
    parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  }]);
  assert.equal(capability.id, "tasks.create");
  assert.equal(capability.version, 1);
  assert.equal(capability.policy, "direct");
  assert.equal(capability.offline, "unavailable");
});

test("reminder inspection is read-only, schedule-scoped and has no caller-supplied account ID", () => {
  const capability = ASSISTANT_CAPABILITY_METADATA.list_reminders;
  const [registered] = registerAssistantCapabilities([{ name: "list_reminders", description: "List reminders", parameters: { type: "object", properties: {} } }]);
  assert.equal(capability.id, "assistant.reminders.read");
  assert.equal(capability.policy, "read");
  assert.equal(capability.risk, "read");
  assert.deepEqual(capability.contextDomains, ["reminders"]);
  assert.deepEqual(capability.requiredPermissions, []);
  assert.equal(capability.reversible, false);
  assert.deepEqual(validateCapabilityInput(registered, {}), { valid: true });
  assert.match(validateCapabilityInput(registered, { userId: "other" }).error, /not allowed/);
});

test("reminder creation is scoped, offset-timed, and does not claim delivery or undo support", () => {
  const capability = ASSISTANT_CAPABILITY_METADATA.create_reminder;
  const [registered] = registerAssistantCapabilities([{ name: "create_reminder", description: "Save a reminder", parameters: {
    type: "object", required: ["title", "scheduledAt"], properties: {
      title: { type: "string", minLength: 1, maxLength: 200 },
      scheduledAt: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:\\d{2})$" },
      timeZone: { type: "string", maxLength: 100 }, taskId: { type: "string", maxLength: 100 },
      repeatDays: { type: "string", pattern: "^[0-6](?:,[0-6]){0,6}$" },
    },
  } }]);
  assert.equal(capability.id, "assistant.reminders.create");
  assert.equal(capability.policy, "direct");
  assert.equal(capability.reversible, false);
  assert.deepEqual(capability.contextDomains, ["reminders"]);
  assert.deepEqual(validateCapabilityInput(registered, { title: "Take medicine", scheduledAt: "2026-12-11T09:00:00+05:30" }), { valid: true });
  assert.match(validateCapabilityInput(registered, { title: "Take medicine", scheduledAt: "2026-12-11T09:00:00" }).error, /invalid format/);
  assert.match(validateCapabilityInput(registered, { title: "Take medicine", scheduledAt: "2026-12-11T09:00:00Z", userId: "other" }).error, /not allowed/);
});

test("habit occurrence capability is date-specific, version-checked, account-scoped and explicitly restorable", () => {
  const capability = ASSISTANT_CAPABILITY_METADATA.set_habit_occurrence;
  const [registered] = registerAssistantCapabilities([{ name: "set_habit_occurrence", description: "Skip or restore one occurrence", parameters: {
    type: "object", required: ["taskId", "expectedVersion", "scheduledDate", "skipped"], properties: {
      taskId: { type: "string", minLength: 1, maxLength: 100 },
      expectedVersion: { type: "integer", minimum: 1 },
      scheduledDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      skipped: { type: "boolean" },
    },
  } }]);
  assert.equal(capability.id, "tasks.habit.occurrence.set");
  assert.equal(capability.policy, "direct");
  assert.equal(capability.reversible, false, "restore is an explicit inverse; generic undo does not claim support");
  assert.deepEqual(capability.contextDomains, ["tasks"]);
  assert.deepEqual(validateCapabilityInput(registered, {
    taskId: "habit-1", expectedVersion: 3, scheduledDate: "2026-12-11", skipped: true,
  }), { valid: true });
  assert.match(validateCapabilityInput(registered, {
    taskId: "habit-1", expectedVersion: 3, scheduledDate: "tomorrow", skipped: true,
  }).error, /invalid format/);
  assert.match(validateCapabilityInput(registered, {
    taskId: "habit-1", expectedVersion: 3, scheduledDate: "2026-12-11", skipped: "no",
  }).error, /must be a boolean/);
  assert.match(validateCapabilityInput(registered, {
    taskId: "habit-1", expectedVersion: 3, scheduledDate: "2026-12-11", skipped: true, userId: "other",
  }).error, /not allowed/);
});

test("unregistered or duplicate tools fail registry construction", () => {
  const tool = { name: "create_task", description: "Create task", parameters: { type: "object", properties: {} } };
  assert.throws(() => registerAssistantCapabilities([{ ...tool, name: "new_unknown_tool" }]), /no policy metadata/);
  assert.throws(() => registerAssistantCapabilities([tool, tool]), /Duplicate assistant capability/);
});

test("argument validation rejects unknown fields and malformed nested values", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "preview_timetable", description: "Preview",
    parameters: { type: "object", required: ["items"], properties: { items: { type: "array", maxItems: 2, items: {
      type: "object", required: ["title", "destination", "tier", "start", "end"], properties: {
        title: { type: "string" }, venue: { type: "string" }, destination: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
        tier: { type: "string", enum: ["S", "A", "B", "C"] }, start: { type: "string" }, end: { type: "string" },
      },
    } } } },
  }]);
  const valid = { items: [{ title: "Math", destination: "WEEKLY", tier: "S", start: "2026-12-07T09:00:00+05:30", end: "2026-12-07T10:00:00+05:30", venue: "SJT" }] };
  assert.deepEqual(validateCapabilityInput(capability, valid), { valid: true });
  assert.match(validateCapabilityInput(capability, { ...valid, extra: true }).error, /not allowed/);
  assert.match(validateCapabilityInput(capability, { items: [{ ...valid.items[0], tier: "Z" }] }).error, /not an allowed value/);
  assert.match(validateCapabilityInput(capability, { items: [{ title: "Math" }] }).error, /destination is required/);
  assert.match(validateCapabilityInput(capability, { items: [valid.items[0], valid.items[0], valid.items[0]] }).error, /too many items/);
});

test("integer schemas enforce bounds for bounded planning horizons", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "plan_schedule", description: "Plan schedule",
    parameters: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 14 } } },
  }]);
  assert.deepEqual(validateCapabilityInput(capability, { days: 14 }), { valid: true });
  assert.match(validateCapabilityInput(capability, { days: 1.5 }).error, /integer/);
  assert.match(validateCapabilityInput(capability, { days: 15 }).error, /exceeds its maximum/);
});

test("bulk-move capability requires explicit exclusions and bounded scope", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "preview_bulk_move", description: "Preview a bounded batch move",
    parameters: { type: "object", required: ["excludeTitleTerms", "excludeDueToday"], properties: {
      excludeTitleTerms: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1, maxLength: 80 } },
      excludeDueToday: { type: "boolean" },
    } },
  }]);
  assert.equal(capability.id, "tasks.bulk_move.preview");
  assert.equal(capability.policy, "approval");
  assert.equal(capability.reversible, true);
  assert.deepEqual(validateCapabilityInput(capability, { excludeTitleTerms: ["DBMS"], excludeDueToday: true }), { valid: true });
  assert.match(validateCapabilityInput(capability, { excludeTitleTerms: [], excludeDueToday: true }).error, /at least 1 item/);
  assert.match(validateCapabilityInput(capability, { excludeTitleTerms: ["DBMS"], excludeDueToday: "yes" }).error, /must be a boolean/);
  assert.match(validateCapabilityInput(capability, { excludeTitleTerms: ["DBMS"], excludeDueToday: true, taskIds: ["other-user-task"] }).error, /not allowed/);
});

test("Fam goal contributions require positive bounded amounts and remain explicit previews", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_goal_contribution", description: "Preview a goal contribution",
    parameters: { type: "object", required: ["goalId", "amount"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 }, amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  }]);
  assert.equal(capability.id, "fam.goals.contribute.propose");
  assert.equal(capability.policy, "preview");
  assert.equal(capability.risk, "significant");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { goalId: "goal-1", amount: 3 }), { valid: true });
  assert.match(validateCapabilityInput(capability, { goalId: "goal-1", amount: 0 }).error, /below its minimum/);
  assert.match(validateCapabilityInput(capability, { goalId: "goal-1", amount: 1.5 }).error, /integer/);
  assert.match(validateCapabilityInput(capability, { goalId: "goal-1", amount: 1000000001 }).error, /exceeds its maximum/);
  assert.match(validateCapabilityInput(capability, { goalId: "goal-1", amount: 3, famId: "injected" }).error, /not allowed/);
});

test("Fam challenge contributions require positive bounded amounts and an exact challenge ID", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_challenge_contribution", description: "Preview a challenge contribution",
    parameters: { type: "object", required: ["challengeId", "amount"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 }, amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  }]);
  assert.equal(capability.id, "fam.challenges.contribute.propose");
  assert.equal(capability.policy, "preview");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { challengeId: "challenge-1", amount: 2 }), { valid: true });
  assert.match(validateCapabilityInput(capability, { challengeId: "challenge-1", amount: 0 }).error, /below its minimum/);
  assert.match(validateCapabilityInput(capability, { challengeId: "challenge-1", amount: 2.5 }).error, /integer/);
});

test("Fam invitation tool is Fam-scoped and validates its exact recipient before confirmation", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_invite", description: "Prepare an invite preview",
    parameters: { type: "object", required: ["famId", "username"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      username: { type: "string", minLength: 3, maxLength: 20, pattern: "^[A-Za-z][A-Za-z0-9_]{2,19}$" },
    } },
  }]);
  assert.equal(capability.id, "fam.invites.propose");
  assert.equal(capability.policy, "preview");
  assert.equal(capability.risk, "significant");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { famId: "fam-123", username: "friend_1" }), { valid: true });
  assert.match(validateCapabilityInput(capability, { famId: "fam-123", username: "not a username" }).error, /invalid format/);
  assert.match(validateCapabilityInput(capability, { famId: "", username: "friend_1" }).error, /at least 1/);
});

test("Fam goal proposal is bounded, Fam-scoped and requires a separate confirmation", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_goal", description: "Prepare a goal proposal",
    parameters: { type: "object", required: ["famId", "description", "targetValue"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      description: { type: "string", minLength: 1, maxLength: 160 },
      targetValue: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  }]);
  assert.equal(capability.id, "fam.goals.propose");
  assert.equal(capability.policy, "preview");
  assert.equal(capability.risk, "significant");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { famId: "fam-1", description: "Read 10 books", targetValue: 10 }), { valid: true });
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", description: "", targetValue: 10 }).error, /at least 1/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", description: "A".repeat(161), targetValue: 10 }).error, /too long/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", description: "Read", targetValue: 0 }).error, /below its minimum/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", description: "Read", targetValue: 1.5 }).error, /integer/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", description: "Read", targetValue: 1000000001 }).error, /exceeds its maximum/);
});

test("Fam vote proposal requires an exact open-goal ID and explicit boolean choice", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_goal_vote", description: "Prepare a goal vote",
    parameters: { type: "object", required: ["goalId", "approve"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 }, approve: { type: "boolean" },
    } },
  }]);
  assert.equal(capability.id, "fam.goals.vote.propose");
  assert.equal(capability.policy, "preview");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { goalId: "goal-123", approve: false }), { valid: true });
  assert.match(validateCapabilityInput(capability, { goalId: "", approve: true }).error, /at least 1/);
  assert.match(validateCapabilityInput(capability, { goalId: "goal-123", approve: "yes" }).error, /must be a boolean/);
  assert.match(validateCapabilityInput(capability, { goalId: "goal-123", approve: true, description: "injected" }).error, /not allowed/);
});

test("Fam challenge proposal requires a specific other member, bounded metric, and positive whole-number target", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_challenge", description: "Prepare a Fam challenge",
    parameters: { type: "object", required: ["famId", "opponentId", "metric", "target"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 }, opponentId: { type: "string", minLength: 1, maxLength: 100 },
      metric: { type: "string", minLength: 1, maxLength: 60 }, target: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  }]);
  assert.equal(capability.id, "fam.challenges.propose");
  assert.equal(capability.policy, "preview");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { famId: "fam-1", opponentId: "user-2", metric: "XP this week", target: 100 }), { valid: true });
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", opponentId: "user-2", metric: "", target: 100 }).error, /at least 1/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", opponentId: "user-2", metric: "x".repeat(61), target: 100 }).error, /too long/);
  assert.match(validateCapabilityInput(capability, { famId: "fam-1", opponentId: "user-2", metric: "XP", target: 2.5 }).error, /integer/);
});

test("Fam challenge response is limited to an exact pending challenge and explicit choice", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "propose_fam_challenge_response", description: "Prepare a challenge response",
    parameters: { type: "object", required: ["challengeId", "action"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 },
      action: { type: "string", enum: ["accept", "decline"] },
    } },
  }]);
  assert.equal(capability.id, "fam.challenges.respond.propose");
  assert.equal(capability.policy, "preview");
  assert.deepEqual(capability.contextDomains, ["fam"]);
  assert.deepEqual(validateCapabilityInput(capability, { challengeId: "challenge-1", action: "accept" }), { valid: true });
  assert.match(validateCapabilityInput(capability, { challengeId: "challenge-1", action: "maybe" }).error, /allowed value/);
  assert.match(validateCapabilityInput(capability, { challengeId: "", action: "decline" }).error, /at least 1/);
});

test("Fam invitation capability appears only when Fam context is selected", () => {
  const capabilities = registerAssistantCapabilities([
    { name: "get_fam_info", description: "Fam", parameters: { type: "object", properties: {} } },
    { name: "propose_fam_invite", description: "Prepare invite", parameters: { type: "object", required: ["famId", "username"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      username: { type: "string", minLength: 3, maxLength: 20, pattern: "^[A-Za-z][A-Za-z0-9_]{2,19}$" },
    } } },
    { name: "propose_fam_goal", description: "Prepare goal", parameters: { type: "object", required: ["famId", "description", "targetValue"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 }, description: { type: "string", minLength: 1, maxLength: 160 },
      targetValue: { type: "integer", minimum: 1, maximum: 1000000000 },
    } } },
    { name: "propose_fam_goal_vote", description: "Prepare goal vote", parameters: { type: "object", required: ["goalId", "approve"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 }, approve: { type: "boolean" },
    } } },
    { name: "propose_fam_goal_contribution", description: "Prepare a goal contribution", parameters: { type: "object", required: ["goalId", "amount"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 }, amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } } },
    { name: "propose_fam_challenge", description: "Prepare challenge", parameters: { type: "object", required: ["famId", "opponentId", "metric", "target"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 }, opponentId: { type: "string", minLength: 1, maxLength: 100 },
      metric: { type: "string", minLength: 1, maxLength: 60 }, target: { type: "integer", minimum: 1, maximum: 1000000000 },
    } } },
    { name: "propose_fam_challenge_response", description: "Respond to an incoming challenge", parameters: { type: "object", required: ["challengeId", "action"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 }, action: { type: "string", enum: ["accept", "decline"] },
    } } },
    { name: "propose_fam_challenge_contribution", description: "Prepare a challenge contribution", parameters: { type: "object", required: ["challengeId", "amount"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 }, amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } } },
  ]);
  assert.deepEqual(toolsForContext(capabilities, []).map(tool => tool.name), []);
  assert.deepEqual(toolsForContext(capabilities, ["fam"]).map(tool => tool.name), ["get_fam_info", "propose_fam_invite", "propose_fam_goal", "propose_fam_goal_vote", "propose_fam_goal_contribution", "propose_fam_challenge", "propose_fam_challenge_response", "propose_fam_challenge_contribution"]);
});

test("task schedule validation permits clearing optional fields and requires valid paired time bounds", () => {
  const [capability] = registerAssistantCapabilities([{
    name: "update_task", description: "Update task",
    parameters: { type: "object", required: ["taskId"], properties: {
      taskId: { type: "string", minLength: 1 },
      venue: { type: "string", minLength: 0 },
      plannedStartTime: { type: "string", minLength: 0 },
      plannedEndTime: { type: "string", minLength: 0 },
      repeatDays: { type: "string", minLength: 0 },
      deadline: { type: "string", minLength: 0 },
    } },
  }]);

  assert.deepEqual(validateCapabilityInput(capability, { taskId: "task-1", venue: "", plannedStartTime: "", plannedEndTime: "", repeatDays: "", deadline: "" }), { valid: true });
  assert.equal(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "", plannedEndTime: "" }), null);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "" }), /supplied or cleared together/);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "", plannedEndTime: "2026-12-07T10:00:00+05:30" }), /both be set or both cleared/);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "2026-12-07T09:00:00+05:30" }), /supplied or cleared together/);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "tomorrow", plannedEndTime: "2026-12-07T10:00:00+05:30" }), /valid date or time/);
  assert.match(validateTaskScheduleArguments("create_task", { plannedStartTime: "2026-12-07T09:00:00", plannedEndTime: "2026-12-07T10:00:00" }), /explicit timezone offset/);
  assert.equal(validateTaskScheduleArguments("create_task", { plannedStartTime: "2026-12-07T09:00:00+05:30", plannedEndTime: "2026-12-07T10:00:00+05:30" }), null);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "2026-12-07T10:00:00+05:30", plannedEndTime: "2026-12-07T09:00:00+05:30" }), /must be later/);
  assert.match(validateTaskScheduleArguments("update_task", { taskId: "task-1", repeatDays: "1,1" }), /unique weekday/);
  assert.equal(validateTaskScheduleArguments("update_task", { taskId: "task-1", plannedStartTime: "2026-12-07T09:00:00+05:30", plannedEndTime: "2026-12-07T10:00:00+05:30", repeatDays: "1,3,5" }), null);
});

test("machine-readable inventory stays in sync with registry IDs and policies", async () => {
  const inventory = JSON.parse(await readFile(new URL("../docs/skar/capability-inventory.json", import.meta.url), "utf8"));
  const registered = Object.entries(ASSISTANT_CAPABILITY_METADATA).map(([tool, policy]) => ({ tool, id: policy.id, risk: policy.risk, policy: policy.policy,
    requiredContextDomains: policy.contextDomains }))
    .sort((a, b) => a.tool.localeCompare(b.tool));
  for (const capability of inventory.capabilities) {
    assert.ok(["implemented", "partial"].includes(capability.status), `${capability.id} needs a coverage status`);
  }
  const documented = inventory.capabilities.filter(capability => Object.hasOwn(ASSISTANT_CAPABILITY_METADATA, capability.tool))
    .map(({ tool, id, risk, policy, requiredContextDomains }) => ({ tool, id, risk, policy, requiredContextDomains }))
    .sort((a, b) => a.tool.localeCompare(b.tool));
  assert.deepEqual(documented, registered);
  assert.ok(inventory.capabilities.filter(capability => !Object.hasOwn(ASSISTANT_CAPABILITY_METADATA, capability.tool))
    .every(capability => capability.target === "device" || capability.id === "tasks.priority.resolve"),
  "additional inventory entries are registered workflow-device or priority-resolution capabilities");
  assert.equal(inventory.status, "partial-inventory");
  assert.ok(inventory.knownUncoveredDomains.length > 0);
  assert.equal(inventory.proactiveRuleRuntime.status, "partial");
  assert.ok(inventory.proactiveRuleRuntime.implemented.includes("focus-start and focus-end events"));
  assert.ok(inventory.proactiveRuleRuntime.notImplemented.some(value => value.includes("class-ending")));
  const sensitiveActions = inventory.localCapabilities.find(capability => capability.id === "assistant.sensitive-actions.refuse");
  assert.equal(sensitiveActions.policy, "deny-before-provider");
  assert.equal(sensitiveActions.status, "partial");
  const documentImport = inventory.localCapabilities.find(capability => capability.id === "schedule.timetable.document.extract");
  assert.equal(documentImport.status, "implemented");
  assert.deepEqual(documentImport.modalities, ["JPEG", "PNG", "WebP", "PDF"]);
  assert.deepEqual(documentImport.limits, { fileBytes: 15 * 1024 * 1024, pdfPages: 8, extractedCharacters: 40_000 });
  assert.match(documentImport.privacy, /Raw document bytes remain on-device/);
  const focusEndCue = inventory.localCapabilities.find(capability => capability.id === "assistant.focus.endCue");
  assert.equal(focusEndCue.status, "partial");
  assert.equal(focusEndCue.policy, "explicit-opt-in");
  assert.ok(focusEndCue.limitations.some(value => value.includes("general event rules")));
  const habitRepeatDays = inventory.localCapabilities.find(capability => capability.id === "habits.repeat-days.update.offline");
  assert.equal(habitRepeatDays.status, "implemented");
  assert.ok(!habitRepeatDays.limitations.some(value => value.includes("does not skip one occurrence")));
  const habitOccurrence = inventory.localCapabilities.find(capability => capability.id === "habits.occurrence.skip.restore.offline");
  assert.equal(habitOccurrence.status, "implemented");
});

test("application coverage inventory enumerates every API route method and page route", async () => {
  const inventory = JSON.parse(await readFile(new URL("../docs/skar/capability-inventory.json", import.meta.url), "utf8"));
  const collect = async directory => {
    const entries = await readdir(directory, { withFileTypes: true });
    const nested = await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry => collect(`${directory}/${entry.name}`)));
    return [...entries.filter(entry => entry.isFile()).map(entry => `${directory}/${entry.name}`), ...nested.flat()];
  };
  const apiRoot = fileURLToPath(new URL("../src/app/api/", import.meta.url));
  const apiFiles = await collect(apiRoot);
  const actual = [];
  for (const file of apiFiles.filter(path => path.endsWith("/route.ts"))) {
    const source = await readFile(file, "utf8");
    const route = `/${file.slice(apiRoot.length).replace(/^\/+/, "").replace(/\/route\.ts$/, "")}`
      .replace(/\[([^\]]+)\]/g, "{$1}");
    for (const match of source.matchAll(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g)) {
      actual.push(`${match[1]} ${route}`);
    }
  }
  const documented = inventory.applicationAudit.apiOperations.map(operation => `${operation.method} ${operation.route}`);
  assert.deepEqual([...documented].sort(), [...actual].sort());
  assert.equal(new Set(documented).size, documented.length, "API method entries are unique.");
  assert.equal(inventory.applicationAudit.apiOperationCount, documented.length);
  assert.equal(inventory.applicationAudit.uiOperationCount, inventory.applicationAudit.uiOperations.length);
  const uiGroups = inventory.applicationAudit.uiOperations.map(operation => operation.assistantReconciliation.group);
  assert.equal(new Set(uiGroups).size, uiGroups.length, "Manual-operation groups are unique after reconciliation.");
  assert.equal(inventory.applicationAudit.prioritizedGaps.length, 8, "The selected gap list is bounded to eight items.");
  for (const operation of inventory.applicationAudit.apiOperations) {
    for (const field of ["domain", "assistantCapabilities", "status", "target", "offline", "authorization", "confirmation", "reversibility", "evidence"]) {
      assert.ok(Object.hasOwn(operation, field), `${operation.operation} is missing ${field}`);
    }
  }
  for (const operation of inventory.applicationAudit.uiOperations) {
    for (const field of ["domain", "uiEntryPoint", "assistantCoverage", "status", "target", "offlineSupport",
      "authorizationAndConfirmation", "reversibilityAndRecovery", "evidence", "assistantReconciliation"]) {
      assert.ok(Object.hasOwn(operation, field), `${operation.operation} is missing ${field}`);
    }
  }
  for (const operation of inventory.applicationAudit.uiOperations) {
    assert.ok(["implemented", "implemented-bounded", "partial", "missing", "intentionally-restricted"].includes(operation.status), `${operation.operation} needs an explicit coverage status`);
    assert.ok(typeof operation.assistantReconciliation.disposition === "string", `${operation.operation} needs a reconciliation disposition`);
    assert.ok(typeof operation.assistantReconciliation.remainingBoundary === "string", `${operation.operation} needs a remaining-boundary statement`);
  }
  const ambienceOperation = inventory.applicationAudit.uiOperations.find(operation => operation.operation === "Play ambience simultaneously with music");
  assert.ok(ambienceOperation?.assistantCoverage.some(entry => entry.startsWith("assistant.audio.control")),
    "Ambience coverage names the registered local assistant capability.");
  for (const page of inventory.applicationAudit.pageRoutes) {
    assert.ok((await readFile(new URL(`../${page.page}`, import.meta.url), "utf8")).length > 0, page.page);
  }
  for (const bridge of inventory.applicationAudit.nativeBridges) {
    assert.ok((await readFile(new URL(`../${bridge.source}`, import.meta.url), "utf8")).length > 0, bridge.source);
  }
  const componentRoots = [
    fileURLToPath(new URL("../src/app/", import.meta.url)),
    fileURLToPath(new URL("../mobile/", import.meta.url)),
  ];
  const componentFiles = (await Promise.all(componentRoots.map(collect))).flat().filter(file => file.endsWith(".tsx"));
  const interactive = [];
  for (const file of componentFiles) {
    const source = await readFile(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let interactiveElements = 0;
    const visit = node => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (node.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) &&
          /^on(?:Click|Change|Submit|KeyDown|Blur|Pointer|Drag|Drop)/.test(attribute.name.getText(ast)))) interactiveElements++;
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    if (interactiveElements) interactive.push({ source: path.relative(fileURLToPath(new URL("../", import.meta.url)), file), interactiveElements });
  }
  const expectedInteractive = inventory.applicationAudit.interactiveComponents;
  assert.deepEqual(interactive.sort((a, b) => a.source.localeCompare(b.source)),
    expectedInteractive.slice().sort((a, b) => a.source.localeCompare(b.source)), "Every event-bearing TSX component and handler count is inventoried.");
  assert.equal(inventory.applicationAudit.interactiveComponentCount, interactive.length);
  assert.equal(inventory.applicationAudit.interactiveElementCount, interactive.reduce((count, item) => count + item.interactiveElements, 0));
  const mappedComponents = new Set(inventory.applicationAudit.uiOperations.flatMap(operation => operation.uiEntryPoint).map(entry => path.basename(entry)));
  const sharedComponents = new Set(inventory.applicationAudit.sharedUiPrimitives.map(component => path.basename(component.source)));
  for (const item of interactive) {
    assert.ok(mappedComponents.has(path.basename(item.source)) || sharedComponents.has(path.basename(item.source)),
      `${item.source} needs a manual-operation mapping or shared-primitive classification`);
  }
});

test("task search is exposed only when the selected context includes task data", () => {
  const capabilities = registerAssistantCapabilities([
    { name: "get_scene", description: "Scene", parameters: { type: "object", properties: {} } },
    { name: "search_tasks", description: "Search", parameters: { type: "object", properties: {} } },
    { name: "get_fam_info", description: "Fam", parameters: { type: "object", properties: {} } },
    { name: "get_fam_analytics", description: "Fam analytics", parameters: { type: "object", properties: {
      famName: { type: "string", minLength: 1, maxLength: 80 },
    } } },
  ]);
  assert.deepEqual(toolsForContext(capabilities, []).map(tool => tool.name), []);
  assert.deepEqual(toolsForContext(capabilities, ["fam"]).map(tool => tool.name), ["get_scene", "get_fam_info", "get_fam_analytics"]);
  assert.deepEqual(toolsForContext(capabilities, ["tasks"]).map(tool => tool.name), ["get_scene", "search_tasks"]);
  assert.deepEqual(toolsForContext(capabilities, ["application"]).map(tool => tool.name), ["get_scene"]);
  const analytics = capabilities.find(capability => capability.tool.name === "get_fam_analytics");
  assert.equal(analytics.id, "fam.analytics.read");
  assert.equal(analytics.policy, "read");
  assert.deepEqual(validateCapabilityInput(analytics, { famName: "Study Crew" }), { valid: true });
  assert.equal(validateCapabilityInput(analytics, { famName: "" }).valid, false);
  assert.equal(capabilityAvailableInContext(analytics, ["tasks"]), false);
});

test("capability context requirements are enforced from registry metadata", () => {
  const capabilities = registerAssistantCapabilities([
    { name: "get_productivity", description: "Stats", parameters: { type: "object", properties: {} } },
    { name: "create_task", description: "Create", parameters: { type: "object", properties: {} } },
    { name: "get_fam_info", description: "Fam", parameters: { type: "object", properties: {} } },
    { name: "get_fam_analytics", description: "Fam analytics", parameters: { type: "object", properties: {} } },
    { name: "plan_schedule", description: "Schedule", parameters: { type: "object", properties: {} } },
  ]);
  const byName = new Map(capabilities.map(capability => [capability.tool.name, capability]));
  assert.equal(capabilityAvailableInContext(byName.get("get_productivity"), []), false);
  assert.equal(capabilityAvailableInContext(byName.get("get_productivity"), ["productivity"]), true);
  assert.equal(capabilityAvailableInContext(byName.get("create_task"), ["fam"]), false);
  assert.equal(capabilityAvailableInContext(byName.get("get_fam_info"), ["fam"]), true);
  assert.equal(capabilityAvailableInContext(byName.get("get_fam_analytics"), ["fam"]), true);
  assert.equal(capabilityAvailableInContext(byName.get("plan_schedule"), ["schedule", "tasks"]), true);
  assert.deepEqual(toolsForContext(capabilities, ["productivity"]).map(tool => tool.name), ["get_productivity"]);
});

test("routine preview tools are exposed only for routine-scoped requests", () => {
  const capabilities = registerAssistantCapabilities([
    { name: "preview_routine_run", description: "Preview routine", parameters: { type: "object", required: ["name"], properties: {
      name: { type: "string", minLength: 2, maxLength: 50 },
    } } },
    { name: "draft_routine", description: "Draft routine", parameters: { type: "object", properties: {} } },
  ]);
  assert.deepEqual(toolsForContext(capabilities, []).map(tool => tool.name), []);
  assert.deepEqual(toolsForContext(capabilities, ["routines"]).map(tool => tool.name), ["preview_routine_run", "draft_routine"]);
});

test("task result contracts allow typed dependencies without exposing arbitrary fields", async () => {
  const { validateWorkflowPlan } = await import("../src/lib/assistant/workflowPlan.ts");
  const capabilities = registerAssistantCapabilities([
    { name: "create_task", description: "create", parameters: { type: "object", required: ["title"], properties: { title: { type: "string" } } } },
    { name: "complete_task", description: "complete", parameters: { type: "object", required: ["taskId"], properties: { taskId: { type: "string" } } } },
    { name: "update_task", description: "update", parameters: { type: "object", required: ["taskId"], properties: { taskId: { type: "string" }, expectedVersion: { type: "integer" } } } },
  ]);
  const plan = { version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "create", capabilityId: "tasks.create", input: { title: "Study" }, dependsOn: [] },
    { id: "complete", capabilityId: "tasks.complete", input: { taskId: { $result: { stepId: "create", path: "id" } } }, dependsOn: ["create"] },
    { id: "update", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "complete", path: "task.id" } }, expectedVersion: { $result: { stepId: "complete", path: "task.version" } } }, dependsOn: ["complete"] },
  ] };
  assert.equal(validateWorkflowPlan(plan, capabilities).valid, true, JSON.stringify(validateWorkflowPlan(plan, capabilities)));
  const invalid = structuredClone(plan);
  invalid.steps[2].input.taskId.$result.path = "task.privateField";
  assert.equal(validateWorkflowPlan(invalid, capabilities).valid, false);
  const wrongType = structuredClone(plan);
  wrongType.steps[2].input.expectedVersion.$result.path = "task.title";
  assert.equal(validateWorkflowPlan(wrongType, capabilities).valid, false);
});
