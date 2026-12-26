import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } });
const originalFetch = globalThis.fetch;
const originalProviderEnv = Object.fromEntries(["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"].map(key => [key, process.env[key]]));
const provider = { apiKey: "synthetic-only", model: "openrouter/free" };
const scene = { screen: "assistant", timeZone: "UTC" };

globalThis.prisma = {
  task: { findMany: async () => [] },
  user: { findUnique: async () => ({ xp: 0, level: 1, coins: 0, streakDays: 0 }) },
};
const { runAssistantTurn } = await jiti.import("../src/lib/assistant/provider.ts");

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalProviderEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

after(() => { delete globalThis.prisma; });

test("provider clarifies a habit request with no distinct title before dispatch", async () => {
  let requestBody;
  globalThis.fetch = async (_url, init) => {
    requestBody = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { tool_calls: [{
      id: "synthetic-call", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify({
        version: 1,
        objective: "Create a daily habit across all 7 days",
        userConstraints: ["Create a daily habit across all 7 days"],
        constraints: { maxSteps: 8, validateAllBeforeExecution: true },
        steps: [{ id: "habit", capabilityId: "tasks.create",
          input: { title: "across all 7 days", type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6" }, dependsOn: [] }],
      }) },
    }] } }] });
  };

  const result = await runAssistantTurn("account", "Create a daily habit across all 7 days", scene, [], provider);
  assert.equal(requestBody.tools.some(tool => tool.function.name === "execute_workflow_plan"), true);
  assert.equal(result.issue, "invalid-action-plan");
  assert.match(result.reply, /title|clarify/i);
  assert.equal(result.toolResults.some(item => item.tool === "create_task"), false);
});

test("a task title containing the word habit is not misclassified as a habit request", async () => {
  globalThis.fetch = async () => Response.json({ choices: [{ message: { tool_calls: [{
    id: "synthetic-call", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify({
      version: 1,
      objective: "Create a task called Habit Tracker in my backlog",
      userConstraints: ["Create a task called Habit Tracker in my backlog"],
      constraints: { maxSteps: 8, validateAllBeforeExecution: true },
      steps: [{ id: "task", capabilityId: "tasks.create", input: { title: "Habit Tracker", type: "BACKLOG" }, dependsOn: [] }],
    }) },
  }] } }] });

  const result = await runAssistantTurn("account", "Create a task called Habit Tracker in my backlog", scene, [], provider);
  assert.notEqual(result.issue, "invalid-action-plan");
  assert.equal(result.toolResults.some(item => item.tool === "create_task"), true);
});
