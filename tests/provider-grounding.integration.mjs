// Run only against a disposable loopback PostgreSQL karma_test database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test",
  "Provider grounding integration requires the explicitly named disposable local karma_test database");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const { runAssistantTurn } = await jiti.import("../src/lib/assistant/provider.ts");
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
const oldEnv = Object.fromEntries(["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"].map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
let failure;
try {
  process.env.AI_PROVIDER = "openai";
  process.env.AI_API_KEY = "synthetic-only";
  process.env.AI_MODEL = "synthetic-tool-model";
  const title = `Grounding receipt ${randomUUID().slice(0, 8)}`;
  const scheduledAt = new Date(Date.now() + 30 * 60_000).toISOString();
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    if (calls === 1) {
      assert.ok(request.tools.some(tool => tool.function.name === "create_reminder"));
      return Response.json({ choices: [{ message: { content: "The reminder has already been delivered.", tool_calls: [
        { id: "synthetic-create", type: "function", function: { name: "create_reminder", arguments: JSON.stringify({
          title, scheduledAt, timeZone: "Asia/Kolkata",
        }) } },
      ] } }] });
    }
    const result = request.messages.findLast(message => message.role === "tool");
    assert.ok(result?.content.includes(title), "the provider follow-up contains the saved action result");
    assert.match(result.content, /delivery/i);
    return Response.json({ choices: [{ message: { content: "The operating system delivered the reminder." } }] });
  };
  const response = await runAssistantTurn(user.id, `Remind me to stretch in 30 minutes`,
    { screen: "assistant", timeZone: "Asia/Kolkata" }, [], undefined, undefined, randomUUID());
  assert.equal(calls, 1, "a committed write should be summarized from its receipt without another model response");
  assert.doesNotMatch(response.reply, /delivered/i);
  assert.match(response.reply, /saved|delivery|result/i);
  const persisted = await db.reminder.findFirst({ where: { userId: user.id, title } });
  assert.ok(persisted, "the write is independently confirmed in disposable PostgreSQL");

  const { createTaskForUser } = await jiti.import("../src/lib/services/taskService.ts");
  const task = await createTaskForUser(user.id, { title: "Grounded task completion", type: "BACKLOG" });
  calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    if (calls > 1) return Response.json({ choices: [{ message: { content: "I completed every task in your backlog." } }] });
    assert.ok(request.tools.some(tool => tool.function.name === "complete_task"));
    return Response.json({ choices: [{ message: { content: "I completed every task in your backlog.", tool_calls: [
      { id: "synthetic-complete", type: "function", function: { name: "complete_task", arguments: JSON.stringify({ taskId: task.id }) } },
    ] } }] });
  };
  const completion = await runAssistantTurn(user.id, "Mark Grounded task completion done", {
    screen: "assistant", timeZone: "Asia/Kolkata",
  }, [], undefined, undefined, randomUUID());
  assert.equal(calls, 1, "completed task writes are also summarized without another model response");
  assert.match(completion.reply, /Completed “Grounded task completion”/);
  assert.doesNotMatch(completion.reply, /every task/i);
  assert.equal((await db.task.findUnique({ where: { id: task.id } })).isCompleted, true,
    "the assistant summary follows the persisted task state");

  const unrelatedTurnTitle = `Grounded defaults ${randomUUID().slice(0, 8)}`;
  calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const request = JSON.parse(init.body);
    assert.ok(request.tools.some(tool => tool.function.name === "create_task"));
    return Response.json({ choices: [{ message: { tool_calls: [{ id: "synthetic-defaulted-create", type: "function",
      function: { name: "create_task", arguments: JSON.stringify({ title: unrelatedTurnTitle, type: "BACKLOG", tier: "S" }) },
    }] } }] });
  };
  const createdWithDefault = await runAssistantTurn(user.id, `Create a backlog task called ${unrelatedTurnTitle}`,
    { screen: "assistant", timeZone: "Asia/Kolkata" }, [
      { role: "user", content: "Change my assignment priority to S." },
      { role: "assistant", content: "I can update that assignment." },
    ], undefined, undefined, randomUUID());
  assert.equal(calls, 1);
  assert.match(createdWithDefault.reply, new RegExp(unrelatedTurnTitle));
  const defaultedTask = await db.task.findFirstOrThrow({ where: { userId: user.id, title: unrelatedTurnTitle } });
  assert.equal(defaultedTask.tier, "C", "an unrelated prior priority request must not authorize a guessed priority on a new task");
  console.log("Provider answers stayed grounded in committed reminder and task receipts.");
} catch (error) {
  failure = error;
  throw error;
} finally {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const cleanupErrors = [];
  try { await db.user.delete({ where: { id: user.id } }); } catch (error) { cleanupErrors.push(error); }
  try { await db.$disconnect(); } catch (error) { cleanupErrors.push(error); }
  try { await pool.end(); } catch (error) { cleanupErrors.push(error); }
  if (cleanupErrors.length) {
    const note = `Cleanup failed (${cleanupErrors.length} error(s));`;
    if (failure) console.error(`${note} preserving the original assertion failure.`);
    else throw new AggregateError(cleanupErrors, note);
  }
}
