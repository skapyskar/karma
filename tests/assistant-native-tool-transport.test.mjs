import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } });
const db = globalThis.prisma = { task: { findMany: async () => [] } };
const { runAssistantTurn, finalTextReply } = await jiti.import("../src/lib/assistant/provider.ts");
const realFetch = globalThis.fetch;
const env = Object.fromEntries(["AI_PROVIDER", "SARVAM_API_KEY", "KARMA_ASSISTANT_V2"].map(key => [key, process.env[key]]));
const personal = { apiKey: "synthetic-only", model: "openrouter/free" };
const scene = { screen: "assistant", timeZone: "UTC" };
const completion = message => Response.json({ choices: [{ message }] });
const native = (name, args) => ({ id: "native-call", type: "function", function: { name, arguments: JSON.stringify(args) } });
const imitation = (name, args) => JSON.stringify({ tool: name, arguments: args });
const configure = () => {
  process.env.SARVAM_API_KEY = "synthetic-sarvam-only";
  process.env.KARMA_ASSISTANT_V2 = "false";
};
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  delete db.$transaction;
});

for (const provider of ["sarvam", "openrouter"]) test(`${provider}: plain-text imitation gets exactly one corrective native-tool attempt`, async () => {
  configure();
  const requests = [];
  let transactions = 0;
  db.$transaction = async (run, options) => {
    assert.equal(options.isolationLevel, "RepeatableRead");
    transactions++;
    return run({ task: { findMany: async () => [] } });
  };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length === 1) return completion({ content: imitation("search_tasks", { query: "private rejected output marker" }) });
    if (requests.length === 2) {
      assert.equal(transactions, 0, "Text imitation must never execute");
      assert.match(body.messages[0].content, /actual native tool call/);
      assert.ok(!JSON.stringify(body).includes("private rejected output marker"));
      assert.deepEqual(body.tools, requests[0].tools);
      assert.equal(body.tool_choice, "auto");
      assert.equal(body.model, requests[0].model);
      assert.deepEqual(body.messages.at(-1), requests[0].messages.at(-1), "The original user request remains the latest request");
      assert.deepEqual(body.provider, provider === "openrouter" ? { require_parameters: true } : undefined);
      return completion({ tool_calls: [native("search_tasks", { list: "today", status: "open", limit: 5 })] });
    }
    return completion({ content: "No matching open tasks." });
  };
  const result = await runAssistantTurn("account", "Show my tasks", scene, [], personal, undefined, undefined, [], undefined, undefined, provider);
  assert.equal(requests.length, 3);
  assert.equal(transactions, 1);
  assert.equal(result.toolResults.filter(row => row.tool === "search_tasks" && row.ok).length, 1);
});

for (const provider of ["sarvam", "openrouter"]) test(`${provider}: persistent textual mutation is refused after one correction, with zero writes`, async () => {
  configure();
  let requests = 0;
  let transactions = 0;
  db.$transaction = async () => { transactions++; throw new Error("Not permitted in this fixture"); };
  globalThis.fetch = async (_url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.ok(body.tools.some(row => row.function.name === "create_task"));
    return completion({ content: "```json\n" + imitation("create_task", { title: "Gym", type: "DAILY" }) + "\n```" });
  };
  const result = await runAssistantTurn("account", "Create a task called Gym tomorrow", scene, [], personal, undefined, undefined, [], undefined, undefined, provider);
  assert.equal(result.issue, "invalid-tool-json");
  assert.equal(requests, 2);
  assert.equal(transactions, 0);
  assert.ok(!result.toolResults.some(row => row.tool === "create_task"));
});

test("OpenRouter ordinary JSON answers retain the chosen model without native-tool routing parameters", async () => {
  configure();
  let requests = 0;
  globalThis.fetch = async (_url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, personal.model);
    assert.equal(body.tools, undefined);
    assert.equal(body.provider, undefined);
    return completion({ content: '{"example":true}' });
  };
  const result = await runAssistantTurn("account", "Give an example of JSON", scene, [], personal);
  assert.equal(requests, 1);
  assert.equal(result.reply, '{"example":true}');
  assert.equal(result.issue, undefined);
  assert.equal(finalTextReply('{"name":"sample","value":1}', []).issue, undefined);
  assert.equal(finalTextReply('<conversation_turn_untrusted>{"tool":"create_task","arguments":{}}</conversation_turn_untrusted>', []).issue, "invalid-tool-json");
});

for (const provider of ["sarvam", "openrouter"]) test(`${provider}: a textual imitation after a real read produces no new calls`, async () => {
  configure();
  let requests = 0;
  let reads = 0;
  db.$transaction = async (run) => { reads++; return run({ task: { findMany: async () => [] } }); };
  globalThis.fetch = async () => ++requests === 1 ? completion({ tool_calls: [native("search_tasks", { list: "today", status: "open", limit: 5 })] })
    : completion({ content: imitation("create_task", { title: "Unrequested fake task" }) });
  const result = await runAssistantTurn("account", "Show my tasks", scene, [], personal, undefined, undefined, [], undefined, undefined, provider);
  assert.equal(result.issue, "incomplete-answer");
  assert.equal(requests, 2);
  assert.equal(reads, 1);
  assert.ok(result.toolResults.some(row => row.tool === "search_tasks" && row.ok));
  assert.ok(!result.toolResults.some(row => row.tool === "create_task"));
  assert.doesNotMatch(result.reply, /Unrequested fake task/);
});
