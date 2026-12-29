// Run against a disposable Next server and a migrated local karma_test database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { build } from "esbuild";
import { Pool } from "pg";

const url = new URL(process.env.KARMA_TEST_ORIGIN);
const database = new URL(process.env.KARMA_TEST_DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) &&
  ["/karma_test", "/karma_test_sync", "/karma_test_sync_final", "/karma_test_sync_kinds_final",
    "/karma_test_sync_kinds_acceptance"].includes(database.pathname),
  "Browser sync integration requires the explicitly named disposable local karma_test database");
const pool = new Pool({ connectionString: database.href });
const script = await build({ stdin: { contents: `
  import * as api from "./src/app/dashboard/components/taskApi";
  import * as sync from "./src/lib/offline/syncEngine";
  import * as db from "./src/lib/offline/db";
  Object.assign(window, {api, sync, db});`, resolveDir: process.cwd() },
  define: { "process.env.NEXT_PUBLIC_OFFLINE_WARNING_MINUTES": "undefined" },
  bundle: true, write: false, platform: "browser" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium" });
const web = await browser.newContext({ baseURL: url.origin });
const phone = await browser.newContext({ baseURL: url.origin });
const otherAccount = await browser.newContext({ baseURL: url.origin });
const username = "qa" + randomUUID().replaceAll("-", "").slice(0, 12);
const password = randomUUID() + "1aZ!";
const pullSamples = [];
const assistantHealthProtocol = {
  assistantBackgroundTextProtocol: "background-text-v1",
  assistantChatRetention: "all-v1",
  assistantBackgroundCompletionProtocol: "completion-plan-v1",
  assistantBackgroundActionProtocol: "action-plan-v1",
};
async function samplePull(response, startedAt) {
  const body = await response.body();
  pullSamples.push({ durationMs: performance.now() - startedAt, bytes: body.byteLength });
  return JSON.parse(body.toString("utf8"));
}
try {
  const readiness = await web.request.get("/api/mobile/health");
  assert.equal(readiness.status(), 200);
  assert.deepEqual(await readiness.json(), { status: "ready", ...assistantHealthProtocol });
  // Simulate an incomplete change-feed migration in this disposable database.
  await pool.query('ALTER TABLE "Task" DISABLE TRIGGER karma_task_changed');
  try {
    const incomplete = await web.request.get("/api/mobile/health");
    assert.equal(incomplete.status(), 503);
    assert.deepEqual(await incomplete.json(), { status: "schema_pending", ...assistantHealthProtocol });
  } finally {
    await pool.query('ALTER TABLE "Task" ENABLE TRIGGER karma_task_changed');
  }
  const signup = await web.request.post("/api/auth/signup", { data: { username, password } });
  assert.equal(signup.status(), 200);
  const login = await phone.request.post("/api/auth/credentials-login", { data: { username, password } });
  assert.equal(login.status(), 200);
  const { userId } = await login.json();
  const verifier = randomBytes(32).toString("base64url");
  const headers = { "X-Karma-Account": userId };
  const beforeConsent = await (await web.request.get("/api/assistant/sessions", { headers })).json();
  const sessionSync = await web.request.patch("/api/assistant/sessions", { headers, data: { enabled: true, consentVersion: beforeConsent.consentVersion } });
  assert.equal(sessionSync.status(), 200);
  const consent = await sessionSync.json();
  assert.equal(consent.enabled, true);
  assert.equal(consent.deletedRemoteChats, false);
  const consentVersion = consent.consentVersion;
  const savedSessionId = randomUUID();
  const firstSessionTime = Date.now();
  const firstSession = { id: savedSessionId, starred: false, updatedAt: new Date(firstSessionTime).toISOString(),
    messages: [{ role: "user", text: "Remember my current plan" }] };
  assert.equal((await web.request.put("/api/assistant/sessions", { headers, data: { sessions: [firstSession], baseRevisions: {}, consentVersion } })).status(), 200);
  const phoneSession = await phone.request.get("/api/assistant/sessions", { headers });
  assert.equal(phoneSession.status(), 200);
  const phoneSnapshot = await phoneSession.json();
  assert.equal(phoneSnapshot.sessions[0].messages[0].text, "Remember my current plan");
  const phoneUpdatedSession = { ...firstSession, updatedAt: new Date(firstSessionTime + 1000).toISOString(),
    messages: [...firstSession.messages, { role: "assistant", text: "I have it in this synced chat." }] };
  assert.equal((await phone.request.put("/api/assistant/sessions", { headers, data: { sessions: [phoneUpdatedSession], baseRevisions: phoneSnapshot.revisions, consentVersion } })).status(), 200);
  const webSession = await web.request.get("/api/assistant/sessions", { headers });
  const webSnapshot = await webSession.json();
  assert.equal(webSnapshot.sessions[0].messages.at(-1).text, "I have it in this synced chat.");
  const sessionJournal = await pool.query('SELECT count(*)::int AS count FROM "SyncChange" WHERE "userId"=$1 AND "entityType"=\'AssistantSession\' AND "entityId"=$2',
    [userId, savedSessionId]);
  assert.ok(sessionJournal.rows[0].count >= 2, "cross-device assistant session writes must enter the shared journal");
  const realtimeConfig = await web.request.get("/api/sync/realtime-token", { headers });
  assert.equal(realtimeConfig.status(), 200);
  assert.deepEqual(await realtimeConfig.json(), { enabled: false });
  let startedAt = performance.now();
  const firstSharedPull = await web.request.get("/api/sync/pull?after=0&sharedAfter=0&sharedBootstrap=1", { headers });
  assert.equal(firstSharedPull.status(), 200);
  const sharedState = await samplePull(firstSharedPull, startedAt);
  assert.ok(BigInt(sharedState.sharedCursor) > 0n);
  assert.equal(sharedState.sharedChanged, true);
  assert.deepEqual(sharedState.sharedKinds, ["*"]);
  assert.equal(sharedState.sharedSnapshotIncluded, true);
  const settledPullUrl = `/api/sync/pull?after=0&sharedAfter=${sharedState.sharedCursor}`;
  startedAt = performance.now();
  const settledSharedPull = await web.request.get(settledPullUrl, { headers });
  const settledSharedState = await samplePull(settledSharedPull, startedAt);
  assert.equal(settledSharedState.sharedChanged, false);
  assert.deepEqual(settledSharedState.sharedKinds, []);
  assert.equal(settledSharedState.sharedSnapshotIncluded, false);
  for (let sample = 0; sample < 20; sample++) {
    startedAt = performance.now();
    const response = await web.request.get(settledPullUrl, { headers });
    assert.equal(response.status(), 200);
    assert.equal((await samplePull(response, startedAt)).sharedSnapshotIncluded, false);
  }
  const secondSignup = await otherAccount.request.post("/api/auth/signup", { data: { username: username + "b", password } });
  assert.equal(secondSignup.status(), 200);
  const secondLogin = await otherAccount.request.post("/api/auth/credentials-login", { data: { username: username + "b", password } });
  assert.equal(secondLogin.status(), 200);
  const secondUserId = (await secondLogin.json()).userId;
  assert.notEqual(secondUserId, userId);
  const journalOwners = await pool.query('SELECT DISTINCT "userId" FROM "SyncChange" WHERE "userId" = ANY($1::text[])', [[userId, secondUserId]]);
  assert.deepEqual(new Set(journalOwners.rows.map(row => row.userId)), new Set([userId, secondUserId]));
  const secondHeaders = { "X-Karma-Account": secondUserId };
  const crossAccountRealtimeToken = await otherAccount.request.get("/api/sync/realtime-token", {
    headers: { "X-Karma-Account": userId },
  });
  assert.equal(crossAccountRealtimeToken.status(), 403, "a signed-in account cannot request another account's Realtime identity");
  const otherSharedPull = await otherAccount.request.get("/api/sync/pull?after=0&sharedAfter=0", { headers: secondHeaders });
  assert.equal((await otherSharedPull.json()).sharedChanged, true);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const finish = await web.request.get(`/mobile-auth/finish?challenge=${challenge}`);
  assert.equal(finish.status(), 200);
  const code = (await finish.text()).match(/href="com\.karma\.app:\/\/auth\?code=([A-Za-z0-9_-]{43})/)[1];
  const exchange = await phone.request.post("/api/auth/mobile-exchange", { data: { code, verifier } });
  assert.equal(exchange.status(), 200);
  assert.equal((await exchange.json()).userId, userId);
  assert.equal((await phone.request.post("/api/auth/mobile-exchange", { data: { code, verifier } })).status(), 401);
  const connectionPath = "/api/assistant/connection";
  assert.equal((await web.request.get(connectionPath)).status(), 403);
  assert.deepEqual(await (await web.request.get(connectionPath, { headers })).json(), { connected: false, model: null, enabled: false, v2PlannerEnabled: false });
  assert.equal((await web.request.put(connectionPath, { headers, data: { model: "paid-model" } })).status(), 400);
  const create = await web.request.post("/api/tasks/create", { data: {
    title: "Release gate", type: "DAILY", tier: "A", frequency: 2, scheduledDate: new Date().toISOString(),
  } });
  assert.equal(create.status(), 200);
  const id = (await create.json()).task.id;
  const taskAndProgressPull = await web.request.get(`/api/sync/pull?after=0&sharedAfter=${settledSharedState.sharedCursor}`, { headers });
  assert.equal(taskAndProgressPull.status(), 200);
  const taskAndProgressDelta = await taskAndProgressPull.json();
  assert.ok(taskAndProgressDelta.sharedKinds.includes("Task"));
  assert.ok(taskAndProgressDelta.sharedKinds.includes("DayLog"));
  assert.equal(taskAndProgressDelta.sharedSnapshotIncluded, true);
  assert.equal(taskAndProgressDelta.famMemberships, null, "task progress should not reload Fam records");
  assert.ok(Array.isArray(taskAndProgressDelta.dayLogs));
  assert.equal((await web.request.patch("/api/tasks/update", { data: { taskId: id, title: "Release gate" } })).status(), 200);
  const taskOnlyPull = await web.request.get(`/api/sync/pull?after=0&sharedAfter=${taskAndProgressDelta.sharedCursor}`, { headers });
  const taskOnlyDelta = await taskOnlyPull.json();
  assert.ok(taskOnlyDelta.sharedKinds.includes("Task"));
  assert.deepEqual(taskOnlyDelta.sharedKinds, ["Task"]);
  assert.equal(taskOnlyDelta.sharedSnapshotIncluded, false);
  const dashboard = await web.newPage();
  await dashboard.goto("/dashboard");
  const webRow = dashboard.locator(`[data-task-id="${id}"]`).filter({ visible: true });
  await webRow.getByText("0/2", { exact: true }).waitFor();
  await phone.route("**/test-client", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  const page = await phone.newPage();
  async function openClient() {
    await page.goto("/test-client");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate(uid => api.setActiveOfflineUserId(uid), userId);
  }
  await openClient();
  const sync = () => page.evaluate(uid => window.sync.synchronizeNow(uid), userId);
  const snapshot = () => page.evaluate(uid => window.sync.getOfflineSnapshot(uid), userId);
  await sync();
  assert.equal((await snapshot()).tasks[0].id, id);
  assert.deepEqual(await page.evaluate(async uid => (await db.getMeta(uid, "famPreviewV1")).names, userId), []);
  assert.equal(await page.evaluate(uid => db.getMeta(uid + "-other", "famPreviewV1"), userId), null);
  await phone.setOffline(true);
  await page.evaluate(id => api.completeTask({ taskId: id }), id);
  await openClient();
  assert.equal((await snapshot()).tasks[0].completedFrequency, 1);
  assert.equal((await snapshot()).tasks[0]._pendingLocal, true);
  await phone.setOffline(false);
  const mutationIds = [];
  await phone.route("**/api/sync/push", async route => {
    mutationIds.push(route.request().postDataJSON().mutations[0].clientMutationId);
    if (mutationIds.length > 1) return route.continue();
    const committed = await route.fetch();
    assert.equal((await committed.json()).results[0].status, "APPLIED");
    await route.abort("failed");
  });
  await assert.rejects(sync());
  assert.equal((await snapshot()).tasks[0]._pendingLocal, true);
  const waitUntil = await page.evaluate(async uid => (await db.getOutbox(uid))[0].nextRetryAt, userId);
  assert.ok(waitUntil > Date.now());
  await new Promise(resolve => setTimeout(resolve, waitUntil - Date.now() + 20));
  await sync();
  assert.equal(mutationIds.length, 2);
  assert.equal(mutationIds[0], mutationIds[1]);
  await phone.unroute("**/api/sync/push");
  const completionPull = await web.request.get(`/api/sync/pull?after=0&sharedAfter=${taskOnlyDelta.sharedCursor}`, { headers });
  const completionDelta = await completionPull.json();
  assert.equal(completionPull.status(), 200);
  assert.ok(completionDelta.sharedKinds.includes("TaskReward"));
  const rewardRows = await pool.query('SELECT count(*)::int AS count FROM "TaskReward" WHERE "taskId"=$1', [id]);
  assert.equal(rewardRows.rows[0].count, 1, "the completion should persist one authoritative reward row");
  const rewardChanges = await pool.query('SELECT count(*)::int AS count FROM "SyncChange" WHERE "userId"=$1 AND "entityType"=\'TaskReward\' AND "entityId" IN (SELECT id::text FROM "TaskReward" WHERE "taskId"=$2)',
    [userId, id]);
  assert.equal(rewardChanges.rows[0].count, 1, "the reward row should produce a scoped sync journal entry");
  const authoritative = await (await web.request.get("/api/sync/pull", { headers })).json();
  assert.equal(authoritative.tasks[0].completedFrequency, 1);
  assert.equal(authoritative.user.xp, 30);
  assert.equal(authoritative.user.coins, 3);
  assert.equal(authoritative.user.streakDays, 1);
  assert.equal(authoritative.dayLogs[0].tasksDone, 0);
  assert.equal(authoritative.dayLogs[0].totalXP, 30);
  assert.deepEqual((await snapshot()).tasks[0], authoritative.tasks[0]);
  await dashboard.getByRole("button", { name: "Synced", exact: true }).click();
  await dashboard.getByRole("button", { name: "Sync now", exact: true }).click();
  await webRow.getByText("1/2", { exact: true }).waitFor();
  const xpToday = dashboard.getByText("XP TODAY", { exact: true }).locator("..");
  await dashboard.locator(".field-dash-metrics").getByText("+30", { exact: true }).waitFor();
  assert.match(await xpToday.textContent(), /XP TODAY\+30$/);
  await dashboard.setViewportSize({ width: 360, height: 740 });
  const navigation = dashboard.getByRole("navigation", { name: "Karma tabs" });
  await navigation.getByRole("button", { name: "Tasks", exact: true }).click();
  await dashboard.getByRole("region", { name: "Tasks", exact: true }).waitFor();
  assert.equal(await navigation.locator('button[aria-current="page"]').count(), 1);
  assert.equal(await dashboard.evaluate(() => window.scrollY), 0);
  const appearance = dashboard.getByRole("button", { name: "Account and appearance" });
  await appearance.click();
  await dashboard.getByRole("button", { name: "Themes and appearance", exact: true }).click();
  assert.equal(await dashboard.locator(".theme-choice").count(), 21);
  await dashboard.getByRole("button", { name: "Midnight Blue, dark theme" }).click();
  assert.equal(await dashboard.locator("html").getAttribute("data-skin"), "midnight-blue-01");
  assert.equal(await dashboard.locator("html").getAttribute("data-mode"), "dark");
  await dashboard.reload();
  await appearance.click();
  await dashboard.getByRole("button", { name: "Themes and appearance", exact: true }).click();
  assert.equal(await dashboard.locator('.theme-choice[aria-pressed="true"]').getAttribute("aria-label"), "Midnight Blue, dark theme");
  await dashboard.getByRole("button", { name: "Earthy Minimal, light theme" }).click();
  assert.equal(await dashboard.locator("html").getAttribute("data-skin"), "earthy-minimal-01");
  assert.equal(await dashboard.locator("html").getAttribute("data-mode"), "light");
  await dashboard.evaluate(() => {
    localStorage.setItem("karma-prefs", JSON.stringify({ skin: "wallpaper2", mode: "dark", showDashboardWallpaper: true }));
    localStorage.setItem("karma-bg", "data:image/jpeg;base64,legacy-wallpaper");
  });
  await dashboard.reload();
  assert.equal(await dashboard.locator("html").getAttribute("data-skin"), "earthy-minimal-01");
  assert.equal(await dashboard.evaluate(() => localStorage.getItem("karma-bg")), null);
  await dashboard.close();
  await phone.setOffline(true);
  await page.evaluate(id => api.updateTask({ taskId: id, title: "Offline title" }), id);
  const edited = await web.request.patch("/api/tasks/update", { data: { taskId: id, title: "Web title",
    expectedVersion: authoritative.tasks[0].version } });
  assert.equal(edited.status(), 200);
  await phone.setOffline(false);
  const conflict = await sync();
  assert.equal(conflict.conflicts.length, 1);
  const latest = await web.request.patch("/api/tasks/update", { data: { taskId: id, title: "Newer web title" } });
  assert.equal(latest.status(), 200);
  await sync();
  await phone.setOffline(true);
  await page.evaluate(([uid, mid]) => window.sync.resolveConflict(uid, mid, "keep_server"),
    [userId, conflict.conflicts[0].clientMutationId]);
  assert.equal((await snapshot()).tasks[0].title, "Newer web title");
  await page.evaluate(id => api.deleteTask(id), id);
  await openClient();
  await page.evaluate(([uid, data]) => window.sync.hydrateLocalSnapshot(uid, data), [userId, authoritative]);
  assert.equal((await snapshot()).tasks.length, 0);
  await phone.setOffline(false);
  await sync();
  const deleted = await (await web.request.get("/api/sync/pull", { headers })).json();
  assert.deepEqual(deleted.deletedTaskIds, [id]);
  assert.equal(deleted.user.xp, 0);
  assert.equal(deleted.user.coins, 0);
  // Stop after a committed page, write another task from web and resume at the saved revision.
  const createPagedTask = async title => {
    const result = await web.request.post("/api/tasks/create", { data: { title, type: "BACKLOG" } });
    assert.equal(result.status(), 200);
    return (await result.json()).task.id;
  };
  const first = await createPagedTask("First page");
  const second = await createPagedTask("Second page");
  let pageRequests = 0;
  await phone.route("**/api/sync/pull?*", async route => {
    ++pageRequests;
    if (pageRequests === 2) return route.abort("failed");
    const requestUrl = new URL(route.request().url());
    requestUrl.searchParams.set("limit", "1");
    return route.continue({ url: requestUrl.href });
  });
  await assert.rejects(sync());
  assert.deepEqual((await snapshot()).tasks.map(t => t.id), [first]);
  const third = await createPagedTask("Write during pagination");
  await sync();
  assert.deepEqual(new Set((await snapshot()).tasks.map(t => t.id)), new Set([first, second, third]));
  await phone.unroute("**/api/sync/pull?*");
  // An online edit arriving after push but during pull must not wait for the next poll.
  let duringPull = 0;
  let acknowledgeNextPull;
  const nextPull = new Promise(resolve => { acknowledgeNextPull = resolve; });
  await phone.route("**/api/sync/pull?*", async route => {
    if (++duringPull === 1) {
      const edit = await page.evaluate(async taskId => ({ active: api.getActiveOfflineUserId(), result: await api.updateTask({ taskId, title: "During pull" }) }), second);
      assert.equal(edit.active, userId, "fixture must keep its account active before the concurrent edit");
      assert.equal(edit.result?.syncState, "queued", "the concurrent edit must enter the durable outbox");
    }
    if (duringPull === 2) acknowledgeNextPull();
    await route.continue();
  });
  await sync();
  const nextPullTimeout = setTimeout(() => acknowledgeNextPull(false), 10_000);
  assert.notEqual(await nextPull, false, "the mutation scheduler must initiate another pull");
  clearTimeout(nextPullTimeout);
  await page.waitForFunction(async uid => (await db.getOutbox(uid)).length === 0, userId);
  await phone.unroute("**/api/sync/pull?*");
  assert.equal(duringPull, 2);
  assert.equal((await pool.query('SELECT title FROM "Task" WHERE id=$1 AND "userId"=$2', [second, userId])).rows[0].title, "During pull");
  assert.equal((await snapshot()).tasks.find(t => t.id === second)._pendingLocal, undefined);
  await page.evaluate(async uid => {
    let failed = false;
    try {
      await db.localTransaction(uid, ["meta"], "readwrite", tx => {
        const req = tx.objectStore("meta").put({ key: "abort-test", value: true });
        req.onsuccess = () => tx.abort();
        return () => true;
      });
    } catch { failed = true; }
    if (!failed || await db.getMeta(uid, "abort-test") !== null) throw new Error("Transaction abort lost");
  }, userId);
  await phone.setOffline(true);
  await page.evaluate(id => api.updateTask({ taskId: id, title: "Retained after logout" }), first);
  await phone.setOffline(false);
  const logout = await phone.request.post("/api/auth/mobile-logout", { headers });
  assert.equal(logout.status(), 200);
  await assert.rejects(sync(), /401/);
  assert.equal((await snapshot()).tasks.find(t => t.id === first).title, "Retained after logout");
  const otherUsername = username + "b";
  const signInOther = await phone.request.post("/api/auth/credentials-login", { data: { username: otherUsername, password } });
  assert.equal(signInOther.status(), 200);
  await assert.rejects(sync(), /403/);
  const other = await (await phone.request.get("/api/sync/pull", {
    headers: { "X-Karma-Account": (await signInOther.json()).userId },
  })).json();
  assert.deepEqual(other.tasks, []);
  assert.equal((await phone.request.delete(connectionPath, { headers })).status(), 403);
  assert.equal((await phone.request.post("/api/auth/credentials-login", { data: { username, password } })).status(), 200);
  await sync();
  assert.equal((await snapshot()).tasks.find(t => t.id === first)._pendingLocal, undefined);
  await page.evaluate(uid => window.db.setMeta(uid, "taskChangeCursor", "9223372036854775807"), userId);
  await sync();
  assert.deepEqual(new Set((await snapshot()).tasks.map(t => t.id)), new Set([first, second, third]));
  const habitResponse = await web.request.post("/api/tasks/create", { data: {
    title: "Weekly offline test", type: "WEEKLY", tier: "A", frequency: 2, repeatDays: "0,1,2,3,4,5,6",
  } });
  const habitId = (await habitResponse.json()).task.id;
  await sync();
  await phone.setOffline(true);
  await page.evaluate(id => api.completeTask({ taskId: id }), habitId);
  const habitLocal = (await snapshot()).tasks.find(t => t.templateId === habitId);
  assert.equal(habitLocal.completedFrequency, 1);
  await page.evaluate(id => api.completeTask({ taskId: id }), habitLocal.id);
  await phone.setOffline(false);
  await sync();
  const habitSynced = (await snapshot()).tasks.filter(t => t.templateId === habitId);
  assert.equal(habitSynced.length, 1);
  assert.equal(habitSynced[0].id, habitLocal.id);
  assert.equal(habitSynced[0].completedFrequency, 2);
  assert.equal(habitSynced[0]._pendingLocal, undefined);

  const fuzzyTaskResponse = await web.request.post("/api/tasks/create", { headers, data: {
    title: "Software Engineering Lab", type: "DAILY", tier: "A", frequency: 1, scheduledDate: new Date().toISOString(),
  } });
  assert.equal(fuzzyTaskResponse.status(), 200);
  const fuzzyTaskId = (await fuzzyTaskResponse.json()).task.id;
  const ordinalToken = `ordinal${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const ordinalIds = [];
  for (const suffix of ["alpha", "beta"]) {
    const response = await web.request.post("/api/tasks/create", { headers, data: {
      title: `${ordinalToken} ${suffix}`, type: "DAILY", tier: "B", frequency: 1, scheduledDate: new Date().toISOString(),
    } });
    assert.equal(response.status(), 200);
    ordinalIds.push((await response.json()).task.id);
  }
  await sync();

  const assistant = await web.newPage();
  await assistant.setViewportSize({ width: 360, height: 740 });
  let onlineAIRequests = 0;
  await assistant.route("**/api/assistant/chat", route => { onlineAIRequests++; return route.abort(); });
  try {
    await assistant.goto("/dashboard");
    await assistant.getByRole("button", { name: "Synced", exact: true }).waitFor();
    await assistant.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Assistant" }).click();
    await assistant.getByLabel("Chat history").selectOption(savedSessionId);
    await assistant.getByText("I have it in this synced chat.", { exact: true }).waitFor();
    const remoteUiSession = { ...phoneUpdatedSession, updatedAt: new Date(Date.now() + 5000).toISOString(),
      messages: [...phoneUpdatedSession.messages, { role: "assistant", text: "This arrived from another device." }] };
    assert.equal((await phone.request.put("/api/assistant/sessions", { headers, data: { sessions: [remoteUiSession], baseRevisions: webSnapshot.revisions, consentVersion } })).status(), 200);
    await assistant.evaluate(() => window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", {
      detail: { kinds: ["AssistantSession"] },
    })));
    await assistant.getByText("This arrived from another device.", { exact: true }).waitFor();
    await assistant.getByRole("button", { name: "New", exact: true }).click();
    await pool.query('INSERT INTO "AssistantConnection" ("userId", "model", "encryptedKey") VALUES ($1, $2, $3)',
      [userId, "openrouter/free", "disposable-encrypted-fixture"]);
    await assistant.getByRole("button", { name: "Account and appearance" }).click();
    await assistant.getByRole("button", { name: "Assistant settings", exact: true }).click();
    await assistant.getByRole("button", { name: /^AI provider settings · (OpenRouter|Sarvam)$/ }).click();
    await assistant.getByLabel("Replacement API key (optional)", { exact: true }).waitFor();
    await assistant.getByLabel("OpenRouter model ID").fill("nvidia/nemotron-3.5-lightning:free");
    await assistant.getByRole("button", { name: "Save OpenRouter settings" }).click();
    await assistant.getByText("OpenRouter settings saved.", { exact: true }).waitFor();
    assert.deepEqual(await (await web.request.get(connectionPath, { headers })).json(),
      { connected: true, model: "nvidia/nemotron-3.5-lightning:free", enabled: false, v2PlannerEnabled: false });
    const { rows: [savedConnection] } = await pool.query('SELECT "encryptedKey" FROM "AssistantConnection" WHERE "userId" = $1', [userId]);
    assert.equal(savedConnection.encryptedKey, "disposable-encrypted-fixture");
    await assistant.getByRole("button", { name: "Done", exact: true }).click();
    await assistant.getByRole("button", { name: /^AI provider settings · (OpenRouter|Sarvam)$/ }).click();
    await assistant.getByLabel("OpenRouter model ID").waitFor();
    assert.equal(await assistant.getByLabel("OpenRouter model ID").inputValue(), "nvidia/nemotron-3.5-lightning:free");
    await assistant.getByRole("button", { name: "Remove key" }).click();
    await assistant.getByText("OpenRouter key removed.", { exact: true }).waitFor();
    assert.deepEqual(await (await web.request.get(connectionPath, { headers })).json(), { connected: false, model: null, enabled: false, v2PlannerEnabled: false });
    await assistant.getByRole("button", { name: "Done", exact: true }).click();
    await assistant.getByRole("button", { name: "Back", exact: true }).click();
    await assistant.getByRole("button", { name: "Back", exact: true }).click();
    await web.setOffline(true);
    await assistant.addScriptTag({ content: script.outputFiles[0].text });
    await assistant.evaluate(uid => window.api.setActiveOfflineUserId(uid), userId);
    async function command(input, reply) {
      const field = assistant.getByRole("textbox", { name: "Assistant command" });
      await field.fill(input);
      await field.press("Enter");
      try { await assistant.getByText(reply, { exact: true }).last().waitFor(); }
      catch (error) {
        const visibleMessages = await assistant.locator(".field-assistant-messages").innerText().catch(() => "<message list unavailable>");
        throw new Error(`Assistant did not show expected reply for ${JSON.stringify(input)}. Visible messages:\n${visibleMessages}`, { cause: error });
      }
    }
    await command("Mark my software engineering task done", "No open task named “software engineering” was found. Check its name or sync status. No change was made.");
    const afterExactRefusal = await assistant.evaluate(async ([uid, id]) => ({
      task: (await window.sync.getOfflineSnapshot(uid)).tasks.find(row => row.id === id),
      pending: (await window.db.getOutbox(uid)).filter(row => row.entityId === id),
    }), [userId, fuzzyTaskId]);
    assert.equal(afterExactRefusal.task?.completedFrequency, 0);
    assert.deepEqual(afterExactRefusal.pending, []);
    await command("Mark software engineering done", "Did you mean “Software Engineering Lab”?");
    const beforeTaskConfirmation = await assistant.evaluate(async ([uid, id]) => ({
      task: (await window.sync.getOfflineSnapshot(uid)).tasks.find(row => row.id === id),
      pending: (await window.db.getOutbox(uid)).filter(row => row.entityId === id),
    }), [userId, fuzzyTaskId]);
    assert.equal(beforeTaskConfirmation.task?.completedFrequency, 0);
    assert.deepEqual(beforeTaskConfirmation.pending, []);
    await command("Yes", "Logged one completion for “Software Engineering Lab”. It’s saved on this device and queued to sync.");
    const afterTaskConfirmation = await assistant.evaluate(async ([uid, id]) => ({
      task: (await window.sync.getOfflineSnapshot(uid)).tasks.find(row => row.id === id),
      pending: (await window.db.getOutbox(uid)).filter(row => row.entityId === id),
    }), [userId, fuzzyTaskId]);
    assert.equal(afterTaskConfirmation.task?.completedFrequency, 1);
    assert.equal(afterTaskConfirmation.pending.length, 1);
    const completionReplyPattern = /Logged one completion for “.*”\. It’s saved on this device and queued to sync\./;
    const priorCompletionReplies = await assistant.getByText(completionReplyPattern).count();
    await assistant.getByRole("textbox", { name: "Assistant command" }).fill(`Find tasks about ${ordinalToken}`);
    await assistant.getByRole("textbox", { name: "Assistant command" }).press("Enter");
    await assistant.getByText(/Found 2 open tasks\./).waitFor();
    await assistant.getByRole("textbox", { name: "Assistant command" }).fill("Mark the second one done");
    await assistant.getByRole("textbox", { name: "Assistant command" }).press("Enter");
    await assistant.waitForFunction(previousCount => {
      const text = document.querySelector(".field-assistant-messages")?.innerText ?? "";
      return (text.match(/Logged one completion for “/g) ?? []).length > previousCount;
    }, priorCompletionReplies, { timeout: 10000 });
    const ordinalOutcome = await assistant.evaluate(async ([uid, ids]) => {
      const snapshot = await window.sync.getOfflineSnapshot(uid);
      const outbox = await window.db.getOutbox(uid);
      return {
        completed: snapshot.tasks.filter(row => ids.includes(row.id) && row.completedFrequency === 1).map(row => row.id),
        pending: outbox.filter(row => ids.includes(row.entityId)).map(row => row.entityId),
        visibleMessages: document.querySelector(".field-assistant-messages")?.innerText ?? "",
      };
    }, [userId, ordinalIds]);
    assert.equal(ordinalOutcome.completed.length, 1, JSON.stringify(ordinalOutcome));
    assert.equal(ordinalOutcome.pending.length, 1);
    assert.ok(ordinalIds.includes(ordinalOutcome.completed[0]));
    await assistant.evaluate(() => {
      const transcripts = ["aaaaa", "Show my", "progress"];
      let replies = 0;
      window.SpeechRecognition = class {
        start() {
          const transcript = transcripts.shift();
          queueMicrotask(() => transcript ? this.onresult({ results: [[{ transcript }]] }) : this.onerror({ error: "no-speech" }));
        }
      };
      window.speechSynthesis.speak = utterance => queueMicrotask(() => {
        if (replies++ === 0) transcripts.push("Where should I start?");
        utterance.onend();
      });
    });
    await assistant.getByTitle("Speak", { exact: true }).click();
    await assistant.getByText(/Your last synced totals:.*XP,.*coins, and a .*day streak\.\s+\d+ XP to the next level\./).waitFor();
    await assistant.getByText("Where should I start?", { exact: true }).waitFor();
    await assistant.getByTitle("Speak", { exact: true }).waitFor();
    await command("Add a task called Assistant offline test to my backlog",
      "Saved “Assistant offline test” to Backlog. It’s saved on this device and queued to sync.");
    await command("Could you put it off?", "When should I move it, today or tomorrow?");
    await command("Tomorrow", "Moved “Assistant offline test” to tomorrow. It’s saved on this device and queued to sync.");
    const moveProjection = await assistant.evaluate(async uid => {
      const task = (await window.sync.getOfflineSnapshot(uid)).tasks.find(row => row.title === "Assistant offline test");
      const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
      return { type: task?.type, scheduledDate: String(task?.scheduledDate ?? "").slice(0, 10),
        expectedDate: [tomorrow.getFullYear(), String(tomorrow.getMonth() + 1).padStart(2, "0"), String(tomorrow.getDate()).padStart(2, "0")].join("-") };
    }, userId);
    assert.equal(moveProjection.type, "DAILY");
    assert.equal(moveProjection.scheduledDate, moveProjection.expectedDate);
    await command("Rename Assistant offline test to Assistant renamed test", "Renamed “Assistant offline test” to “Assistant renamed test”. It’s saved on this device and queued to sync.");
    await command("Set Assistant renamed test to high priority", "Set “Assistant renamed test” to tier A. It’s saved on this device and queued to sync.");
    await command("I finished Renamed test", "Did you mean “Assistant renamed test”?");
    await command("Yes", "Logged one completion for “Assistant renamed test”. It’s saved on this device and queued to sync.");
    await command("Undo completion of Assistant renamed test", "Undid one completion for “Assistant renamed test”. It’s saved on this device and queued to sync.");
    await command("Delete Assistant renamed test", "Delete “Assistant renamed test”? Completed progress and its rewards may be removed.");
    await assistant.getByRole("button", { name: "Cancel", exact: true }).click();
    await command("Delete Assistant renamed test", "Delete “Assistant renamed test”? Completed progress and its rewards may be removed.");
    await assistant.getByRole("button", { name: "Confirm deletion" }).click();
    await assistant.getByText("Deleted “Assistant renamed test”. It’s saved on this device and queued to sync.", { exact: true }).waitFor();
    await command("Add a task called Duplicate title", "Saved “Duplicate title” for today. It’s saved on this device and queued to sync.");
    const field = assistant.getByRole("textbox", { name: "Assistant command" });
    await field.fill("Add a task called Duplicate title");
    await field.press("Enter");
    await assistant.getByText("Saved “Duplicate title” for today. It’s saved on this device and queued to sync.", { exact: true }).nth(1).waitFor();
    await command("Check Duplicate title off", "Which task did you mean? Pick one below or say its number.");
    await command("The second one", "Logged one completion for “Duplicate title”. It’s saved on this device and queued to sync.");
    await command("Undo completion of it", "Undid one completion for “Duplicate title”. It’s saved on this device and queued to sync.");
    await command("Tell me a joke", "I’m not sure what you’d like me to do. I can find your next task, change your plans, or add something to your list. Which would help?");
    await command("Create a daily habit called Read nightly", "Saved “Read nightly” as a daily habit. It’s saved on this device and queued to sync.");
    await field.fill("Start focus for 10 minutes");
    await field.press("Enter");
    await assistant.getByRole("button", { name: "Pause timer" }).waitFor();
    assert.equal(onlineAIRequests, 0);
    await web.setOffline(false);
    await assistant.getByRole("button", { name: "Synced", exact: true }).waitFor({ timeout: 60000 });
    const synced = await (await web.request.get("/api/sync/pull", { headers })).json();
    assert.equal(synced.tasks.filter(task => task.title === "Duplicate title" && !task.isCompleted).length, 2);
    assert.equal(synced.tasks.find(task => task.id === fuzzyTaskId)?.completedFrequency, 1);
    assert.equal(synced.tasks.some(task => task.title === "Assistant renamed test"), false);
    assert.equal(synced.tasks.find(task => task.title === "Read nightly")?.type, "WEEKLY");
    const longPrompt = "x".repeat(4996) + " end";
    const atLimit = await web.request.post("/api/assistant/chat", { headers, data: { message: longPrompt, requestId: randomUUID() } });
    assert.equal(atLimit.status(), 403); // A valid 5,000-character request reaches the disabled-provider gate without a provider call.
    assert.equal((await atLimit.json()).issue, "online-disabled");
    const oversized = await web.request.post("/api/assistant/chat", { headers, data: { message: longPrompt + "!", requestId: randomUUID() } });
    assert.equal(oversized.status(), 400);
    assert.match((await oversized.json()).error, /5,000/);
    await pool.query(`INSERT INTO "AssistantSettings" ("userId", "onlineEnabled", "memoryEnabled", "sessionSyncEnabled", "updatedAt")
      VALUES ($1, true, false, false, NOW()) ON CONFLICT ("userId") DO UPDATE SET "onlineEnabled" = true, "updatedAt" = NOW()`, [userId]);
    await assistant.reload();
    await assistant.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Assistant" }).click();
    await assistant.getByRole("button", { name: "Account and appearance" }).click();
    await assistant.getByRole("button", { name: "Assistant settings", exact: true }).click();
    assert.equal(await assistant.getByLabel("Use online AI for other requests").isChecked(), true);
    await assistant.getByRole("button", { name: "Back", exact: true }).click();
    await assistant.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await field.getAttribute("maxlength"), "5000");
    const outgoing = assistant.waitForRequest("**/api/assistant/chat");
    await field.fill(longPrompt);
    await field.press("Enter");
    const payload = (await outgoing).postDataJSON();
    assert.equal(payload.message, longPrompt);
    assert.equal(payload.history.length, 9);
    await assistant.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Analysis" }).click();
    await assistant.getByRole("heading", { name: "Analysis" }).waitFor();
    await assistant.getByRole("progressbar", { name: "Progress to next level" }).waitFor();
    const analysis = assistant.locator('[data-view="analysis"]');
    assert.equal(await analysis.locator(":scope > .mobile-brief").count(), 2);
    assert.ok(await analysis.evaluate(node => node.scrollHeight <= node.clientHeight + 1));
    await analysis.getByRole("button", { name: "Month-wise" }).click();
    await analysis.getByLabel("Monthly XP", { exact: true }).waitFor();
    await analysis.getByRole("button", { name: "Last 30 days" }).click();
    assert.equal(await analysis.getByLabel("Daily activity").getByRole("img").count(), 30);
    await analysis.getByRole("button", { name: "View history" }).click();
    const historyDialog = assistant.getByRole("dialog", { name: "Performance log" });
    await historyDialog.waitFor();
    assert.ok(await historyDialog.evaluate(node => {
      const metrics = node.querySelector(".performance-metrics").getBoundingClientRect();
      const chart = node.querySelector(".performance-chart").getBoundingClientRect();
      return chart.height > metrics.height * 2;
    }));
    await historyDialog.getByRole("button", { name: "Close performance log" }).click();
    await assistant.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Tasks", exact: true }).click();
    await assistant.getByRole("button", { name: "Habits", exact: true }).click();
    await assistant.getByRole("button", { name: "Add habit" }).click();
    await assistant.getByLabel("New task title").fill("Venue test habit");
    await assistant.getByLabel("New task venue").fill("SJT423");
    await assistant.getByRole("button", { name: "Add", exact: true }).click();
    await assistant.getByText("SJT423", { exact: true }).waitFor();
    assert.equal((await web.request.post("/api/tasks/create", { headers, data: {
      title: "Friday-only class", type: "WEEKLY", repeatDays: "5", venue: "SJT316",
    } })).status(), 200);
    await assistant.reload();
    await assistant.getByRole("navigation", { name: "Karma tabs" }).getByRole("button", { name: "Tasks", exact: true }).click();
    await assistant.getByRole("button", { name: "Habits", exact: true }).click();
    const weekday = assistant.getByLabel("Habit weekday");
    await weekday.selectOption("5");
    await assistant.getByText("Friday-only class", { exact: true }).waitFor();
    await weekday.selectOption("1");
    assert.equal(await assistant.getByText("Friday-only class", { exact: true }).count(), 0);
  } finally {
    await web.setOffline(false);
    await assistant.close();
  }
  for (const type of ["WEEKLY", "BACKLOG"]) {
    for (let item = 0; item < 12; item++) {
      assert.equal((await web.request.post("/api/tasks/create", { headers, data: {
        title: `Layout fixture ${type} ${item}`, type, ...(type === "WEEKLY" && { repeatDays: "1,2,3,4,5" }),
      } })).status(), 200);
    }
  }
  const layoutPage = await web.newPage();
  await layoutPage.setViewportSize({ width: 1024, height: 700 });
  await layoutPage.goto("/dashboard");
  const desktopNav = layoutPage.getByRole("navigation", { name: "Dashboard sections" });
  await desktopNav.waitFor();
  assert.deepEqual(await desktopNav.getByRole("button").allTextContents(), ["Overview", "Habits", "Backlog", "Fam"]);
  assert.equal(await layoutPage.getByRole("button", { name: "Analysis", exact: true }).count(), 0);
  assert.ok(await desktopNav.locator("..").evaluate(header => {
    const nav = header.querySelector("nav").getBoundingClientRect();
    const account = header.querySelector(".desktop-account").getBoundingClientRect();
    return nav.right <= account.left && account.right <= header.getBoundingClientRect().right;
  }));
  for (const label of ["Habits", "Backlog"]) {
    await desktopNav.getByRole("button", { name: label }).click();
    await desktopNav.locator('button[aria-current="location"]').filter({ hasText: label }).waitFor();
    const list = layoutPage.getByLabel(`${label} list`, { exact: true });
    assert.ok(await list.evaluate(node => node.clientHeight > 0 && node.scrollHeight > node.clientHeight));
    await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
    assert.ok(await list.evaluate(node => node.scrollTop > 0));
  }
  const overview = layoutPage.locator(".desktop-overview-grid");
  assert.equal(await overview.getByText(/join a Fam|no Fam yet|rankings/i).count(), 0);
  await desktopNav.getByRole("button", { name: "Fam" }).click();
  await layoutPage.getByRole("button", { name: "Rankings", exact: true }).waitFor();
  const durations = pullSamples.map(sample => sample.durationMs).sort((a, b) => a - b);
  const p95 = durations[Math.ceil(durations.length * 0.95) - 1];
  const meanBytes = Math.round(pullSamples.reduce((sum, sample) => sum + sample.bytes, 0) / pullSamples.length);
  console.log(`Local sync pull sample (no Supabase Realtime): ${pullSamples.length} requests, p95 ${p95.toFixed(1)} ms, mean response ${meanBytes} bytes; browser sync recovery and account isolation passed`);
} finally {
  await browser.close();
  await pool.query('DELETE FROM "User" WHERE username IN ($1, $2)', [username, username + "b"]);
  await pool.end();
}
