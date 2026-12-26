import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { copyTaskText, prepareTaskPaste, pasteScheduleConflict } = await jiti.import("../src/lib/taskClipboard.ts");
const { readCompletion, readGeminiCompletion } = await jiti.import("../src/lib/assistant/providerReply.ts");

const monday = {
  id: "existing", userId: "private", title: "Software Engineering", venue: "SJT423",
  description: "Bring the lab book", type: "WEEKLY", repeatDays: "1", category: "ACADEMICS",
  tier: "S", frequency: 2, completedFrequency: 2, isCompleted: true, allocatedDuration: 50,
  plannedStartTime: new Date(2026, 11, 7, 15), plannedEndTime: new Date(2026, 11, 7, 15, 50),
  deadlineTime: new Date(2026, 11, 7, 18),
};
const saturday = new Date(2026, 11, 12, 10);

test("a Monday habit pasted into Saturday quests keeps its details and wall time and drops recurrence and progress", () => {
  const clipboard = copyTaskText(monday);
  const task = prepareTaskPaste(clipboard, { type: "DAILY" }, saturday);
  assert.equal(task.type, "DAILY");
  assert.equal(task.repeatDays, null);
  assert.equal(task.venue, monday.venue);
  assert.equal(task.description, monday.description);
  assert.equal(task.frequency, monday.frequency);
  assert.equal(task.allocatedDuration, monday.allocatedDuration);
  assert.equal(task.tier, monday.tier);
  assert.equal(new Date(task.scheduledDate).getDay(), 6);
  assert.equal(new Date(task.plannedStartTime).getHours(), 15);
  assert.equal(new Date(task.plannedEndTime).getMinutes(), 50);
  assert.equal(new Date(task.deadlineTime).getHours(), 18);
  assert.ok(!clipboard.includes("private") && !clipboard.includes("completedFrequency"));
});

test("dated and recurring collisions block paste, while adjacent sessions and unscheduled backlog do not", () => {
  const task = prepareTaskPaste(copyTaskText(monday), { type: "DAILY" }, saturday);
  assert.equal(pasteScheduleConflict(task, [monday]), null);
  assert.match(pasteScheduleConflict(task, [{ ...monday, repeatDays: "6" }]), /15:00–15:50/);
  assert.match(pasteScheduleConflict(task, [{ ...task, title: "Other quest" }]), /Other quest/);
  assert.equal(pasteScheduleConflict(task, [{ ...task, type: "BACKLOG" }]), null);
  const adjacent = { ...task, plannedStartTime: task.plannedEndTime, plannedEndTime: new Date(2026, 11, 12, 16).toISOString() };
  assert.equal(pasteScheduleConflict(task, [adjacent]), null);
  const habit = prepareTaskPaste(copyTaskText(monday), { type: "WEEKLY", weekday: 6 }, saturday);
  assert.equal(habit.repeatDays, "6");
  assert.match(pasteScheduleConflict(habit, [task]), /Time clash/);
  assert.throws(() => prepareTaskPaste("ordinary clipboard text", { type: "DAILY" }), /valid task/);
});

test("provider parser recognizes modern tool calls, legacy calls, structured text and errors inside success bodies", () => {
  assert.equal(readCompletion({ choices: [{ message: { content: [{ type: "text", text: " Ready " }] } }] }).content, "Ready");
  assert.equal(readCompletion({ error: { code: 429 } }).errorCode, 429);
  const complete = readCompletion({ choices: [{ message: { tool_calls: [
    { id: "call_1", function: { name: "get_scene", arguments: {} } },
  ] } }] });
  assert.deepEqual(complete.calls, [{ id: "call_1", name: "get_scene", args: {} }]);
  const legacy = readCompletion({ choices: [{ message: { function_call: { name: "get_productivity", arguments: '{"days":7}' } } }] });
  assert.equal(legacy.calls[0].args.days, 7);
  const malformed = readCompletion({ choices: [{ message: { tool_calls: [
    { id: "call_1", function: { name: "delete_task", arguments: "[]" } },
  ] } }] });
  assert.equal(malformed.malformed, true);
  assert.deepEqual(malformed.calls, []);
});

test("OpenAI-compatible parser rejects a malformed sibling tool type before any call can execute", () => {
  const response = readCompletion({ choices: [{ message: { tool_calls: [
    { id: "call-valid", type: "function", function: { name: "create_task", arguments: '{"title":"Read"}' } },
    { id: "call-invalid", type: "computer", function: { name: "delete_task", arguments: '{"taskId":"task-1"}' } },
  ] } }] });
  assert.equal(response.malformed, true);
  assert.deepEqual(response.calls, []);
});

test("OpenAI-compatible parser rejects malformed tool-call envelopes even when text is present", () => {
  const malformed = readCompletion({ choices: [{ message: { content: "I completed it.", tool_calls: { name: "complete_task" } } }] });
  assert.equal(malformed.malformed, true);
  assert.deepEqual(malformed.calls, []);
  const ambiguous = readCompletion({ choices: [{ message: {
    tool_calls: [{ id: "modern", type: "function", function: { name: "get_scene", arguments: "{}" } }],
    function_call: { name: "delete_task", arguments: '{"taskId":"task-1"}' },
  } }] });
  assert.equal(ambiguous.malformed, true);
  assert.deepEqual(ambiguous.calls, []);
});

test("provider parsers reject null arguments, empty explicit IDs, and unsafe nested keys as a whole batch", () => {
  const valid = { id: "call-valid", type: "function", function: { name: "get_scene", arguments: "{}" } };
  for (const bad of [
    { ...valid, id: "", function: { ...valid.function, arguments: null } },
    { ...valid, id: "call-invalid", function: { ...valid.function, arguments: "null" } },
    { ...valid, id: "call-invalid", function: { ...valid.function, arguments: '{"nested":{"__proto__":{"polluted":true}}}' } },
  ]) {
    const result = readCompletion({ choices: [{ message: { tool_calls: [valid, bad] } }] });
    assert.equal(result.malformed, true);
    assert.deepEqual(result.calls, []);
  }
});

test("Gemini parser rejects an entire candidate when any sibling part is malformed", () => {
  const response = readGeminiCompletion({ candidates: [{ content: { role: "model", parts: [
    { functionCall: { name: "create_task", args: { title: "Read" } } }, null,
  ] } }] });
  assert.equal(response.malformed, true);
  assert.deepEqual(response.calls, []);
  const valid = readGeminiCompletion({ candidates: [{ content: { role: "model", parts: [
    { functionCall: { name: "create_task", id: "call-1", args: { title: "Read" } } },
  ] } }] });
  assert.equal(valid.malformed, false);
  assert.deepEqual(valid.calls, [{ id: "call-1", name: "create_task", args: { title: "Read" } }]);
});
