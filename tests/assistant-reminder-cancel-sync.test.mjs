import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });

const { installWorkflowIndexedDbModel } = await import("./fixtures/workflow-indexeddb-model.mjs");
const { clearAccountData, getOutbox, localTransaction } = await import("../src/lib/offline/db.ts");
const { confirmReminderCancellationDeviceState, enqueueReminderCancellation, enqueueOfflineMutation, synchronizeNow } = await import("../src/lib/offline/syncEngine.ts");

test("foreground sync reconciles the exact queued reminder snapshot after local confirmation", async () => {
  const restoreDb = installWorkflowIndexedDbModel();
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch;
  const account = `reminder-sync-${crypto.randomUUID()}`;
  const deviceId = "11111111-1111-4111-8111-111111111111";
  const requests = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  globalThis.window = { dispatchEvent() {}, localStorage: { getItem(key) {
    return ({ "karma.mobile.account": account, "karma-wake-session-v1": "session", "karma-reminder-device-id": deviceId })[key] ?? null;
  } } };
  globalThis.fetch = async (path, init = {}) => {
    requests.push({ path: String(path), init });
    if (String(path).startsWith("/api/assistant/reminders/")) {
      assert.equal(init.method, "DELETE");
      assert.equal(init.headers["X-Karma-Account"], account);
      assert.deepEqual(JSON.parse(init.body), { deviceId, notificationIds: [201, 202], scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: "1,3" });
      return Response.json({ cancelled: true, localOnly: true, notificationIds: [201, 202] });
    }
    if (String(path).startsWith("/api/sync/pull?")) return Response.json({ serverTime: new Date().toISOString(), hasMore: false,
      nextCursor: "0", tasks: [], deletedTaskIds: [], sharedCursor: "0", sharedChanged: false, sharedKinds: [] });
    assert.fail(`Unexpected request: ${path}`);
  };
  try {
    const mutation = await enqueueReminderCancellation(account, { reminderId: "reminder-a", deviceId, notificationIds: [201, 202],
      scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: "1,3" });
    assert.equal(await confirmReminderCancellationDeviceState(account, mutation.clientMutationId), true);
    const status = await synchronizeNow(account);
    assert.equal(requests.filter(request => request.init.method === "DELETE").length, 1);
    assert.equal(status.applied?.[mutation.clientMutationId]?.localOnly, true);
    assert.deepEqual(await getOutbox(account), []);
  } finally {
    await clearAccountData(account);
    globalThis.fetch = oldFetch;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    restoreDb();
  }
});

test("lost reminder acknowledgement retains the confirmed exact snapshot; task sync continues and retry is idempotent", async () => {
  const restoreDb = installWorkflowIndexedDbModel();
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch;
  const account = `reminder-retry-${crypto.randomUUID()}`;
  const input = { reminderId: "reminder-retry", deviceId: "11111111-1111-4111-8111-111111111111",
    notificationIds: [301], scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: null };
  let deleteCalls = 0, taskCalls = 0;
  const events = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  globalThis.window = { dispatchEvent(event) { events.push(event); }, localStorage: { getItem(key) {
    return ({ "karma.mobile.account": account, "karma-wake-session-v1": "session", "karma-reminder-device-id": input.deviceId })[key] ?? null;
  } } };
  globalThis.fetch = async (path, init = {}) => {
    if (String(path).startsWith("/api/assistant/reminders/")) {
      assert.equal(init.headers["X-Karma-Account"], account);
      assert.deepEqual(JSON.parse(init.body), { deviceId: input.deviceId, notificationIds: input.notificationIds,
        scheduledAt: input.scheduledAt, repeatDays: null });
      if (++deleteCalls === 1) throw new Error("lost acknowledgement");
      return Response.json({ cancelled: true, notificationIds: [301] });
    }
    if (String(path).startsWith("/api/sync/push")) {
      taskCalls++;
      const { mutations } = JSON.parse(init.body);
      assert.equal(mutations.length, 1);
      assert.equal(mutations[0].entityType, "TASK");
      return Response.json({ results: [{ clientMutationId: mutations[0].clientMutationId, status: "APPLIED",
        data: { task: { id: "local_task", title: "Retained task", userId: account } } }] });
    }
    if (String(path).startsWith("/api/sync/pull?")) return Response.json({ serverTime: new Date().toISOString(), hasMore: false,
      nextCursor: "0", tasks: [], deletedTaskIds: [], sharedCursor: "0", sharedChanged: false, sharedKinds: [] });
    assert.fail(`Unexpected request: ${path}`);
  };
  try {
    const mutation = await enqueueReminderCancellation(account, input);
    await confirmReminderCancellationDeviceState(account, mutation.clientMutationId);
    events.length = 0;
    await enqueueOfflineMutation(account, "CREATE_TASK", "TASK", "local_task", { title: "Retained task" });
    const pending = await synchronizeNow(account);
    assert.equal(deleteCalls, 1);
    assert.equal(taskCalls, 1);
    assert.notEqual(pending.applied?.[mutation.clientMutationId]?.cancelled, true);
    const rows = await getOutbox(account);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].clientMutationId, mutation.clientMutationId);
    assert.equal(rows[0].reminderLocalState, "confirmed");
    assert.equal(rows[0].retries, 1);
    assert.ok(rows[0].nextRetryAt > 0);
    assert.equal(events.some(event => event.detail?.domains?.includes("reminders")), false);
    events.length = 0;
    await localTransaction(account, ["outbox"], "readwrite", tx => {
      tx.objectStore("outbox").put({ ...rows[0], nextRetryAt: 1 });
      return () => undefined;
    });
    const completed = await synchronizeNow(account);
    assert.equal(deleteCalls, 2);
    assert.equal(completed.applied?.[mutation.clientMutationId]?.cancelled, true);
    assert.deepEqual(await getOutbox(account), []);
    assert.equal(events.some(event => event.detail?.domains?.includes("reminders")), true);
  } finally {
    await clearAccountData(account);
    globalThis.fetch = oldFetch;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    restoreDb();
  }
});

test("a rejected server snapshot is retained and never reported cancelled; a pending old account cannot touch server reconciliation", async () => {
  const restoreDb = installWorkflowIndexedDbModel();
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch;
  const account = `reminder-stale-${crypto.randomUUID()}`;
  const input = { reminderId: "reminder-stale", deviceId: "11111111-1111-4111-8111-111111111111",
    notificationIds: [401], scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: null };
  let deleteCalls = 0, activeAccount = "another-account";
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  globalThis.window = { dispatchEvent() {}, localStorage: { getItem(key) { return key === "karma.mobile.account" ? activeAccount : key === "karma-reminder-device-id" ? input.deviceId : "new-session"; } } };
  globalThis.fetch = async (path) => {
    if (String(path).startsWith("/api/assistant/reminders/")) {
      deleteCalls++;
      return Response.json({ error: "The reminder schedule changed." }, { status: 409 });
    }
    if (String(path).startsWith("/api/sync/pull?")) return Response.json({ serverTime: new Date().toISOString(), hasMore: false,
      nextCursor: "0", tasks: [], deletedTaskIds: [], sharedCursor: "0", sharedChanged: false, sharedKinds: [] });
    assert.fail(`Unexpected request: ${path}`);
  };
  try {
    const mutation = await enqueueReminderCancellation(account, input);
    await synchronizeNow(account);
    assert.equal(deleteCalls, 0);
    assert.equal((await getOutbox(account))[0].reminderLocalState, "device_pending");
    assert.equal(await confirmReminderCancellationDeviceState("another-account", mutation.clientMutationId), false);
    activeAccount = account;
    assert.equal(await confirmReminderCancellationDeviceState(account, mutation.clientMutationId), true);
    const [confirmed] = await getOutbox(account);
    await localTransaction(account, ["outbox"], "readwrite", tx => {
      tx.objectStore("outbox").put({ ...confirmed, nextRetryAt: 1 });
      return () => undefined;
    });
    const status = await synchronizeNow(account);
    assert.equal(deleteCalls, 1);
    assert.notEqual(status.applied?.[mutation.clientMutationId]?.cancelled, true);
    const [stale] = await getOutbox(account);
    assert.equal(stale.reminderLocalState, "confirmed");
    assert.equal(stale.rejected, true);
  } finally {
    await clearAccountData(account);
    await clearAccountData("another-account");
    globalThis.fetch = oldFetch;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    restoreDb();
  }
});
