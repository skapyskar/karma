import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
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

const { registerAssistantCapabilities, validateCapabilityInput } = await import("../src/lib/assistant/capabilityRegistry.ts");
const { draftAssistantRoutine, isRoutineCommandCollision, normalizeRoutineName, routineCapabilities, routinePreview, selectHighestPriorityTask, validateAssistantRoutine } =
  await import("../src/lib/assistant/routinePolicy.ts");
const { parseApprovalFollowUp, parseRoutineDraftFollowUp } = await import("../src/lib/assistant/contextPolicy.ts");
const { canResumeRoutineRun, canRetryRoutineStep, reconcileInterruptedRoutineStep, routineHasCommittedMutation, routineResumeBlocker } =
  await import("../src/lib/assistant/routineRecovery.ts");
const { parseRoutineDeviceAction, validRoutineDeviceReceipt, validRoutineDeviceReceiptForAction } = await import("../src/lib/assistant/routineDeviceAction.ts");
const { executeValidatedWorkflowPlan } = await import("../src/lib/assistant/workflowPlan.ts");

test("routine draft follow-ups resolve conversational save, cancel and run without consuming unrelated requests", () => {
  assert.equal(parseRoutineDraftFollowUp("Yes, save it", "Morning Focus"), "save");
  assert.equal(parseRoutineDraftFollowUp("keep that routine", "Morning Focus"), "save");
  assert.equal(parseRoutineDraftFollowUp("discard this draft", "Morning Focus"), "cancel");
  assert.equal(parseRoutineDraftFollowUp("run it", "Morning Focus"), "run");
  assert.equal(parseRoutineDraftFollowUp("start Morning Focus routine", "Morning Focus"), "run");
  assert.equal(parseRoutineDraftFollowUp("show my backlog", "Morning Focus"), null);
  assert.equal(parseRoutineDraftFollowUp("yes, what is in my backlog", "Morning Focus"), null);
  assert.equal(parseRoutineDraftFollowUp("save my tasks", "Morning Focus"), null);
});

test("approval follow-ups require one current approval and a standalone answer", () => {
  assert.equal(parseApprovalFollowUp("Yes, please.", true), "approve");
  assert.equal(parseApprovalFollowUp("cancel it", true), "cancel");
  assert.equal(parseApprovalFollowUp("yes, what did you change?", true), null);
  assert.equal(parseApprovalFollowUp("yes", false), null);
  assert.equal(parseApprovalFollowUp("go ahead", false), null);
});

test("routine draft provider schema matches the strict stored step contract", () => {
  const source = readFileSync(new URL("../src/lib/assistant/tools.ts", import.meta.url), "utf8");
  const start = source.indexOf('name: "draft_routine"');
  const end = source.indexOf('name: "', start + 6);
  const draftSchema = source.slice(start, end < 0 ? undefined : end);
  assert.match(draftSchema, /steps:\s*\{[^]*?items:\s*\{\s*type:\s*"object",\s*additionalProperties:\s*false,\s*required:\s*\["capabilityId",\s*"input"\]/);
  assert.doesNotMatch(draftSchema, /items:\s*\{[^]*?properties:\s*\{\s*id\s*:/);
  assert.equal(validateAssistantRoutine({ name: "Strict schema", steps: [
    { id: "provider-only-id", capabilityId: "tasks.create", input: { title: "Read" } },
  ] }, capabilities).valid, false);
});

test("device handoff rejects incomplete actions and malformed receipts", () => {
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority", taskId: "task-1", taskTitle: "Study" } };
  assert.ok(parseRoutineDeviceAction(action));
  assert.equal(parseRoutineDeviceAction({ ...action, input: { minutes: 25, taskSelection: "highest_priority" } }), null);
  assert.equal(parseRoutineDeviceAction({ ...action, capabilityId: "device.execute" }), null);
  assert.equal(validRoutineDeviceReceipt({ actionId: action.actionId, ordinal: 1, success: true, message: "Started." }), true);
  assert.equal(validRoutineDeviceReceipt({ actionId: action.actionId, ordinal: 1, success: true, message: "" }), false);
  assert.equal(validRoutineDeviceReceipt({ actionId: "-".repeat(36), ordinal: 1, success: true, message: "Started." }), false);
});

test("successful device receipts must match the requested Focus or audio state", () => {
  const focus = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority", taskId: "task-1", taskTitle: "Study" } };
  const focusReceipt = { actionId: focus.actionId, ordinal: 1, success: true, message: "Started.",
    state: { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: "task-1", taskTitle: "Study",
      sessionId: "1a6ec9ed-9d7b-4e14-ae8b-c38eb8966c57" } };
  assert.equal(validRoutineDeviceReceiptForAction(focus, focusReceipt), true);
  assert.equal(validRoutineDeviceReceiptForAction(focus, { ...focusReceipt, state: { ...focusReceipt.state, taskId: "other" } }), false);
  const pause = { ...focus, capabilityId: "audio.music.control", input: { channel: "music", action: "pause" } };
  assert.equal(validRoutineDeviceReceiptForAction(pause, { ...focusReceipt, state: { playing: false, asset: "song", volume: 65 } }), true);
  assert.equal(validRoutineDeviceReceiptForAction(pause, { ...focusReceipt, state: { playing: true, asset: "song", volume: 65 } }), false);
  assert.equal(validRoutineDeviceReceiptForAction(pause, { ...focusReceipt, state: undefined, success: false }), true,
    "A failed result can be recorded as uncertain, but cannot count as a confirmed effect.");
  const adjust = { ...focus, capabilityId: "audio.music.control", input: { channel: "focus", action: "adjust", seconds: 600 } };
  const adjusted = { actionId: adjust.actionId, ordinal: 1, success: true, message: "Extended Focus.", appliedSeconds: 600,
    previousDurationSeconds: 1500, state: { state: "running", remainingSeconds: 1800, durationSeconds: 2100, taskId: "task-1", taskTitle: "Study" } };
  assert.equal(validRoutineDeviceReceiptForAction(adjust, adjusted), true);
  assert.equal(validRoutineDeviceReceiptForAction(adjust, { ...adjusted, state: { ...adjusted.state, durationSeconds: 1500 } }), false);
  assert.equal(validRoutineDeviceReceiptForAction(adjust, { ...adjusted, appliedSeconds: -60 }), false);
  const ambience = { ...focus, capabilityId: "audio.music.control",
    input: { channel: "ambience", action: "volume", key: "rain", value: 37 } };
  const parsedAmbience = parseRoutineDeviceAction(ambience);
  assert.ok(parsedAmbience);
  assert.equal(parseRoutineDeviceAction({ ...ambience, input: { ...ambience.input, value: 101 } }), null);
  assert.equal(validRoutineDeviceReceiptForAction(parsedAmbience, { actionId: ambience.actionId, ordinal: 1, success: true,
    message: "Rain volume set.", state: { rain: true, fire: false, wind: false, ocean: false,
      ambientVolumes: { rain: 37, fire: 50, wind: 50, ocean: 50 }, masterVolume: 70 } }), true);
  assert.equal(validRoutineDeviceReceiptForAction(parsedAmbience, { actionId: ambience.actionId, ordinal: 1, success: true,
    message: "Rain volume set.", state: { rain: true, fire: false, wind: false, ocean: false,
      ambientVolumes: { rain: 36, fire: 50, wind: 50, ocean: 50 }, masterVolume: 70 } }), false);
});

test("shared music workflow validates playlist search and exact track selection receipts", () => {
  const base = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "audio.music.control" };
  const search = parseRoutineDeviceAction({ ...base, input: { channel: "music", action: "search", query: "beach" } });
  assert.ok(search);
  assert.equal(validRoutineDeviceReceiptForAction(search, { actionId: search.actionId, ordinal: 1, success: true,
    message: "Found matches", state: { query: "beach", matches: [{ index: 1, name: "Beach Waves", artist: "Artist" }] } }), true);
  const select = parseRoutineDeviceAction({ ...base, input: { channel: "music", action: "select", trackName: "Rain Background" } });
  assert.ok(select);
  assert.equal(parseRoutineDeviceAction({ ...base, input: { channel: "music", action: "select", trackName: "almost the blue" } }), null);
  assert.equal(validRoutineDeviceReceiptForAction(select, { actionId: select.actionId, ordinal: 1, success: true,
    message: "Playing", state: { playing: true, asset: "/audio/ambience/rain.mp3" } }), true);
  assert.equal(validRoutineDeviceReceiptForAction(select, { actionId: select.actionId, ordinal: 1, success: true,
    message: "Playing", state: { playing: true, asset: "/audio/ambience/ocean.mp3" } }), false);
});

test("typed workflow can resolve a searched canonical track before exact device selection", async () => {
  const audio = routineCapabilities(capabilities).find(capability => capability.id === "audio.music.control");
  const proposal = { version: 1, objective: "Find and play a matching song", constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "find", capabilityId: "audio.music.control", input: { channel: "music", action: "search", query: "beach" }, dependsOn: [] },
    { id: "play", capabilityId: "audio.music.control", input: { channel: "music", action: "select", trackName: { $result: { stepId: "find", path: "state.matches.0.name" } } }, dependsOn: ["find"] },
  ] };
  const { validateWorkflowPlan } = await import("../src/lib/assistant/workflowPlan.ts");
  const validated = validateWorkflowPlan(proposal, [audio]);
  assert.equal(validated.valid, true, validated.valid ? "" : validated.error);
  const calls = [];
  const result = await executeValidatedWorkflowPlan({ plan: validated.plan, execute: async (_step, args) => {
    calls.push(args);
    return calls.length === 1
      ? { ok: true, result: { accepted: true, state: { query: "beach", matches: [{ index: 1, name: "Beach Waves", artist: "Artist" }] } } }
      : { ok: true, result: { accepted: true, state: { playing: true, asset: "/audio/ambience/ocean.mp3" } } };
  } });
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(calls[1], { channel: "music", action: "select", trackName: "Beach Waves" });
  const bad = await executeValidatedWorkflowPlan({ plan: validated.plan, execute: async (_step, args) => {
    return args.action === "search"
      ? { ok: true, result: { accepted: true, state: { query: "beach", matches: [] } } }
      : { ok: true, result: { accepted: true } };
  } });
  assert.equal(bad.status, "FAILED", "an unavailable search result cannot proceed to a device mutation");
});

test("device capability contract accepts shared Focus and audio operations and rejects cross-channel arguments", () => {
  const focusStatus = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "audio.music.control", input: { channel: "focus", action: "status" } };
  const musicNext = { ...focusStatus, input: { channel: "music", action: "next" } };
  const musicSeek = { ...focusStatus, input: { channel: "music", action: "seek", value: 180 } };
  const musicShuffle = { ...focusStatus, input: { channel: "music", action: "shuffle", enabled: true } };
  const musicRepeat = { ...focusStatus, input: { channel: "music", action: "repeat", mode: "one" } };
  const ambienceOn = { ...focusStatus, input: { channel: "ambience", action: "ambience_on", key: "rain" } };
  assert.ok(parseRoutineDeviceAction(focusStatus));
  assert.ok(parseRoutineDeviceAction(musicNext));
  assert.ok(parseRoutineDeviceAction(musicSeek));
  assert.ok(parseRoutineDeviceAction(musicShuffle));
  assert.ok(parseRoutineDeviceAction(musicRepeat));
  assert.ok(parseRoutineDeviceAction(ambienceOn));
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "volume", value: 120 } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "ambience", action: "ambience_off" } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "focus", action: "adjust", seconds: 0 } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "pause", seconds: 60 } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "seek", value: -1 } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "shuffle", enabled: "yes" } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "repeat", mode: "forever" } }), null);
  assert.equal(parseRoutineDeviceAction({ ...focusStatus, input: { channel: "music", action: "pause", enabled: true } }), null);
});

test("positive music device receipts prove seek, shuffle and repeat state", () => {
  const base = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "routine_abcdefghi_1", ordinal: 1,
    capabilityId: "audio.music.control", input: { channel: "music", action: "seek", value: 180 } };
  const receipt = state => ({ actionId: base.actionId, ordinal: 1, success: true, message: "Updated player.", state });
  assert.equal(validRoutineDeviceReceiptForAction(base, receipt({ playing: true, currentTime: 180 })), true);
  assert.equal(validRoutineDeviceReceiptForAction(base, receipt({ playing: true, currentTime: 170 })), false);
  const shuffle = { ...base, input: { channel: "music", action: "shuffle", enabled: true } };
  assert.equal(validRoutineDeviceReceiptForAction(shuffle, receipt({ playing: false, shuffle: true })), true);
  assert.equal(validRoutineDeviceReceiptForAction(shuffle, receipt({ playing: false, shuffle: false })), false);
  const repeat = { ...base, input: { channel: "music", action: "repeat", mode: "one" } };
  assert.equal(validRoutineDeviceReceiptForAction(repeat, receipt({ playing: false, repeatMode: "one" })), true);
  assert.equal(validRoutineDeviceReceiptForAction(repeat, receipt({ playing: false, repeatMode: "all" })), false);
});

test("saved routines validate bounded music seek, shuffle and repeat controls", () => {
  const audioCapability = routineCapabilities(capabilities).find(capability => capability.id === "audio.music.control");
  assert.equal(validateCapabilityInput(audioCapability, { channel: "music", action: "volume", value: 86400 }).valid, false,
    "the shared workflow validator rejects a schema-valid but semantically invalid volume before execution");
  for (const input of [
    { channel: "music", action: "seek", value: 90 },
    { channel: "music", action: "shuffle", enabled: false },
    { channel: "music", action: "repeat", mode: "all" },
  ]) {
    assert.equal(validateAssistantRoutine({ name: "Audio setting", steps: [
      { capabilityId: "audio.music.control", input },
    ] }, capabilities).valid, true);
  }
  assert.equal(validateAssistantRoutine({ name: "Bad seek", steps: [
    { capabilityId: "audio.music.control", input: { channel: "music", action: "seek", value: 86401 } },
  ] }, capabilities).valid, false);
});

test("routine Focus durations use the timer's shared 1 to 180 minute range", () => {
  assert.equal(validateAssistantRoutine({ name: "Long session", steps: [
    { capabilityId: "focus.start", input: { minutes: 120, taskSelection: "none" } },
  ] }, capabilities).valid, true);
  assert.equal(validateAssistantRoutine({ name: "Too long session", steps: [
    { capabilityId: "focus.start", input: { minutes: 181, taskSelection: "none" } },
  ] }, capabilities).valid, false);
});

const capabilities = routineCapabilities(registerAssistantCapabilities([
  { name: "create_task", description: "Create a task", parameters: { type: "object", required: ["title"], properties: {
    title: { type: "string", maxLength: 120 }, type: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
    repeatDays: { type: "string", maxLength: 13 }, allocatedDuration: { type: "integer", minimum: 1, maximum: 1440 },
    tier: { type: "string", enum: ["S", "A", "B", "C"] },
  } } },
  { name: "delete_task", description: "Delete a task", parameters: { type: "object", required: ["taskId"], properties: { taskId: { type: "string" } } } },
]));

test("routine names normalize whitespace and reject built-in command collisions", () => {
  assert.equal(normalizeRoutineName("  Study   Mode "), "study mode");
  assert.equal(normalizeRoutineName(""), null);
  assert.equal(normalizeRoutineName("x"), null);
  assert.equal(normalizeRoutineName("a\nb"), null);
  assert.equal(isRoutineCommandCollision("Today"), true);
  assert.equal(isRoutineCommandCollision("Study Mode"), false);
});

test("routine drafts can propose the focus-end reminder supported by the runtime", () => {
  const draft = draftAssistantRoutine({ name: "Study session", steps: [
    { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } },
    { capabilityId: "focus.break-reminder", input: {} },
  ] }, capabilities);
  assert.equal(draft.valid, true);
  const toolSource = readFileSync(new URL("../src/lib/assistant/tools.ts", import.meta.url), "utf8");
  assert.match(toolSource, /capabilityId:\s*\{ type: "string", enum: \[[^\]]*"focus\.break-reminder"/);
});

test("routine draft normalizes model weekday names before validation and persistence", () => {
  const draft = draftAssistantRoutine({ name: "Weekday reading", steps: [
    { capabilityId: "tasks.create", input: { title: "Read", type: "WEEKLY", repeatDays: "Mon,Tue,Wed,Thu,Fri", allocatedDuration: 20 } },
  ] }, capabilities);
  assert.equal(draft.valid, true);
  assert.equal(draft.draft.steps[0].input.repeatDays, "1,2,3,4,5");
});

test("routine validation only accepts registered, allowlisted, schema-valid typed steps", () => {
  const valid = validateAssistantRoutine({ name: "Study Mode", steps: [
    { capabilityId: "tasks.create", input: { title: "Review notes", type: "DAILY", tier: "A" } },
  ] }, capabilities);
  assert.equal(valid.valid, true);
  assert.equal(valid.definition.steps[0].capabilityId, "tasks.create");
  assert.deepEqual(routinePreview(valid.definition.steps, capabilities).map(step => [step.order, step.policy, step.risk]), [[1, "direct", "low"]]);

  assert.match(validateAssistantRoutine({ name: "Delete work", steps: [
    { capabilityId: "tasks.delete", input: { taskId: "task-1" } },
  ] }, capabilities).error, /cannot run/);
  assert.match(validateAssistantRoutine({ name: "Study Mode", steps: [
    { capabilityId: "tasks.create", input: { title: "Read", extra: true } },
  ] }, capabilities).error, /not allowed/);
  assert.match(validateAssistantRoutine({ name: "Study Mode", steps: [
    { capabilityId: "unknown.action", input: {} },
  ] }, capabilities).error, /cannot run/);
});

test("routine shape and execution budgets are bounded", () => {
  assert.match(validateAssistantRoutine({ name: "Study", steps: [] }, capabilities).error, /1–8/);
  assert.match(validateAssistantRoutine({ name: "Study", steps: Array.from({ length: 9 }, () => ({
    capabilityId: "tasks.create", input: { title: "Read" },
  })) }, capabilities).error, /1–8/);
  assert.match(validateAssistantRoutine({ name: "Study", steps: [{ capabilityId: "tasks.create", input: { title: "x".repeat(5000) } }] }, capabilities).error,
    /too long|too large/);
  assert.match(validateAssistantRoutine({ name: "Study", steps: [{ capabilityId: "tasks.create", input: {} , arbitraryCode: "alert(1)" }] }, capabilities).error,
    /invalid shape/);
});

test("routine capability catalog excludes destructive operations and includes confirmed native break cues", () => {
  assert.deepEqual(routineCapabilities(capabilities).map(capability => capability.id), ["tasks.create", "tasks.priority.resolve", "focus.start", "audio.music.control", "focus.break-reminder"]);
});

test("device routine actions are typed, bounded, and Focus can only bind a prior resolved task", () => {
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } },
    { capabilityId: "audio.music.control", input: { action: "play" } },
  ] }, capabilities).valid, true);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority" } },
  ] }, capabilities).valid, false);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "tasks.priority.resolve", input: {} },
    { capabilityId: "focus.start", input: { minutes: 30, taskSelection: "highest_priority" } },
  ] }, capabilities).valid, true);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "audio.music.control", input: { action: "next" } },
  ] }, capabilities).valid, true);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "focus.break-reminder", input: {} },
  ] }, capabilities).valid, false);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } },
    { capabilityId: "focus.break-reminder", input: {} },
  ] }, capabilities).valid, true);
  assert.equal(validateAssistantRoutine({ name: "Study mode", steps: [
    { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } },
    { capabilityId: "focus.break-reminder", input: { time: "later" } },
  ] }, capabilities).valid, false);
});

test("runtime priority resolver chooses the highest tier, then earliest due work, and ignores finished occurrences", () => {
  const selected = selectHighestPriorityTask([
    { id: "finished", title: "Done", tier: "S", isCompleted: true },
    { id: "partial", title: "Partial repetition", tier: "S", frequency: 3, completedFrequency: 3 },
    { id: "a-late", title: "Important later", tier: "A", deadline: "2026-12-07T12:00:00Z" },
    { id: "s-late", title: "Critical later", tier: "S", deadline: "2026-12-08T12:00:00Z" },
    { id: "s-early", title: "Critical soon", tier: "S", deadline: "2026-12-07T12:00:00Z" },
  ]);
  assert.equal(selected?.id, "s-early");
  assert.equal(selectHighestPriorityTask([]), null);
});

test("routine preview includes a typed run-time priority resolver without exposing arbitrary inputs", () => {
  const definition = { name: "Study Mode", steps: [{ capabilityId: "tasks.priority.resolve", input: {} }] };
  const validated = validateAssistantRoutine(definition, capabilities);
  assert.equal(validated.valid, true);
  assert.equal(routinePreview(validated.definition.steps, capabilities)[0].description.includes("run time"), true);
  assert.match(validateAssistantRoutine({ ...definition, steps: [{ capabilityId: "tasks.priority.resolve", input: { userId: "other" } }] }, capabilities).error, /not allowed/);
});

test("conversational routine drafts are validated previews and reject collisions or unsafe actions", () => {
  const draft = draftAssistantRoutine({ name: "Morning reset", steps: [
    { capabilityId: "tasks.create", input: { title: "Plan the day", type: "DAILY", tier: "B" } },
  ] }, capabilities);
  assert.equal(draft.valid, true);
  assert.equal(draft.draft.name, "Morning reset");
  assert.match(draft.draft.preview[0].description, /Create a task/);
  assert.equal(draft.draft.preview[0].policy, "direct");
  assert.equal(draftAssistantRoutine({ name: "Today", steps: draft.draft.steps }, capabilities).valid, false);
  assert.match(draftAssistantRoutine({ name: "Morning reset", steps: [
    { capabilityId: "tasks.delete", input: { taskId: "task-1" } },
  ] }, capabilities).error, /cannot run/);
});

test("routine recovery resumes the same safe version and blocks uncertain or still-unapproved work", () => {
  assert.equal(canResumeRoutineRun("FAILED", 2, 2), true);
  assert.equal(canResumeRoutineRun("PARTIALLY_COMMITTED", 2, 2), true);
  assert.equal(canResumeRoutineRun("AWAITING_APPROVAL", 2, 2), true);
  assert.equal(canResumeRoutineRun("RUNNING", 2, 2), false);
  assert.equal(canResumeRoutineRun("FAILED", 1, 2), false);
  assert.equal(canRetryRoutineStep("FAILED", false), true);
  assert.equal(canRetryRoutineStep("FAILED", true), false);
  assert.equal(canRetryRoutineStep("COMPLETED", false), false);
  assert.equal(reconcileInterruptedRoutineStep(true), "COMPLETED");
  assert.equal(reconcileInterruptedRoutineStep(false), "FAILED");
  assert.equal(routineResumeBlocker([{ state: "COMPLETED", hasReceipt: true }, { state: "FAILED", hasReceipt: false }]), null);
  assert.match(routineResumeBlocker([{ state: "OUTCOME_UNKNOWN", hasReceipt: false }]) ?? "", /unknown outcome/);
  assert.match(routineResumeBlocker([{ state: "WAITING_APPROVAL", hasReceipt: true }]) ?? "", /Approve or reject/);
  assert.match(routineResumeBlocker([{ state: "FAILED", hasReceipt: true }]) ?? "", /saved action receipt/);
});

test("read-only routine receipts do not count as committed user-data mutations", () => {
  assert.equal(routineHasCommittedMutation(["routine_resolve_priority_task"]), false);
  assert.equal(routineHasCommittedMutation(["routine_device_focus.start"]), true);
  assert.equal(routineHasCommittedMutation(["routine_resolve_priority_task", "create_task"]), true);
  assert.equal(routineHasCommittedMutation([]), false);
});
