import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({ resolve(s, c, n) {
  if (s.startsWith(".") && !s.endsWith(".ts") && c.parentURL && existsSync(fileURLToPath(new URL(`${s}.ts`, c.parentURL)))) return n(`${s}.ts`, c);
  return n(s, c);
} });
const { discoverProviderSelection, DISCOVERY_TIMEOUT_MS } = await import("../src/lib/assistant/capabilityDiscoveryTransport.ts");
const { discoverCapabilitySelection } = await import("../src/lib/assistant/capabilityDiscovery.ts");
const config = { provider: "sarvam", model: "sarvam-105b", apiKey: "synthetic-only", endpoint: "https://api.sarvam.ai/v2/chat/completions" };
const allowedActions = [{ id: "tasks.create", description: "create a named task" }];
const requestText = "क्या कल दोपहर ‘चित्रकारी’ नाम का एक टास्क जोड़ सकते हो?";
const empty = { domains: [], actions: [] };
const selected = { domains: ["tasks"], actions: [{ id: "tasks.create", targets: ["चित्रकारी"] }] };
const completion = (content, finish = "stop") => Response.json({ model: "sarvam-105b", choices: [{ message: { content: JSON.stringify(content) }, finish_reason: finish }] });
const run = (request, extra = {}) => discoverProviderSelection({ config, message: requestText, baseline: [], allowedActions, deadline: Date.now() + 20_000, request, ...extra });

test("classifier has exactly one output contract and distinguishes a quoted target from a quoted hypothetical", async () => {
  await discoverCapabilitySelection({ message: requestText, baseline: [], allowedActions, classify: async (instruction, quoted) => {
    assert.match(instruction, /polite question that asks you to perform a change/);
    assert.match(instruction, /quoted entity title supplied as the object of a positive action request/);
    assert.match(instruction, /quoted example commands, negations/);
    assert.doesNotMatch(instruction, /Return only JSON \{"domains":\[\]\}/);
    assert.equal((instruction.match(/Return exactly one JSON object/g) ?? []).length, 1);
    assert.deepEqual(JSON.parse(quoted), { request: requestText });
    return JSON.stringify(selected);
  } });
  await discoverCapabilitySelection({ message: "Explain this", baseline: [], allowedActions: [], classify: async instruction => {
    assert.equal((instruction.match(/Return exactly one JSON object/g) ?? []).length, 1);
    assert.match(instruction, /only the key \{"domains":\[\]\}/);
    assert.doesNotMatch(instruction, /Potential write actions/);
    return JSON.stringify({ domains: [] });
  } });
});

test("valid raw empty task classification permits exactly one bounded schema-only reconsideration", async () => {
  const bodies = [];
  const timeouts = [];
  const signals = [];
  const result = await run(async (_url, init, timeout, signal) => {
    const body = JSON.parse(init.body);
    bodies.push(body); timeouts.push(timeout); signals.push(signal);
    assert.deepEqual(JSON.parse(body.messages[1].content), { request: requestText });
    assert.equal(body.tools, undefined);
    assert.equal(body.tool_choice, undefined);
    return completion(bodies.length === 1 ? empty : selected);
  });
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages[1], bodies[0].messages[1]);
  assert.deepEqual(bodies[1].response_format, bodies[0].response_format);
  assert.match(bodies[1].messages[0].content, /Reconsider the same current utterance once/);
  assert.equal(signals[0], signals[1]);
  assert.ok(timeouts[1] <= timeouts[0] && timeouts[0] <= DISCOVERY_TIMEOUT_MS);
  assert.deepEqual(result, { domains: ["tasks"], actionIds: ["tasks.create"], actionTargets: { "tasks.create": ["चित्रकारी"] } });
});

test("persistent empty or ungrounded reconsideration leaves baseline intact, no writes, and reports unavailable", async () => {
  for (const second of [empty, { domains: ["tasks"], actions: [{ id: "tasks.create", targets: ["Invented"] }] }, { domains: ["tasks"], actions: [{ id: "tasks.delete", targets: ["चित्रकारी"] }] }]) {
    let calls = 0;
    const result = await run(async () => completion(++calls === 1 ? empty : second), { baseline: ["reminders"] });
    assert.equal(calls, 2);
    assert.deepEqual(result, { domains: ["reminders"], actionIds: [], actionTargets: {}, discoveryUnavailable: true });
  }
});

test("valid ordinary empty, malformed first response, no eligible action, and non-105B classification never reconsider", async () => {
  for (const [extra, response, unavailable] of [
    [{ message: "Explain the water cycle" }, empty, false],
    [{ message: 'Is “create a task named Painting” a valid example?' }, empty, false],
    [{}, { domains: ["tasks"], actions: [{ id: "tasks.delete", targets: ["चित्रकारी"] }] }, true],
    [{ allowedActions: [] }, { domains: [] }, false],
    [{ config: { ...config, model: "openrouter/free", provider: "openrouter" } }, empty, false],
  ]) {
    let calls = 0;
    const result = await run(async () => { calls++; return completion(response); }, extra);
    assert.equal(calls, 1);
    assert.equal(Boolean(result.discoveryUnavailable), unavailable);
    assert.deepEqual(result.actionIds, []);
  }
});

test("cancel during reconsideration never accepts its returned selection", async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = await run(async () => {
    if (++calls === 1) return completion(empty);
    controller.abort();
    return completion(selected);
  }, { signal: controller.signal });
  assert.equal(calls, 2);
  assert.deepEqual(result, { domains: [], actionIds: [], actionTargets: {}, discoveryUnavailable: true });
});

test("bounded multi-action literal targets are not discarded by an undersized JSON limit", async () => {
  const actions = ["tasks.create", "tasks.complete", "tasks.habit.occurrence.set"].map((id, i) => ({ id,
    targets: Array.from({ length: 4 }, (_, j) => `${i}-${j}-${"a".repeat(110)}`) }));
  const message = actions.flatMap(a => a.targets).join(" ");
  const body = JSON.stringify({ domains: ["tasks"], actions });
  assert.ok(body.length > 1024);
  const result = await discoverCapabilitySelection({ message, baseline: [], allowedActions: actions.map(a => ({ id: a.id, description: a.id })), classify: async () => body });
  assert.deepEqual(result.actionIds, actions.map(a => a.id));
  assert.deepEqual(result.actionTargets, Object.fromEntries(actions.map(a => [a.id, a.targets])));
});
