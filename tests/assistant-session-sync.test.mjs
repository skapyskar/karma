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

const { normalizeAssistantSessions, mergeAssistantSessions } = await import("../src/lib/assistant/sessionSync.ts");

const at = minute => new Date(Date.UTC(2026, 11, 5, 12, minute)).toISOString();
const session = (id, minute, starred = false, text = id) => ({
  id, starred, updatedAt: at(minute), messages: [{ role: "user", text }],
});

test("assistant session sync validates and minimizes the stored transcript shape", () => {
  const result = normalizeAssistantSessions([{
    ...session("session-0001", 1),
    messages: [{ role: "user", text: "hello", secret: "discarded", requestId: "request-1" }],
  }]);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.sessions[0].messages[0], { role: "user", text: "hello", requestId: "request-1" });
  assert.equal(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "tool", text: "bad" }] }]).error,
    "A chat message exceeds its limits.");
});

test("assistant session sync preserves pending routine drafts, approval cards and resumable run identity", () => {
  const message = { role: "assistant", text: "Review this routine", workflowId: "workflow-123", workflowStatus: "AWAITING_APPROVAL",
    approvals: [{ approvalId: "approval-123", changes: [{ kind: "update", title: "Study", input: { tier: "S" } }] }],
    routineDraft: { name: "Focus block", steps: [{ capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } }],
      preview: [{ order: 1, description: "Start Focus", risk: "low", policy: "direct", input: { minutes: 25 } }] },
    routineRun: { id: "routine-123", name: "Focus block", version: 3, requestId: "request-123", runId: "run-123",
      status: "PARTIALLY_COMMITTED", preview: [{ order: 1, description: "Start Focus", risk: "low", policy: "direct", input: {} }] } };
  const result = normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [message] }]);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.sessions[0].messages[0].approvals, message.approvals);
  assert.deepEqual(result.sessions[0].messages[0].routineDraft, message.routineDraft);
  assert.deepEqual(result.sessions[0].messages[0].routineRun, message.routineRun);
});

test("assistant session sync rejects duplicate IDs, oversized turns and oversized payloads", () => {
  assert.match(normalizeAssistantSessions([session("session-0001", 1), session("session-0001", 2)]).error, /malformed/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: Array(201).fill({ role: "user", text: "x" }) }]).error, /limits/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "user", text: "x".repeat(5001) }] }]).error, /limits/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "user", text: "My API key: sk-or-v1-abcdefghijklmnop" }] }]).error, /credential/);
});

test("session merge keeps newest edits and every working and starred session", () => {
  const result = mergeAssistantSessions(
    [session("starred-01", 1, true), session("work-00001", 3), session("work-00002", 5)],
    [session("starred-02", 2, true), session("work-00001", 7, false, "newer"), session("work-00003", 6), session("work-00004", 4)],
  );
  assert.deepEqual(result.map(item => item.id), ["work-00001", "work-00003", "work-00002", "work-00004", "starred-02", "starred-01"]);
  assert.equal(result[0].messages[0].text, "newer");
});

test("local chat updates preserve independent sessions and do not stamp a no-op as newer", async () => {
  const { updateLocalChatMessages } = await import("../src/lib/assistant/localChatState.ts");
  const before = [session("session-0001", 1), session("session-0002", 2)];
  assert.equal(updateLocalChatMessages(before, "session-0001", messages => messages), before);
  assert.equal(updateLocalChatMessages(before, "missing", []), before);
  const next = updateLocalChatMessages(before, "session-0001", messages => [...messages, { role: "assistant", text: "Wake response" }], Date.parse(at(3)));
  assert.equal(next[0].messages.length, 2);
  assert.equal(next[0].updatedAt, at(3));
  assert.equal(next[1], before[1]);
  assert.equal(before[0].messages.length, 1);
  assert.equal(mergeAssistantSessions(next, before).find(item => item.id === "session-0001").messages.length, 2);
});
