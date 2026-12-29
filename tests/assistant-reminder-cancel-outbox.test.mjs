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
const { clearAccountData, getOutbox, setMeta } = await import("../src/lib/offline/db.ts");
const { enqueueReminderCancellation, confirmReminderCancellationDeviceState, projectTasks } = await import("../src/lib/offline/syncEngine.ts");
const { makeClientProof, setDevicePolicy, setDeviceProof, setDeviceWritable } = await import("../src/lib/activeDeviceClient.ts");

async function withDatabase(run) {
  const restoreDb = installWorkflowIndexedDbModel();
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldWindow = globalThis.window;
  const oldLocalStorage = globalThis.localStorage;
  const accounts = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  globalThis.window = { dispatchEvent() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  try {
    const first = `reminder-outbox-a-${crypto.randomUUID()}`;
    const second = `reminder-outbox-b-${crypto.randomUUID()}`;
    accounts.push(first, second);
    await run(first, second);
  } finally {
    for (const account of accounts) await clearAccountData(account);
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldLocalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldLocalStorage;
    restoreDb();
  }
}

test("reminder cancellation is durably account-scoped and deduplicated by its reviewed snapshot", async () => withDatabase(async (accountA, accountB) => {
  const input = { reminderId: "reminder-a", deviceId: "11111111-1111-4111-8111-111111111111", notificationIds: [101, 102],
    scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: "1,3" };
  const first = await enqueueReminderCancellation(accountA, input);
  const replay = await enqueueReminderCancellation(accountA, { ...input, notificationIds: [102, 101] });
  assert.equal(replay.clientMutationId, first.clientMutationId);
  assert.equal(first.entityType, "REMINDER");
  assert.equal(first.operation, "CANCEL_REMINDER");
  assert.equal(first.reminderLocalState, "device_pending");
  assert.deepEqual(await getOutbox(accountB), []);
  assert.deepEqual((await getOutbox(accountA)).map(row => row.clientMutationId), [first.clientMutationId]);
  assert.equal(await confirmReminderCancellationDeviceState(accountA, first.clientMutationId), true);
  assert.equal((await getOutbox(accountA))[0].reminderLocalState, "confirmed");
  assert.equal((await enqueueReminderCancellation(accountA, input)).clientMutationId, first.clientMutationId);
}));

test("invalid reminder cancellation snapshots never enter the local outbox", async () => withDatabase(async account => {
  const base = { reminderId: "reminder-a", deviceId: "11111111-1111-4111-8111-111111111111", notificationIds: [101],
    scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: null };
  await assert.rejects(enqueueReminderCancellation(account, { ...base, notificationIds: [101, 101] }), /Invalid reminder cancellation snapshot/);
  await assert.rejects(enqueueReminderCancellation(account, { ...base, scheduledAt: "2026-12-29" }), /Invalid reminder cancellation snapshot/);
  assert.deepEqual(await getOutbox(account), []);
}));

test("offline cancellation admission follows the existing active-device write policy", async () => withDatabase(async (account) => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  globalThis.document = { visibilityState: "visible" };
  const input = { reminderId: "reminder-a", deviceId: "11111111-1111-4111-8111-111111111111", notificationIds: [101],
    scheduledAt: "2026-12-29T12:00:00.000Z", repeatDays: null };
  try {
    await setMeta(account, "userProfile", { id: account });
    setDevicePolicy(true, false);
    setDeviceProof(makeClientProof(account, "holder-a", "lease-a", Date.now(), performance.now()));
    setDeviceWritable(true);
    await assert.rejects(enqueueReminderCancellation(account, input), /Offline task ownership is unavailable/);
    setDevicePolicy(true, true);
    setDeviceProof(makeClientProof(account, "holder-a", "lease-a", Date.now(), performance.now()));
    setDeviceWritable(true);
    const mutation = await enqueueReminderCancellation(account, input);
    assert.equal(mutation.entityType, "REMINDER");
    assert.equal(mutation.reminderLocalState, "device_pending");
  } finally {
    setDevicePolicy(false);
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else delete globalThis.document;
  }
}));

test("reminder queue records do not alter task projections", () => {
  const task = { id: "task-a", userId: "account-a", title: "Keep this task", type: "DAILY", version: 1 };
  const reminder = { clientMutationId: "cancel-a", operation: "CANCEL_REMINDER", entityType: "REMINDER", entityId: "reminder-a",
    payload: {}, createdAt: 1, retries: 0, rejected: true };
  assert.deepEqual(projectTasks([task], [reminder], "account-a"), [task]);
});
