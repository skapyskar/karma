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

const { validateAssistantMemory, explicitPreferenceFromUtterance, isContextualPreferenceTarget, memoryForOnlineContext, parsePreferenceCommand } =
  await import("../src/lib/assistant/memoryPolicy.ts");

test("preference memory is explicit, normalized and bounded", () => {
  assert.deepEqual(validateAssistantMemory("  I   study after 10 AM  "), { valid: true, content: "I study after 10 AM" });
  assert.equal(validateAssistantMemory("x".repeat(501)).valid, false);
  assert.equal(validateAssistantMemory("OpenRouter API key is sk-or-abcdefghijklmnop").valid, false);
  assert.equal(validateAssistantMemory("card number 4111111111111111").valid, false);
});

test("only explicit remember preference phrasing is converted to durable memory", () => {
  assert.equal(explicitPreferenceFromUtterance("Remember that I prefer studying after 10 AM"), "I prefer studying after 10 AM");
  assert.equal(explicitPreferenceFromUtterance("I prefer studying after 10 AM"), null);
  assert.equal(explicitPreferenceFromUtterance("Remember to study after 10 AM"), null);
});

test("preference follow-ups parse explicitly without becoming task deletion requests", () => {
  assert.deepEqual(parsePreferenceCommand("What do you remember about my preferences for mornings?"), { kind: "read", query: "mornings" });
  assert.deepEqual(parsePreferenceCommand('Change preference "I study after 10 AM" to "I study after 9 AM"'),
    { kind: "update", target: "I study after 10 AM", content: "I study after 9 AM" });
  assert.deepEqual(parsePreferenceCommand("Actually, change that preference to after 11 PM"),
    { kind: "update", target: "that", content: "after 11 PM" });
  assert.deepEqual(parsePreferenceCommand("Forget the preference I just mentioned"),
    { kind: "remove", target: "I just mentioned" });
  assert.deepEqual(parsePreferenceCommand("Forget that preference"), { kind: "remove", target: "that" });
  assert.equal(isContextualPreferenceTarget("I just mentioned"), true);
  assert.equal(isContextualPreferenceTarget("that preference"), true);
  assert.equal(isContextualPreferenceTarget("the preference about mornings"), false);
  assert.equal(parsePreferenceCommand("delete that task"), null);
  assert.equal(parsePreferenceCommand("forget my password preference"), null);
});

test("saved preferences are opt-in and sent only for their relevant scopes", () => {
  const items = [
    { content: "I prefer a concise tone", scope: "communication" },
    { content: "I study after 10 AM", scope: "schedule" },
    { content: "I prefer quiet focus blocks", scope: "focus" },
    { content: "I prefer green tea", scope: "general" },
  ];
  assert.deepEqual(memoryForOnlineContext(items, ["schedule", "tasks"], false), []);
  assert.deepEqual(memoryForOnlineContext(items, [], true), [items[0]]);
  assert.deepEqual(memoryForOnlineContext(items, ["schedule", "tasks"], true), items);
  assert.deepEqual(memoryForOnlineContext(items, ["productivity"], true), [items[0], items[3]]);
});
