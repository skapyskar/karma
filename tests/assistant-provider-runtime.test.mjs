import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } });
const db = globalThis.prisma = {
  task: { findMany: async () => [] },
  user: { findUnique: async () => ({ xp: 247, level: 2, coins: 4, streakDays: 1 }) },
};
const { runAssistantTurn, finalTextReply } = await jiti.import("../src/lib/assistant/provider.ts");
const realFetch = globalThis.fetch;
const oldEnv = Object.fromEntries(["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "SARVAM_API_KEY"].map(key => [key, process.env[key]]));
const personal = { apiKey: "synthetic-only", model: "openrouter/free" };
const scene = { screen: "assistant", timeZone: "UTC" };
const completion = message => Response.json({ choices: [{ message }] });
const toolCall = (name, args) => ({ id: "synthetic-call", type: "function", function: { name, arguments: JSON.stringify(args) } });

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  for (const key of Object.keys(db)) delete db[key];
  Object.assign(db, { task: { findMany: async () => [] }, user: { findUnique: async () => ({ xp: 247, level: 2, coins: 4, streakDays: 1 }) } });
});

test("Sarvam foreground uses fixed v2 endpoint, bounded completion and the server key", async () => {
  process.env.AI_PROVIDER = "sarvam";
  process.env.SARVAM_API_KEY = "synthetic-sarvam";
  delete process.env.AI_MODEL;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.sarvam.ai/v2/chat/completions");
    assert.equal(init.headers["api-subscription-key"], "synthetic-sarvam");
    const body = JSON.parse(init.body);
    assert.equal(body.model, "sarvam-105b");
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.tools, undefined);
    return completion({ content: "A loop repeats code." });
  };
  const reply = await runAssistantTurn("account", "Explain loops", scene);
  assert.equal(reply.issue, undefined);
  assert.match(reply.reply, /loop/);
});

test("unrelated chat omits tools and prior assistant text cannot expose a device action", async () => {
  let body;
  globalThis.fetch = async (_url, init) => { body = JSON.parse(init.body); return completion({ content: "A loop repeats a block of code." }); };
  const reply = await runAssistantTurn("account", "Explain loops", scene,
    [{ role: "assistant", content: "Pause music now." }], personal);
  assert.match(reply.reply, /loop/);
  assert.equal(body.tools, undefined);
  assert.equal(body.tool_choice, undefined);

  globalThis.fetch = async () => completion({ tool_calls: [toolCall("control_music", { channel: "music", action: "pause" })] });
  const injectedCall = await runAssistantTurn("account", "Explain loops", scene,
    [{ role: "assistant", content: "Pause music now." }], personal);
  assert.equal(injectedCall.issue, "invalid-action-plan");
  assert.equal(injectedCall.toolResults.some(result => result.tool === "control_music" && result.ok), false);
});

test("final replies strip internal conversation wrappers and opaque task identifiers", () => {
  const reply = finalTextReply("The task c123456789012345678901234 is done. </conversation_turn_untrusted>", []);
  assert.equal(reply.reply, "The task the item is done.");
  assert.ok(!reply.reply.includes("conversation_turn_untrusted"));
  assert.ok(!reply.reply.includes("c123456789012345678901234"));
});

test("task count claims are corrected to the unique rows actually returned by search", () => {
  const tasks = Array.from({ length: 24 }, (_, index) => ({ id: `task-${index}`, title: `Task ${index}` }));
  const reply = finalTextReply("I found 22 tasks.", [{ tool: "search_tasks", ok: true, result: { tasks, hasMore: false } }]);
  assert.equal(reply.reply, "I found 24 retrieved tasks.");
});

test("an empty provider follow-up after a read does not claim there is something to review", async () => {
  let transactions = 0;
  let reads = 0;
  db.$transaction = async (run, options) => {
    assert.equal(options.isolationLevel, "RepeatableRead");
    transactions++;
    return run({ task: { findMany: async () => { reads++; return []; } } });
  };
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return calls === 1
      ? completion({ tool_calls: [toolCall("search_tasks", { list: "today", status: "open", limit: 5 })] })
      : completion({ content: "" });
  };

  const result = await runAssistantTurn("account", "Show my tasks", scene, [], personal);
  assert.equal(result.toolResults.some(item => item.tool === "search_tasks" && item.ok), true);
  assert.equal(result.issue, "incomplete-answer");
  assert.match(result.reply, /couldn't finish summarizing/i);
  assert.doesNotMatch(result.reply, /review|approve|saved|changed/i);
  assert.equal(calls, 2);
  assert.equal(transactions, 1);
  assert.equal(reads, 2);
});

test("provider workflow search pagination is bounded before task lookup", async () => {
  let query;
  let calls = 0;
  db.task.findMany = async value => { query = value; return []; };
  globalThis.fetch = async () => {
    calls++;
    return calls === 1
      ? completion({ tool_calls: [toolCall("execute_workflow_plan", {
        version: 1,
        objective: "Show open tasks",
        userConstraints: ["Show open tasks"],
        constraints: { maxSteps: 8, validateAllBeforeExecution: true },
        steps: [{ id: "read", capabilityId: "tasks.search", input: { list: "all", status: "open", limit: 500, offset: 5000 }, dependsOn: [] }],
      })] })
      : completion({ content: "I found no open tasks." });
  };

  const result = await runAssistantTurn("account", "Show my open tasks", scene, [], personal);
  assert.equal(result.issue, undefined);
  assert.equal(query?.take, 21);
  assert.equal(query?.skip, 1000);
  assert.equal(result.toolResults.some(item => item.tool === "search_tasks" && item.ok), true);
});

test("a false task-capability refusal is replaced only when the matching write tool is available", () => {
  const cases = [
    ["I don't have a tool available to mark tasks as complete or done.", ["complete_task"]],
    ["I don't have a tool to modify an existing task's tier.", ["update_task"]],
    ["I cannot delete tasks or create new ones.", ["delete_task", "create_task"]],
    ["I don't have a task deletion or task creation capability.", ["delete_task", "create_task"]],
    ["I can only read and search your task data; I can't perform mutations like deleting tasks.", ["delete_task"]],
  ];
  for (const [refusal, tools] of cases) {
    const corrected = finalTextReply(refusal, [], tools);
    assert.equal(corrected.issue, "unsupported-capability-claim", refusal);
    assert.match(corrected.reply, /haven't applied the requested task change/i);
    assert.doesNotMatch(corrected.reply, /don't have a tool|cannot delete|can't perform mutations/i);

    const honest = finalTextReply(refusal, [], []);
    assert.equal(honest.reply, refusal);
    assert.equal(honest.issue, undefined);
  }
});

test("a capability refusal does not hide a different committed task action", () => {
  const reply = finalTextReply("I don't have a tool to delete tasks.", [{
    tool: "create_task", ok: true, logId: "synthetic-receipt", result: { title: "Read", type: "DAILY" },
  }], ["delete_task"]);
  assert.equal(reply.issue, "unsupported-capability-claim");
  assert.match(reply.reply, /couldn't complete the requested task action/i);
  assert.doesNotMatch(reply.reply, /haven't applied the requested task change|Created daily/);
});

test("a read-only cross-domain request cannot enable direct reminder creation", async () => {
  let body;
  const writes = [];
  db.reminder = { upsert: async value => { writes.push(value); return value.create; } };
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return completion({ tool_calls: [toolCall("create_reminder", { title: "Read", scheduledAt: new Date(Date.now() + 3_600_000).toISOString() })] });
  };
  const result = await runAssistantTurn("account", "Compare my tasks with my reminders", scene, [], personal);
  assert.equal(body.tools.some(tool => tool.function.name === "create_reminder"), false);
  assert.equal(result.issue, "invalid-action-plan");
  assert.equal(writes.length, 0);
});

test("provider write tools are scoped to the requested action", async () => {
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return completion({ content: "Which task do you mean?" });
  };

  await runAssistantTurn("account", "Mark my software engineering task done", scene, [], personal);
  const completionTools = body.tools.map(tool => tool.function.name);
  assert.ok(completionTools.includes("complete_task"));
  assert.ok(!completionTools.includes("delete_task"));
  assert.ok(!completionTools.includes("create_task"));
  assert.ok(!completionTools.includes("update_task"));

  await runAssistantTurn("account", "Mak my software engineering task done", scene, [], personal);
  const speechCorrectionTools = body.tools.map(tool => tool.function.name);
  assert.ok(speechCorrectionTools.includes("complete_task"),
    "A fully parsed one-edit speech correction must retain the matching completion capability on provider fallback.");
  assert.ok(!speechCorrectionTools.includes("delete_task"));
  assert.ok(!speechCorrectionTools.includes("create_task"));

  await runAssistantTurn("account", "Don't delete my task, but change my task's priority to B", scene, [], personal);
  const correctionTools = body.tools.map(tool => tool.function.name);
  assert.ok(correctionTools.includes("update_task"));
  assert.ok(!correctionTools.includes("delete_task"));
  assert.ok(!correctionTools.includes("create_task"));

  await runAssistantTurn("account", "Find Compiler revision and raise its priority to S", scene, [], personal);
  assert.ok(body.tools.some(tool => tool.function.name === "update_task"),
    "Natural possessive references such as ‘its priority’ keep the requested update capability available.");

  await runAssistantTurn("account", "Create a task called read, but don't create a reminder", scene, [], personal);
  const mixedTools = body.tools.map(tool => tool.function.name);
  assert.ok(mixedTools.includes("create_task"));
  assert.ok(!mixedTools.includes("create_reminder"));

  await runAssistantTurn("account", "Remind me to read in one hour", scene, [], personal);
  const reminderTools = body.tools.map(tool => tool.function.name);
  assert.ok(reminderTools.includes("create_reminder"));
  assert.ok(!reminderTools.includes("create_task"));

  await runAssistantTurn("account", "Start a 25-minute focus session and create a task called read", scene, [], personal);
  const focusTools = body.tools.map(tool => tool.function.name);
  assert.ok(focusTools.includes("start_focus_session"));
  assert.ok(!focusTools.includes("control_music"));

  await runAssistantTurn("account", "Mark that task not done", scene, [], personal);
  const reopenTools = body.tools.map(tool => tool.function.name);
  assert.ok(reopenTools.includes("uncomplete_task"));
  assert.ok(!reopenTools.includes("complete_task"));

  await runAssistantTurn("account", "Mark the one you just found done, then pause my music", scene,
    [{ role: "user", content: "Search for my server-only compiler review task" }, { role: "assistant", content: "I found it." }], personal);
  assert.ok(body.tools.some(tool => tool.function.name === "complete_task"),
    "A contextual task reference exposes completion intent while execution still resolves the entity safely.");

  globalThis.fetch = async () => completion({ tool_calls: [toolCall("control_music", { channel: "music", action: "pause" })] });
  const negatedDeviceAction = await runAssistantTurn("account", "Don't pause my music, but play the next song", scene, [], personal);
  const negatedPauseResult = negatedDeviceAction.toolResults.find(result => result.tool === "control_music");
  assert.ok(negatedPauseResult);
  assert.equal(negatedPauseResult.ok, false);
  assert.equal(negatedPauseResult.result?.pendingDeviceAction, undefined);
});

test("a tier-only correction exposes update and delete, not duplicate task creation", async () => {
  const cases = [
    { message: "Delete C tier and add the A tier", expected: ["tasks.delete", "tasks.update"] },
    { message: "Add the A tier", expected: ["tasks.update"] },
    { message: "Set the Tea Time task to tier A", expected: ["tasks.update"] },
  ];
  for (const { message, expected } of cases) {
    let body;
    globalThis.fetch = async (_url, init) => {
      body = JSON.parse(init.body);
      return completion({ content: "Which Tea Time entry should I change?" });
    };
    const result = await runAssistantTurn("account", message, scene, [
      { role: "assistant", content: "I found two Tea Time tasks: one is tier A and one is tier C." },
      { role: "user", content: message },
    ], personal);
    assert.ok(body, `${message}: provider request was not sent (${result.issue ?? result.reply})`);
    assert.ok(Array.isArray(body.tools), `${message}: provider request has no tool contract; ${result.issue ?? result.reply}`);
    const availableCapabilities = body.tools.find(tool => tool.function.name === "execute_workflow_plan")
      ?.function.parameters.properties.steps.items.properties.capabilityId.enum ?? [];
    for (const capability of expected) assert.ok(availableCapabilities.includes(capability), `${message}: ${availableCapabilities.join(",")}`);
    assert.equal(availableCapabilities.includes("tasks.create"), false,
      `${message}: changing an existing tier must not be routed as a duplicate create.`);
    assert.match(result.reply, /which Tea Time entry/i);
  }
});

test("provider rejects schema-valid task updates that contradict an explicit requested priority before execution", async () => {
  let plannedTier = "S";
  globalThis.fetch = async () => completion({ tool_calls: [toolCall("update_task", {
    taskId: "synthetic-task-id", tier: plannedTier,
  })] });

  const result = await runAssistantTurn("account", "Change Compiler revision to priority B", scene,
    [], personal);

  assert.equal(result.issue, "invalid-action-plan");
  assert.match(result.reply, /does not match your requested B tier/i);
  assert.equal(result.toolResults.some(item => item.tool === "update_task"), false,
    "The mismatched update is rejected during whole-plan validation, before a proposal or write is dispatched.");

  plannedTier = "A";
  const corrected = await runAssistantTurn("account", "Change my Compiler revision task to priority B. No, tier A.",
    scene, [], personal);
  assert.notEqual(corrected.issue, "invalid-action-plan",
    "A clear conversational correction makes the latest explicit tier authoritative.");
});

test("a mismatched later priority prevents earlier writes in the same provider plan", async () => {
  let creates = 0;
  db.task.create = async () => { creates++; return { id: "unexpected" }; };
  globalThis.fetch = async () => completion({ tool_calls: [toolCall("execute_workflow_plan", {
    version: 1,
    objective: "Create a note and change a task priority",
    userConstraints: ["Create the requested task", "Use priority B for the existing task"],
    constraints: { maxSteps: 8, validateAllBeforeExecution: true },
    steps: [
      { id: "create", capabilityId: "tasks.create", input: { title: "Read notes", type: "BACKLOG" }, dependsOn: [] },
      { id: "update", capabilityId: "tasks.update", input: { taskId: "synthetic-task-id", tier: "S" }, dependsOn: [] },
    ],
  })] });

  const result = await runAssistantTurn("account",
    "Create a task called Read notes and change my Compiler revision task to priority B", scene, [], personal);

  assert.equal(result.issue, "invalid-action-plan");
  assert.equal(creates, 0, "Whole-plan intent validation runs before any independent write step.");
});

test("priority grounding permits a compound plan that also renames a different task", async () => {
  globalThis.fetch = async () => completion({ tool_calls: [toolCall("execute_workflow_plan", {
    version: 1,
    objective: "Raise one task priority and rename another",
    userConstraints: ["Use high priority for Compiler revision", "Rename Software Engineering"],
    constraints: { maxSteps: 8, validateAllBeforeExecution: true },
    steps: [
      { id: "find-priority", capabilityId: "tasks.search", input: { query: "Compiler revision", list: "all", status: "open" }, dependsOn: [] },
      { id: "priority", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "find-priority", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["find-priority"] },
      { id: "find-rename", capabilityId: "tasks.search", input: { query: "Software Engineering", list: "all", status: "open" }, dependsOn: [] },
      { id: "rename", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "find-rename", path: "tasks.0.id" } }, title: "Software Engineering review" }, dependsOn: ["find-rename"] },
    ],
  })] });

  const result = await runAssistantTurn("account",
    "Raise my Compiler revision task to high priority and rename my Software Engineering task to Software Engineering review",
    scene, [], personal);

  assert.notEqual(result.issue, "invalid-action-plan",
    "The explicit priority is checked against the one tier-changing step without rejecting an unrelated rename step.");
});

test("free-form completion claims without a verified receipt are rejected", async () => {
  globalThis.fetch = async () => completion({ content: "Done! I saved your reminder and paused your music. You have 9999 XP." });
  const result = await runAssistantTurn("account", "Remind me to Read in one hour", scene, [], personal);
  assert.equal(result.issue, "unverified-action");
  assert.doesNotMatch(result.reply, /saved your reminder|paused your music|9999/);
});

test("one verified mutation receipt cannot ground unrelated provider success claims", () => {
  const result = finalTextReply("I created Read and paused your music.", [{
    tool: "create_task", ok: true, logId: "synthetic-receipt",
    result: { title: "Read", type: "DAILY" },
  }]);
  assert.equal(result.reply, "Created daily “Read”.");
  assert.doesNotMatch(result.reply, /paused|music/i);
  assert.equal(result.issue, undefined);
});

test("personal XP questions use the authenticated application state instead of model text", async () => {
  let providerCalls = 0;
  globalThis.fetch = async () => {
    providerCalls++;
    return completion({ content: "You have 9999 XP." });
  };
  const result = await runAssistantTurn("account", "What is my XP?", scene, [], personal);
  assert.match(result.reply, /247 XP/);
  assert.doesNotMatch(result.reply, /9999/);
  assert.equal(providerCalls, 0);
  assert.equal(result.toolResults.some(item => item.tool === "get_scene" && item.ok), true);
});

test("a brief transient server failure retries once while HTTP 429 is never retried", async () => {
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? new Response(null, { status: 503, headers: { "Retry-After": "0" } })
      : completion({ content: "Hello." });
  };
  assert.equal((await runAssistantTurn("account", "Hi", scene, [], personal)).reply, "Hello.");
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies.map(body => body.model), [personal.model, personal.model]);

  let limitedCalls = 0;
  globalThis.fetch = async () => { limitedCalls++; return new Response(null, { status: 429, headers: { "Retry-After": "0" } }); };
  const limited = await runAssistantTurn("account", "Hi", scene, [], personal);
  assert.equal(limited.issue, "rate-limit");
  assert.equal(limitedCalls, 1);
});

test("malformed Gemini output can recover once before any action is dispatched", async () => {
  process.env.AI_PROVIDER = "gemini";
  process.env.AI_API_KEY = "synthetic-only";
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ candidates: [{ content: { role: "model", parts: calls === 1
      ? [{ functionCall: { name: "create_reminder", args: { title: "Read", scheduledAt: new Date(Date.now() + 3_600_000).toISOString() } } }, null]
      : [{ text: "What time should I use?" }] } }] });
  };
  const result = await runAssistantTurn("account", "Remind me to Read", scene);
  assert.equal(calls, 2);
  assert.equal(result.issue, undefined);
  assert.match(result.reply, /what time/i);
  assert.equal(db.reminder, undefined);
});

test("the exported speech typo keeps task completion available and gets one bounded retry after a false refusal", async () => {
  process.env.AI_PROVIDER = "gemini";
  process.env.AI_API_KEY = "synthetic-only";
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    if (calls === 1) return Response.json({ candidates: [{ content: { role: "model", parts: [{ text:
      "I don't have a tool available to mark tasks as complete or done." }] } }] });
    assert.match(body.systemInstruction.parts[0].text, /previous text-only response incorrectly claimed a task action was unavailable/i);
    assert.ok(body.tools[0].functionDeclarations.some(tool => tool.name === "complete_task"));
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text:
      "Which exact Software Engineering task should I use?" }] } }] });
  };
  const result = await runAssistantTurn("account", "Mak my software engineering task done", scene);
  assert.equal(calls, 2);
  assert.equal(result.issue, undefined);
  assert.match(result.reply, /which exact Software Engineering task/i);
  assert.deepEqual(result.toolResults.map(item => item.tool), ["get_scene"]);
});

test("explicit make-task-tier request exposes update but not creation", async () => {
  let body;
  globalThis.fetch = async (_url, init) => { body = JSON.parse(init.body); return completion({ content: "Which task do you mean?" }); };
  await runAssistantTurn("account", "Make the new task tier A", scene, [], personal);
  const capabilities = body?.tools?.find(tool => tool.function.name === "execute_workflow_plan")
    ?.function.parameters.properties.steps.items.properties.capabilityId.enum ?? [];
  assert.ok(capabilities.includes("tasks.update"));
  assert.ok(!capabilities.includes("tasks.create"));
});

test("an empty provider response retries once without dispatching an action", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return completion({ content: null }); };
  const answer = await runAssistantTurn("account", "what are my monday tasks?", scene, [], personal);
  assert.equal(calls, 2);
  assert.equal(answer.issue, "empty-reply");
  assert.equal(answer.toolResults.some(item => item.logId), false);
});

test("RC2: online Focus claims without execution receipts are rejected", () => {
  for (const text of [
    "Paused the focus timer.",
    "Paused the 25-minute focus timer.",
    '{"content":"Paused the 25-minute focus timer."}',
    "Started a 25-minute focus session."
  ]) {
    const reply = finalTextReply(text, []);

    assert.equal(reply.issue, "unverified-action", text);
    assert.match(reply.reply, /can.t verify/i);
  }
});
