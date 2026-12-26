import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { createJiti } from "./prisma-jiti.mjs";
import { chromium } from "playwright-core";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { createSkarDeviceProviderServer, SKAR_CONTEXT_COMPLETE_REQUEST, SKAR_CONTEXT_SEARCH_REQUEST,
  SKAR_DEVICE_PLAN, SKAR_DEVICE_REQUEST, SKAR_METADATA_REQUEST } from "./fixtures/skar-device-provider.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testDatabaseOverride = process.env.KARMA_TEST_DATABASE_URL;
assert.ok(testDatabaseOverride, "Explicit disposable test database required.");
const databaseUrl = new URL(testDatabaseOverride);
assert.ok(["127.0.0.1", "localhost"].includes(databaseUrl.hostname)
  && databaseUrl.pathname === "/karma_test",
  "Only a disposable loopback database is permitted.");
const testSecret = randomUUID() + randomUUID();
process.env.DATABASE_URL = databaseUrl.href;
process.env.DIRECT_URL = databaseUrl.href;
process.env.DATABASE_SSL_DISABLED = "true";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
assert.ok(executablePath && fs.existsSync(executablePath), "Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to an installed Chromium binary.");

const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../src", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: databaseUrl.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
const userName = `skar_device_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const password = randomUUID() + "!Aa1";
const targetTitle = "Synthetic top priority for Focus acceptance";
const lowerTitle = "Synthetic lower task for Focus acceptance";
const fuzzyTitle = "Software Engineering Lab";
const compilerTitle = "Compiler revision";
const accountATitle = "Account A private browser marker";
const accountBTitle = "Account B private browser marker";
let user;
let otherUser;
let providerOnlyTask;
let otherUserName;
let otherPassword;
let browser;
let app;
let fixture;
let tempDir;
let appPort;
let appOutput = "";
let requestId;
let chatPayload;
let voiceChatMessage;
let acceptancePassed = false;
const browserErrors = [];
let assistantChatPosts = 0;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForApp(url, processRef) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (processRef.exitCode !== null) throw new Error(`Temporary Next server exited (${processRef.exitCode}).\n${appOutput.slice(-5000).replace(/postgres(?:ql)?:\/\/[^\s'"`]*/gi, "postgresql://[redacted]")}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* the isolated server is still starting */ }
    await delay(500);
  }
  throw new Error("Temporary Next server did not become ready within two minutes.");
}

try {
  const { createTaskForUser } = await jiti.import("../src/lib/services/taskService.ts");
  user = await db.user.create({ data: { username: userName, password: await bcrypt.hash(password, 10),
    name: "Skar device browser acceptance", email: `${userName}@example.invalid`, assistantSettings: {
      create: { onlineEnabled: true, memoryEnabled: true, sessionSyncEnabled: false },
    } } });
  otherUserName = `${userName}b`;
  otherPassword = randomUUID() + "!Aa1";
  otherUser = await db.user.create({ data: { username: otherUserName, password: await bcrypt.hash(otherPassword, 10),
    name: "Skar isolated account B", email: `${otherUserName}@example.invalid`, assistantSettings: {
      create: { onlineEnabled: false, memoryEnabled: false, sessionSyncEnabled: false },
    } } });
  await createTaskForUser(user.id, { title: targetTitle, type: "BACKLOG", tier: "S", category: "LIFE" });
  await createTaskForUser(user.id, { title: lowerTitle, type: "BACKLOG", tier: "C", category: "LIFE" });
  await createTaskForUser(user.id, { title: fuzzyTitle, type: "BACKLOG", tier: "B", category: "ACADEMICS" });
  await createTaskForUser(user.id, { title: compilerTitle, type: "BACKLOG", tier: "C", category: "ACADEMICS" });
  await createTaskForUser(user.id, { title: accountATitle, type: "BACKLOG", tier: "C", category: "LIFE" });
  await createTaskForUser(otherUser.id, { title: accountBTitle, type: "BACKLOG", tier: "C", category: "LIFE" });

  fixture = createSkarDeviceProviderServer({ holdPlan: true, holdMetadataOnSecondRequest: true, onContextSearch: async () => {
    providerOnlyTask = await createTaskForUser(user.id, { title: "Server-only compiler review", type: "BACKLOG", tier: "B", category: "ACADEMICS" });
  } });
  await new Promise((resolve, reject) => { fixture.server.once("error", reject); fixture.server.listen(0, "127.0.0.1", resolve); });
  const fixturePort = fixture.server.address().port;

  tempDir = fs.mkdtempSync(path.join(root, ".skar-device-browser-"));
  execFileSync("git", ["worktree", "add", "--detach", tempDir, "HEAD"], { cwd: root, stdio: "ignore" });
  if (process.env.SKAR_ACCEPTANCE_USE_WORKTREE_SOURCE === "1") {
    fs.cpSync(path.join(root, "src"), path.join(tempDir, "src"), { recursive: true, force: true });
  }
  // Turbopack rejects node_modules symlinks escaping the worktree. Hard links
  // keep this isolated app runnable without copying or modifying dependencies.
  execFileSync("cp", ["-al", path.join(root, "node_modules"), path.join(tempDir, "node_modules")], { stdio: "ignore" });
  const tempNextConfig = path.join(tempDir, "next.config.ts");
  const tempConfigText = fs.readFileSync(tempNextConfig, "utf8").replace("const nextConfig: NextConfig = {",
    "const nextConfig: NextConfig = {\n  devIndicators: false,\n  turbopack: { root: process.cwd() },");
  fs.writeFileSync(tempNextConfig, tempConfigText);
  appPort = await freePort();
  const appEnv = {
    ...process.env,
    NODE_ENV: "development",
    DATABASE_URL: databaseUrl.href,
    DIRECT_URL: databaseUrl.href,
    DATABASE_SSL_DISABLED: "true",
    NEXTAUTH_URL: `http://127.0.0.1:${appPort}`,
    NEXTAUTH_SECRET: testSecret,
    AI_PROVIDER: "openai",
    AI_API_KEY: "local-synthetic-fixture-only",
    AI_MODEL: "skar-browser-acceptance-fixture",
    SKAR_PROVIDER_ENDPOINT: `http://127.0.0.1:${fixturePort}/v1/chat/completions`,
  };
  app = spawn("npm", ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", String(appPort)], {
    cwd: tempDir, env: appEnv, stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.on("data", chunk => { appOutput = (appOutput + chunk.toString()).slice(-10_000); });
  app.stderr.on("data", chunk => { appOutput = (appOutput + chunk.toString()).slice(-10_000); });
  await waitForApp(`http://127.0.0.1:${appPort}/login`, app);

  browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(15_000);
  // A detached cold worktree may need tens of seconds to compile dashboard
  // chunks after credentials have already been accepted. Keep ordinary UI
  // waits bounded, but give route navigation its own startup budget.
  page.setDefaultNavigationTimeout(60_000);
  let syntheticConnectionEnabled = true;
  await page.route("**/api/assistant/connection", route => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      connected: true, model: "synthetic/request-specific-fixture", enabled: syntheticConnectionEnabled,
    }) });
  });
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text()); });
  page.on("request", request => {
    if (request.url().endsWith("/api/assistant/chat") && request.method() === "POST") {
      assistantChatPosts++;
      try {
        const body = request.postDataJSON();
        requestId = body?.requestId;
        if (body?.message === SKAR_DEVICE_REQUEST) voiceChatMessage = body.message;
      } catch { /* body validation is covered by the route */ }
    }
  });

  await page.goto(`http://127.0.0.1:${appPort}/login`, { waitUntil: "domcontentloaded" });
  await page.locator('input[autocomplete="username"]').fill(userName);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.waitForURL("**/dashboard");

  const compose = async text => {
    await page.getByRole("button", { name: /Assistant/ }).click();
    await page.getByLabel("Assistant command").fill(text);
  };
  const send = async () => {
    await page.getByTitle("Send").click();
  };
  const browserControlChecks = [];
  async function askOffline(text) {
    await page.getByRole("button", { name: "Assistant", exact: true }).click();
    const replies = page.locator(".field-assistant-messages .mobile-chat-reply");
    const before = await replies.count();
    await page.getByLabel("Assistant command").fill(text);
    await page.getByTitle("Send").click();
    await page.waitForFunction(previous => document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > previous, before);
    return (await replies.last().innerText()).replace(/Copy assistant message Delete assistant message/g, "").trim();
  }

  // Create the task only after the dashboard's initial sync. The first
  // provider search therefore returns a verified result that is not in the
  // client's current cache; its contextual follow-up must fall back online.
  let contextReply = await askOffline(SKAR_CONTEXT_SEARCH_REQUEST);
  assert.match(contextReply, /found the server-only compiler review task/i);
  assert.equal(fixture.trace.contextSearchMatched, true);
  assert.ok(providerOnlyTask?.id, "The server-side task fixture was created after initial client sync.");
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: providerOnlyTask.id } })).isCompleted, false,
    "Search is read-only before the conversational follow-up.");
  contextReply = await askOffline(SKAR_CONTEXT_COMPLETE_REQUEST);
  assert.match(contextReply, /complete|saved/i);
  const contextCompletionRequestId = requestId;
  if (fixture.trace.contextFollowupMatched) {
    assert.equal(fixture.trace.contextFollowupRequests, 2,
      "A still-missing local task uses one provider search and one receipt-grounded completion proposal.");
    assert.equal(fixture.trace.contextTaskId, providerOnlyTask.id,
      "Online completion uses the ID returned by the authenticated search tool, not a fabricated identifier.");
    const contextWorkflow = await db.assistantWorkflow.findUniqueOrThrow({
      where: { userId_requestId: { userId: user.id, requestId: contextCompletionRequestId } },
      include: { steps: true },
    });
    const boundPlanEvent = await db.assistantWorkflowEvent.findFirstOrThrow({
      where: { workflowId: contextWorkflow.id, code: "workflow_plan_validated" },
      orderBy: { createdAt: "desc" },
    });
    const boundPlan = boundPlanEvent.detailsJson.plan;
    assert.ok(contextWorkflow.steps.some(item => item.capabilityId === "tasks.search"),
      "The initial read-only resolution remains in the workflow step ledger.");
    assert.ok(contextWorkflow.steps.some(item => item.capabilityId === "tasks.complete"),
      "The resolved completion is recorded as its own workflow step.");
    assert.ok(boundPlan.steps.some(item => item.capabilityId === "tasks.complete"));
    assert.ok(!boundPlan.steps.some(item => item.capabilityId === "tasks.search"),
      "The final immutable plan binds the action without treating the preceding read-only round as a conflicting plan.");
  } else {
    assert.equal(fixture.trace.contextFollowupRequests, 0,
      "If incremental sync refreshed the local cache first, the complete follow-up remains on the deterministic offline path.");
    assert.match(contextReply, /queued to sync|saved on this device/i,
      "A cache-refreshed offline completion is disclosed as queued, not as a server-committed provider action.");
    assert.equal(fixture.trace.contextTaskId, null);
  }
  const contextTaskDeadline = Date.now() + 15_000;
  let contextTask;
  while (Date.now() < contextTaskDeadline) {
    contextTask = await db.task.findUnique({ where: { id: providerOnlyTask.id }, select: { isCompleted: true } });
    if (contextTask?.isCompleted) break;
    await delay(250);
  }
  assert.equal(contextTask?.isCompleted, true, "The contextual completion is persisted on the searched server task.");
  browserControlChecks.push(fixture.trace.contextFollowupMatched
    ? "provider task search → cache-missing conversational reference → online re-resolution; PostgreSQL state verified"
    : "provider task search → incremental sync refresh → offline queued completion; PostgreSQL state verified");

  // Denied speech permission is visible, actionable, and never submitted.
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await page.evaluate(() => {
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, writable: true, value: class {
      start() { queueMicrotask(() => this.onerror?.({ error: "not-allowed" })); }
      stop() {}
    } });
  });
  const chatPostsBeforeDeniedMic = assistantChatPosts;
  await page.locator('[title="Speak"]').click();
  await page.getByText(/microphone access is blocked/i).waitFor();
  assert.equal(assistantChatPosts, chatPostsBeforeDeniedMic, "A denied microphone request never reaches chat.");

  // The user-owned acoustic test stays manual. This synthetic final result
  // verifies that the dock renders and submits a simple recognized read.
  await page.evaluate(() => {
    let delivered = false;
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, writable: true, value: class {
      start() {
        if (delivered) {
          queueMicrotask(() => this.onerror?.({ error: "no-speech" }));
          return;
        }
        delivered = true;
        queueMicrotask(() => this.onresult?.({ results: [[{ transcript: "Show my tasks", confidence: 0.98, isFinal: true }]] }));
      }
      stop() {}
    } });
  });
  const spokenUsers = page.locator(".field-assistant-messages .mobile-chat-user");
  const spokenReplies = page.locator(".field-assistant-messages .mobile-chat-reply");
  const usersBeforeSyntheticRead = await spokenUsers.count();
  const repliesBeforeSyntheticRead = await spokenReplies.count();
  const postsBeforeSyntheticRead = assistantChatPosts;
  await page.locator('[title="Speak"]').click();
  try {
    await page.waitForFunction(({ users, replies }) =>
      document.querySelectorAll(".field-assistant-messages .mobile-chat-user").length > users &&
      document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > replies,
    { users: usersBeforeSyntheticRead, replies: repliesBeforeSyntheticRead });
  } catch (error) {
    console.error("Synthetic speech handoff snapshot", JSON.stringify({
      micTitle: await page.locator('[title="Speak"], [title="Stop listening"]').first().getAttribute("title"),
      draft: await page.getByLabel("Assistant command").inputValue(),
      userMessages: await spokenUsers.count(),
      assistantMessages: await spokenReplies.allInnerTexts(),
      chatPosts: assistantChatPosts - postsBeforeSyntheticRead,
    }));
    throw error;
  }
  assert.match(await spokenUsers.last().innerText(), /Show my tasks/,
    "The recognized final transcript is added to the visible conversation.");
  const simpleSpeechReply = (await spokenReplies.last().innerText()).replace(/Copy assistant message Delete assistant message/g, "").trim();
  assert.ok(simpleSpeechReply.length > 0 && !/didn.t catch|listening turn had expired/i.test(simpleSpeechReply),
    `The simple synthetic speech read must receive a real assistant reply; got: ${simpleSpeechReply}`);
  assert.match(simpleSpeechReply, /You have \d+ open tasks|There.s one open task/i);
  assert.ok(simpleSpeechReply.includes(targetTitle), "The local reply includes a task from the authenticated account's synced cache.");
  assert.equal(assistantChatPosts, postsBeforeSyntheticRead,
    "A fully understood simple task-list read stays on the local path without a provider request.");
  browserControlChecks.push("synthetic final speech transcript → visible user message and local task-list reply; no provider call");
  const postsBeforeTaskSummary = assistantChatPosts;
  const ambiguousSummary = await askOffline("How many open teams I have and give their titles only");
  assert.match(ambiguousSummary, /Do you mean open tasks, or your Fams/i);
  assert.equal(assistantChatPosts, postsBeforeTaskSummary,
    "Ambiguous inventory requests clarify locally without calling AI.");
  const taskSummary = await askOffline("How many open tasks do I have and give their titles only");
  const expectedOpenTasks = await db.task.findMany({ where: { userId: user.id, isCompleted: false, isSkipped: false }, select: { title: true } });
  assert.ok(taskSummary.startsWith(`Found ${expectedOpenTasks.length} open ${expectedOpenTasks.length === 1 ? "task" : "tasks"}.`),
    "The read-only count is grounded in the disposable account's persisted task state.");
  for (const task of expectedOpenTasks) assert.ok(taskSummary.includes(task.title), `The titles-only list includes persisted task: ${task.title}`);
  assert.doesNotMatch(taskSummary, /Tier [SABC]|· Backlog|· Habit/,
    "The explicit titles-only request does not leak extra task fields.");
  assert.equal(assistantChatPosts, postsBeforeTaskSummary, "The task summary is deterministic and available with online AI disabled.");
  browserControlChecks.push("speech-transcribed task count and titles-only query; local account snapshot, no provider call");
  await page.evaluate(() => { delete window.SpeechRecognition; });

  // This simple command is deliberately handled offline by the local device path.
  await compose("Play music");
  await send();
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page.getByRole("button", { name: "Pause music" }).waitFor();

  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  await page.evaluate(transcript => {
    let delivered = false;
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, writable: true, value: class {
      start() {
        if (delivered) { queueMicrotask(() => this.onerror?.({ error: "no-speech" })); return; }
        delivered = true;
        queueMicrotask(() => this.onresult?.({ results: [[{ transcript, confidence: 0.98, isFinal: true }]] }));
      }
      stop() {}
    } });
  }, SKAR_DEVICE_REQUEST);
  const chatResponsePromise = page.waitForResponse(item => item.url().endsWith("/api/assistant/chat") && item.request().method() === "POST", { timeout: 90_000 });
  await page.locator('[title="Speak"]').click();
  const fixtureAddress = fixture.server.address();
  const fixtureTraceURL = `http://127.0.0.1:${fixtureAddress.port}/trace`;
  const fixtureDeadline = Date.now() + 90_000;
  while (!fixture.trace.requestMatched && Date.now() < fixtureDeadline) await delay(100);
  assert.ok(fixture.trace.requestMatched, "The request-specific fixture received the browser chat request.");
  assert.equal(voiceChatMessage, SKAR_DEVICE_REQUEST, "The synthetic speech transcript reached the existing chat route unchanged.");
  const proposedTrace = await (await fetch(fixtureTraceURL)).json();
  assert.deepEqual(proposedTrace.proposedPlan, SKAR_DEVICE_PLAN, "The fixture exposes the exact plan before its response is released.");
  const matchedChatRequestId = requestId;
  assert.ok(matchedChatRequestId, "The visible chat request carries the workflow idempotency key.");
  const beforeRelease = await db.assistantWorkflow.findUnique({ where: { userId_requestId: { userId: user.id, requestId: matchedChatRequestId } },
    include: { steps: true } });
  assert.ok(beforeRelease, "The authenticated chat route created the scoped workflow before provider completion.");
  assert.equal(beforeRelease.steps.length, 0, "No plan step was dispatched before the held proposal was released.");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: targetTitle } })).tier, "S");
  assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, workflowId: beforeRelease.id,
    toolName: { in: ["update_task", "delete_task", "create_task"] } } }), 0, "The unapproved fixture proposal cannot mutate tasks.");

  fixture.releasePlan();
  const chatResponse = await chatResponsePromise;
  await chatResponse.finished();
  chatPayload = await chatResponse.json();
  assert.deepEqual(fixture.trace.proposedPlan, SKAR_DEVICE_PLAN, "The provider boundary emitted the expected typed plan.");
  assert.equal(chatResponse.status(), 200, "The real authenticated chat route accepted the fixture response.");
  assert.ok(["WAITING_DEVICE", "COMMITTED", "COMPLETED"].includes(chatPayload.workflowStatus),
    `Unexpected route workflow status: ${chatPayload.workflowStatus}`);

  await page.getByText(/requested device actions were confirmed/i).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  const focusStage = page.locator('[data-focus-state="running"]');
  await focusStage.waitFor({ timeout: 15_000 });
  const focusVisibleText = await focusStage.innerText();
  assert.match(focusVisibleText, new RegExp(targetTitle));
  assert.match(focusVisibleText, /2[45]:\d{2}/, "The visible browser timer shows the requested Focus duration.");
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Play music" }).count(), 1,
    "The mounted browser audio controller reflects the confirmed paused state.");

  const workflow = await db.assistantWorkflow.findUniqueOrThrow({ where: { userId_requestId: { userId: user.id, requestId } },
    include: { steps: { orderBy: { ordinal: "asc" } } } });
  assert.equal(workflow.status, "COMMITTED");
  assert.deepEqual(workflow.steps.map(step => [step.capabilityId, step.state]), [
    ["tasks.priority.resolve", "COMPLETED"], ["focus.start", "COMPLETED"], ["audio.music.control", "COMPLETED"],
  ]);
  const deviceReceipts = await db.assistantActionLog.findMany({ where: { userId: user.id, workflowId: workflow.id,
    toolName: { startsWith: "assistant_device_" } }, orderBy: { createdAt: "asc" }, select: { toolName: true, argsJson: true, resultJson: true } });
  assert.equal(deviceReceipts.length, 2);
  const focusReceipt = deviceReceipts.find(item => item.toolName === "assistant_device_focus.start");
  const musicReceipt = deviceReceipts.find(item => item.toolName === "assistant_device_audio.music.control");
  assert.ok(focusReceipt && musicReceipt, "Both existing browser handlers produced durable device receipts.");
  assert.equal(focusReceipt.resultJson.state.state, "running");
  assert.equal(focusReceipt.resultJson.state.durationSeconds, 1500);
  assert.equal(focusReceipt.resultJson.state.taskTitle, targetTitle);
  assert.equal(focusReceipt.resultJson.state.taskId, (await db.task.findFirstOrThrow({ where: { userId: user.id, title: targetTitle } })).id);
  assert.equal(musicReceipt.resultJson.state.playing, false);
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: targetTitle } })).tier, "S");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: lowerTitle } })).tier, "C");
  assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, workflowId: workflow.id,
    toolName: { in: ["update_task", "delete_task", "create_task"] } } }), 0);

  const backlogReply = await askOffline("Show my backlog");
  assert.match(backlogReply, new RegExp(lowerTitle));
  const localCompletionReply = await askOffline(`Mark ${lowerTitle} done`);
  assert.match(localCompletionReply, /completion|complete|queued to sync/i);
  const changeFollowUpReply = await askOffline("What exactly did you change in your previous response?");
  assert.ok(changeFollowUpReply.includes(localCompletionReply),
    "The follow-up refers to the latest local task result rather than the older provider workflow.");
  const completionDeadline = Date.now() + 15_000;
  let completedTask;
  while (Date.now() < completionDeadline) {
    completedTask = await db.task.findFirst({ where: { userId: user.id, title: lowerTitle }, select: { isCompleted: true } });
    if (completedTask?.isCompleted) break;
    await delay(250);
  }
  assert.equal(completedTask?.isCompleted, true, "The local chat action is reflected in the isolated server task state.");
  browserControlChecks.push("local task completion and latest-turn follow-up; PostgreSQL state verified");

  const postsBeforeFuzzyRequest = assistantChatPosts;
  const fuzzyRequestReply = await askOffline("Mak my software engineering task done");
  assert.match(fuzzyRequestReply, /Did you mean “Software Engineering Lab”\?/,
    "A speech-typo action verb and natural-language description retrieve a safe task choice instead of requiring the exact title.");
  assert.equal(assistantChatPosts, postsBeforeFuzzyRequest,
    "The corrected local action is resolved safely without requiring online AI.");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: fuzzyTitle }, select: { isCompleted: true } })).isCompleted,
    false, "The fuzzy match remains a proposal until the user chooses it.");
  const beforeChoice = await page.locator(".field-assistant-messages .mobile-chat-reply").count();
  await page.getByRole("button", { name: /Software Engineering Lab/ }).click();
  await page.waitForFunction(previous => document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > previous, beforeChoice);
  const chosenReply = (await page.locator(".field-assistant-messages .mobile-chat-reply").last().innerText())
    .replace(/Copy assistant message Delete assistant message/g, "").trim();
  assert.match(chosenReply, /Logged one completion/i);
  const fuzzyDeadline = Date.now() + 15_000;
  let fuzzyCompletion;
  while (Date.now() < fuzzyDeadline) {
    fuzzyCompletion = await db.task.findFirst({ where: { userId: user.id, title: fuzzyTitle }, select: { isCompleted: true } });
    if (fuzzyCompletion?.isCompleted) break;
    await delay(250);
  }
  assert.equal(fuzzyCompletion?.isCompleted, true, "Only the explicitly selected fuzzy match is completed and persisted.");
  browserControlChecks.push("speech-typo task action clarification and explicit selection; PostgreSQL state verified");

  const metadataResponsePromise = page.waitForResponse(item => item.url().endsWith("/api/assistant/chat") && item.request().method() === "POST" &&
    item.request().postDataJSON()?.message === SKAR_METADATA_REQUEST, { timeout: 60_000 });
  const metadataReplyCount = await page.locator(".field-assistant-messages .mobile-chat-reply").count();
  await compose(SKAR_METADATA_REQUEST);
  await send();
  const metadataResponse = await metadataResponsePromise;
  await metadataResponse.finished();
  assert.equal(metadataResponse.status(), 200, "An unresolved compound cache match reaches the authenticated online chat route.");
  await page.waitForFunction(previous => document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > previous, metadataReplyCount);
  const metadataReply = (await page.locator(".field-assistant-messages .mobile-chat-reply").last().innerText())
    .replace(/Copy assistant message Delete assistant message/g, "").trim();
  assert.match(metadataReply, /haven.t changed anything/i);
  assert.equal(fixture.trace.metadataRequestMatched, true, "The request-specific synthetic provider received the cache-miss compound request.");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: compilerTitle } })).tier, "C",
    "The recognized priority clause is not partially applied while the second target requires resolution.");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: fuzzyTitle } })).title, fuzzyTitle,
    "The unresolved rename is not written before confirmation.");
  browserControlChecks.push("compound metadata cache miss reaches provider; no task mutation before confirmation");

  // Cancel an online request while the provider is still returning its
  // proposal. The UI must bind cancellation to this request and show the
  // persisted workflow outcome, not merely stop waiting in the browser.
  const repliesBeforeCancel = await page.locator(".field-assistant-messages .mobile-chat-reply").count();
  const cancellationChatPost = page.waitForRequest(request => request.url().endsWith("/api/assistant/chat") &&
    request.method() === "POST" && request.postDataJSON()?.message === SKAR_METADATA_REQUEST, { timeout: 60_000 });
  await compose(SKAR_METADATA_REQUEST);
  await send();
  const cancellationChatRequest = await cancellationChatPost;
  const cancellationRequestId = cancellationChatRequest.postDataJSON()?.requestId;
  assert.ok(cancellationRequestId, "The cancellable chat request has its own idempotency key.");
  const cancellationFixtureDeadline = Date.now() + 10_000;
  while (!fixture.trace.metadataHeld && Date.now() < cancellationFixtureDeadline) await delay(50);
  assert.equal(fixture.trace.metadataHeld, true,
    "The request-specific provider fixture holds its reply so the real UI cancellation control can run first.");
  const cancellationResponsePromise = page.waitForResponse(response => response.url().endsWith("/api/assistant/workflow/cancel") &&
    response.request().method() === "POST", { timeout: 15_000 });
  await page.getByRole("button", { name: "Cancel request" }).click();
  const cancellationResponse = await cancellationResponsePromise;
  assert.equal(cancellationResponse.status(), 200, "The authenticated browser action records workflow cancellation.");
  assert.equal((await cancellationResponse.json()).status, "CANCELLED");
  fixture.releaseMetadata();
  await page.waitForFunction(previous => document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > previous,
    repliesBeforeCancel, { timeout: 15_000 });
  const cancellationReply = (await page.locator(".field-assistant-messages .mobile-chat-reply").last().innerText())
    .replace(/Copy assistant message Delete assistant message/g, "").trim();
  assert.match(cancellationReply, /confirms it was cancelled/i,
    "The UI reports the saved cancellation outcome instead of implying only a local abort.");
  const cancelledWorkflow = await db.assistantWorkflow.findUniqueOrThrow({ where: { userId_requestId: {
    userId: user.id, requestId: cancellationRequestId,
  } }, include: { steps: true } });
  assert.equal(cancelledWorkflow.status, "CANCELLED");
  assert.equal(cancelledWorkflow.steps.length, 0, "A late provider reply cannot start steps after cancellation.");
  assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, workflowId: cancelledWorkflow.id } }), 0,
    "Cancellation before execution leaves no mutation receipt.");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: compilerTitle } })).tier, "C");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: fuzzyTitle } })).title, fuzzyTitle);
  browserControlChecks.push("real UI cancellation during a held provider reply; cancelled workflow and no-write state verified");

  let localReply = await askOffline("How much time is left on my focus session?");
  assert.match(localReply, /remaining/i);
  browserControlChecks.push("Focus remaining-time query");
  localReply = await askOffline("Pause my focus timer");
  assert.match(localReply, /Paused the focus timer/i);
  localReply = await askOffline("How much time is left on my focus session?");
  assert.match(localReply, /paused/i, "Status reflects the actual paused timer state.");
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.getByRole("button", { name: "Start focus", exact: true }).waitFor();
  browserControlChecks.push("Focus pause");
  localReply = await askOffline("Resume my focus timer");
  assert.match(localReply, /Resumed the focus timer/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.locator('[data-focus-state="running"]').waitFor();
  browserControlChecks.push("Focus resume");
  localReply = await askOffline("Add 1 minute to my focus timer");
  assert.match(localReply, /Extended the focus timer/i);
  localReply = await askOffline("How much time is left on my focus session?");
  assert.match(localReply, /25 minutes?/i, "The updated timer reports its adjusted remaining time.");
  browserControlChecks.push("Focus duration adjustment");
  localReply = await askOffline("Stop my focus timer");
  assert.match(localReply, /Stopped the focus timer/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.locator('[data-focus-state="ready"]').waitFor();
  browserControlChecks.push("Focus stop");

  localReply = await askOffline("Is music playing?");
  assert.match(localReply, /paused/i);
  localReply = await askOffline("Set music volume to 40 percent");
  assert.match(localReply, /40 percent/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  assert.equal(await page.locator('[aria-label="Focus audio"] input[aria-label="Music volume"]').inputValue(), "40");
  browserControlChecks.push("Music status and volume");
  localReply = await askOffline("Play music");
  assert.match(localReply, /Music is playing|Music is already playing/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page.getByRole("button", { name: "Pause music" }).waitFor();
  localReply = await askOffline("Next track");
  assert.match(localReply, /selected|track|music|playing/i);
  localReply = await askOffline("Previous track");
  assert.match(localReply, /selected|track|music|playing/i);
  localReply = await askOffline("Pause music");
  assert.match(localReply, /Paused the music|Music is already paused/i);
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Audio", exact: true }).click();
  await page.getByRole("button", { name: "Play music" }).waitFor();
  browserControlChecks.push("Music play, next, previous, and pause");

  const preferenceOne = "I prefer studying after 9 AM";
  const preferenceTwo = "I prefer studying after 8 AM";
  localReply = await askOffline(`Remember that ${preferenceOne}`);
  assert.match(localReply, /Saved that preference/i);
  let savedPreference = await db.assistantMemory.findFirstOrThrow({ where: { userId: user.id, kind: "preference" } });
  assert.equal(savedPreference.content, preferenceOne, "The conversational save is backed by a persisted preference row.");
  localReply = await askOffline("What do you remember about my preferences?");
  assert.match(localReply, new RegExp(preferenceOne));
  localReply = await askOffline(`Actually, change that preference to ${preferenceTwo}`);
  assert.match(localReply, /Updated that saved preference/i);
  savedPreference = await db.assistantMemory.findUniqueOrThrow({ where: { id: savedPreference.id } });
  assert.equal(savedPreference.content, preferenceTwo, "A contextual correction updates the exact previously surfaced row.");
  localReply = await askOffline("Forget that preference");
  assert.match(localReply, /Removed the saved preference/i);
  assert.equal(await db.assistantMemory.count({ where: { userId: user.id, kind: "preference" } }), 0,
    "Conversational removal deletes the persisted preference and reports the confirmed result.");
  browserControlChecks.push("conversational preference save/read/correction/removal; persisted row verified");

  await page.evaluate(() => {
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = event => ["karma:start-focus","karma:focus-authority-command"].includes(event.type) ? true : dispatch(event);
  });
  const postsBeforeMissingFocus = assistantChatPosts;
  try {
    localReply = await askOffline("Start a 15-minute Focus session");
    assert.match(localReply, /did not acknowledge starting the Focus timer/i);
    assert.match(localReply, /no new session was confirmed/i);
    assert.equal(assistantChatPosts, postsBeforeMissingFocus);
  } finally {
    await page.evaluate(() => { window.dispatchEvent = EventTarget.prototype.dispatchEvent.bind(window); });
  }
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.locator("[data-focus-state=ready]").waitFor();
  assert.equal(await page.locator("[data-focus-state=running]").count(), 0);
  browserControlChecks.push("Missing Focus acknowledgement; no provider call or running timer");
  await page.evaluate(() => {
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = event => event.type === "karma:audio-command" ? true : dispatch(event);
  });
  localReply = await askOffline("Pause music");
  assert.match(localReply, /couldn.t reach the audio controls/i);
  await page.evaluate(() => { window.dispatchEvent = EventTarget.prototype.dispatchEvent.bind(window); });
  browserControlChecks.push("Missing audio handler reports unavailable without claiming a pause");

  // A network failure is injected while the synthetic provider is available;
  // the authenticated chat entry point must disclose failure with no write.
  await page.route("**/api/assistant/chat", route => route.abort("failed"));
  const repliesBeforeNetworkFailure = await page.locator(".field-assistant-messages .mobile-chat-reply").count();
  const tierBeforeNetworkFailure = (await db.task.findFirstOrThrow({ where: { userId: user.id, title: compilerTitle } })).tier;
  await page.getByLabel("Assistant command").fill("Plan my afternoon around my priorities");
  await page.getByTitle("Send").click();
  await page.waitForFunction(previous => document.querySelectorAll(".field-assistant-messages .mobile-chat-reply").length > previous,
    repliesBeforeNetworkFailure);
  localReply = (await page.locator(".field-assistant-messages .mobile-chat-reply").last().innerText())
    .replace(/Copy assistant message Delete assistant message/g, "").trim();
  assert.match(localReply, /Could not reach online AI|Online AI needs an internet connection/i);
  await page.unroute("**/api/assistant/chat");
  assert.equal((await db.task.findFirstOrThrow({ where: { userId: user.id, title: compilerTitle } })).tier, tierBeforeNetworkFailure,
    "A failed provider request has no unverified task side effect.");
  browserControlChecks.push("provider network failure is disclosed; no task side effect");

  // An unsupported compound request with online AI disabled must be clarified
  // rather than partially applying whichever clause happened to parse first.
  syntheticConnectionEnabled = false;
  const disableOnline = await page.evaluate(async uid => {
    const response = await fetch("/api/assistant/connection", { method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Karma-Account": uid }, body: JSON.stringify({ enabled: false }) });
    return { status: response.status, data: await response.json() };
  }, user.id);
  assert.equal(disableOnline.status, 200);
  assert.equal(disableOnline.data.enabled, false);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForURL("**/dashboard");
  const postsBeforeOfflineCompound = assistantChatPosts;
  const taskCountBeforeOfflineCompound = await db.task.count({ where: { userId: user.id } });
  localReply = await askOffline("Create a reading habit and add buy a book to my backlog");
  assert.match(localReply, /which would help|what would you like|could you clarify|not sure/i,
    "Provider-disabled compound requests ask for clarification instead of claiming completion.");
  assert.equal(assistantChatPosts, postsBeforeOfflineCompound, "Provider-disabled requests do not call online chat.");
  assert.equal(await db.task.count({ where: { userId: user.id } }), taskCountBeforeOfflineCompound,
    "An unsupported offline compound request creates neither clause partially.");
  browserControlChecks.push("provider-disabled compound clarification; no request and no persisted mutation");

  // The app refuses online enablement when no account-level connection exists.
  const enableOnline = await page.evaluate(async uid => {
    const response = await fetch("/api/assistant/connection", { method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Karma-Account": uid }, body: JSON.stringify({ enabled: true }) });
    return { status: response.status, data: await response.json() };
  }, user.id);
  assert.equal(enableOnline.status, 409);
  assert.match(enableOnline.data.error, /Connect an OpenRouter API key/i);
  assert.equal((await db.assistantSettings.findUniqueOrThrow({ where: { userId: user.id } })).onlineEnabled, false);
  browserControlChecks.push("online AI remains disabled until an account-level provider connection exists");

  // Switch accounts in the same browser profile and confirm assistant reads
  // remain scoped to the authenticated account.
  await page.getByRole("button", { name: "Account and appearance" }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL("**/");
  await page.goto(`http://127.0.0.1:${appPort}/login`, { waitUntil: "domcontentloaded" });
  const accountSwitchLogin = await page.evaluate(async ([username, password]) => {
    const response = await fetch("/api/auth/credentials-login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }) });
    return { status: response.status };
  }, [otherUserName, otherPassword]);
  assert.equal(accountSwitchLogin.status, 200, "The second test account authenticates after sign-out in the same browser.");
  await page.goto(`http://127.0.0.1:${appPort}/dashboard`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Assistant", exact: true }).waitFor();
  localReply = await askOffline("Remember that I prefer a quiet workspace");
  assert.match(localReply, /memory is off.*didn.t save/i);
  assert.equal(await db.assistantMemory.count({ where: { userId: otherUser.id } }), 0,
    "Memory-disabled account receives no durable preference writes.");
  localReply = await askOffline("What do you remember about my preferences?");
  assert.match(localReply, /quiet workspace/i, "The preference remains available in short-term conversation context.");
  localReply = await askOffline("Actually, change that preference to I prefer a calm workspace");
  assert.match(localReply, /this conversation only/i);
  localReply = await askOffline("What do you remember about my preferences?");
  assert.match(localReply, /calm workspace/i);
  assert.doesNotMatch(localReply, /quiet workspace/i);
  localReply = await askOffline("Forget that preference");
  assert.match(localReply, /this conversation only/i);
  assert.equal(await db.assistantMemory.count({ where: { userId: otherUser.id } }), 0,
    "Short-term correction and removal never create durable memory while consent is disabled.");
  await askOffline("Remember that I prefer a quiet workspace");
  await page.getByRole("button", { name: "New", exact: true }).click();
  localReply = await askOffline("What do you remember about my preferences?");
  assert.match(localReply, /no matching preference in this conversation/i,
    "Starting a new assistant session clears the prior session's ephemeral preferences.");
  assert.equal(await db.assistantMemory.count({ where: { userId: otherUser.id } }), 0);
  browserControlChecks.push("memory-disabled ephemeral preference lifecycle; correction/removal and new-session expiry, no durable row");
  localReply = await askOffline("Show my backlog");
  assert.match(localReply, new RegExp(accountBTitle));
  assert.doesNotMatch(localReply, new RegExp(accountATitle), "Account B cannot read Account A task data through Skar.");
  assert.equal(await db.task.count({ where: { userId: otherUser.id, title: accountATitle } }), 0);
  browserControlChecks.push("same-browser account switch; assistant backlog remains account-scoped");

  assert.equal(fixture.trace.requests, fixture.trace.contextFollowupMatched ? 7 : 5,
    "The fixture covers the device plan, contextual search, two metadata clarifications (one cancelled), plus two follow-up calls only when a cache miss reaches the provider. Committed mutations end with their verified receipt instead of another narration round.");
  assert.equal(fixture.trace.postMutationNarrationRequests, 0,
    "A committed contextual completion must not trigger another model narration request.");

  const sanitizedTrace = {
    runDate: new Date().toISOString(),
    environment: { app: "temporary local Next.js worktree", database: databaseUrl.pathname.slice(1),
      provider: "request-specific synthetic fixture", browser: "headless Chromium",
      connectionIndicator: "Playwright supplied synthetic connected/enabled state; authenticated chat API used the local fixture endpoint" },
    voiceEntry: { mode: "synthetic browser SpeechRecognition transcript", transcriptReachedChatRoute: voiceChatMessage === SKAR_DEVICE_REQUEST, confidence: 0.98 },
    request: SKAR_DEVICE_REQUEST,
    providerTaskFollowUp: { searchMatched: fixture.trace.contextSearchMatched, followupMatched: fixture.trace.contextFollowupMatched,
      followupPath: fixture.trace.contextFollowupMatched ? "provider re-resolution after cache miss" : "local completion after incremental sync",
      taskIdResolvedFromSearch: fixture.trace.contextTaskId === providerOnlyTask?.id, taskCompleted: contextTask?.isCompleted === true },
    proposedPlan: fixture.trace.proposedPlan,
    preExecution: { planSteps: beforeRelease.steps.length, targetTier: "S", taskMutationReceipts: 0 },
    browserEffects: { focus: "running", durationSeconds: 1500, linkedTaskTitle: targetTitle, music: "paused" },
    workflow: { status: workflow.status, steps: workflow.steps.map(step => ({ capabilityId: step.capabilityId, state: step.state })) },
    durableReceipts: deviceReceipts.map(item => {
      const state = { ...item.resultJson.state };
      delete state.taskId;
      delete state.asset;
      return { capability: item.toolName.replace("assistant_device_", ""), state, appliedSeconds: item.resultJson.appliedSeconds };
    }),
    browserControlChecks,
    workflowCancellation: { status: cancelledWorkflow.status, persistedSteps: cancelledWorkflow.steps.length,
      mutationReceipts: 0, requestSpecific: true },
    provider: "synthetic fixture; no live model call",
    hardware: "Android not exercised",
  };
  fs.writeFileSync(path.join(root, "docs/skar/DEVICE_BROWSER_ACCEPTANCE_TRACE.json"), `${JSON.stringify(sanitizedTrace, null, 2)}\n`);
  acceptancePassed = true;
  process.stdout.write("PASS browser acceptance: synthetic transcript, authenticated chat, workflow cancellation, browser Focus/music effects and durable receipts verified. No Android hardware.\n");
} finally {
  fixture?.releaseMetadata?.();
  fixture?.releasePlan?.();
  if (!acceptancePassed) {
    const log = `${browserErrors.join("\n")}\n${appOutput.slice(-5000)}`.trim();
    if (log) process.stderr.write(`Temporary acceptance diagnostics (secrets redacted):\n${log.replace(/postgres(?:ql)?:\/\/[^\s'"`]*/gi, "postgresql://[redacted]")}\n`);
  }
  await browser?.close().catch(() => {});
  if (app && app.exitCode === null) {
    app.kill("SIGTERM");
    await Promise.race([new Promise(resolve => app.once("exit", resolve)), delay(5_000)]);
    if (app.exitCode === null) app.kill("SIGKILL");
  }
  if (fixture?.server.listening) await new Promise(resolve => fixture.server.close(resolve));
  if (otherUser?.id) await db.user.delete({ where: { id: otherUser.id } }).catch(() => {});
  if (user?.id) await db.user.delete({ where: { id: user.id } }).catch(() => {});
  await db.$disconnect().catch(() => {});
  if (tempDir) {
    execFileSync("git", ["worktree", "remove", "--force", tempDir], { cwd: root, stdio: "ignore" });
  }
}
