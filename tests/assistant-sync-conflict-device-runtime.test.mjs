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
const { getOutbox, localTransaction, putTasks, clearAccountData } = await import("../src/lib/offline/db.ts");
const { enqueueOfflineMutation } = await import("../src/lib/offline/syncEngine.ts");
const { runAssistantWorkflowWithDeviceActions } = await import("../src/lib/assistant/routineDeviceClient.ts");

async function withDevice(run) {
  const restoreDb = installWorkflowIndexedDbModel();
  const oldFetch = globalThis.fetch;
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldWindow = globalThis.window;
  const oldLocalStorage = globalThis.localStorage;
  const accounts = [];
  const storage = new Map();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false, locks: { request: (_name, fn) => fn() } } });
  globalThis.window = { dispatchEvent() {} };
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  try { const userId = `sync-device-${crypto.randomUUID()}`; accounts.push(userId); await run(userId); }
  finally {
    for (const id of accounts) await clearAccountData(id);
    globalThis.fetch = oldFetch;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldLocalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldLocalStorage;
    restoreDb();
  }
}

async function addConflict(userId, { rejected = false } = {}) {
  const serverTask = { id: "task-a", userId, title: "Server title", version: 7, type: "DAILY" };
  await putTasks(userId, [{ ...serverTask, title: "Local title", version: 6 }]);
  const mutation = await enqueueOfflineMutation(userId, "UPDATE_TASK", "TASK", "task-a", {
    taskId: "task-a", expectedVersion: 5, title: "Local title", timeZone: "Asia/Kolkata",
  });
  await localTransaction(userId, ["outbox"], "readwrite", tx => {
    tx.objectStore("outbox").put({ ...mutation, rejected, ...(rejected ? {} : { conflictServerTask: serverTask }) });
    return () => undefined;
  });
  return mutation;
}

function workflowTransport(userId, returnBody) {
  const calls = [];
  globalThis.fetch = async (_path, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    assert.equal(init.headers["X-Karma-Account"], userId);
    if (body.claimAction) return Response.json({ status: "CLAIMED" });
    return Response.json(returnBody(body.deviceReceipt));
  };
  return calls;
}

test("offline force-local device action reapplies one exact conflict as a new queued mutation", async () => withDevice(async account => {
  const original = await addConflict(account);
  const calls = workflowTransport(account, receipt => ({ status: "COMMITTED", continuation: { outcomes: [{
    capabilityId: "sync.conflict.resolve", result: { accepted: true, state: receipt.state },
  }] } }));
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "a".repeat(64), ordinal: 1,
    capabilityId: "sync.conflict.resolve", input: { clientMutationId: original.clientMutationId, resolution: "force_local" } };
  const result = await runAssistantWorkflowWithDeviceActions(account, "request-sync-1", action);
  assert.equal(calls.length, 2, "one authenticated claim and one receipt are sent");
  assert.match(result.deviceSummary, /Reapplied the local change for “Local title” as a new queued mutation/);
  const outbox = await getOutbox(account);
  assert.equal(outbox.length, 1);
  assert.notEqual(outbox[0].clientMutationId, original.clientMutationId);
  assert.equal(outbox[0].payload.expectedVersion, 7);
  assert.equal(outbox[0].workflowProposalId, undefined);
  assert.equal(outbox[0].conflictServerTask, undefined);
  const receipt = JSON.parse(localStorage.getItem(`skar:routine-device:${account}:${action.actionId}`));
  assert.equal(receipt.state.applied, true);
  assert.equal(receipt.state.serverConfirmed, false);
}));

test("rejected sync changes fail closed to manual review without deleting the outbox row", async () => withDevice(async account => {
  const original = await addConflict(account, { rejected: true });
  const calls = workflowTransport(account, receipt => ({ status: "COMMITTED", continuation: { outcomes: [{
    capabilityId: "sync.conflict.resolve", result: { accepted: true, state: receipt.state },
  }] } }));
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750602", operationId: "b".repeat(64), ordinal: 1,
    capabilityId: "sync.conflict.resolve", input: { clientMutationId: original.clientMutationId, resolution: "keep_server" } };
  const result = await runAssistantWorkflowWithDeviceActions(account, "request-sync-2", action);
  assert.equal(calls.length, 2);
  assert.match(result.deviceSummary, /No conflict change was applied/);
  assert.match(result.deviceSummary, /manual review|current sync panel/i);
  const outbox = await getOutbox(account);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].clientMutationId, original.clientMutationId);
}));

test("sync conflict inspection offers only explicit discard for a rejected change without a server snapshot", async () => withDevice(async account => {
  const original = await addConflict(account, { rejected: true });
  workflowTransport(account, () => ({ status: "COMMITTED", continuation: { outcomes: [{
    capabilityId: "sync.outbox.inspect", result: { accepted: true, state: { conflicts: [{
      clientMutationId: original.clientMutationId, operation: "UPDATE_TASK", localTitle: "Local title", rejected: true,
      canKeepServer: false, canReapply: false,
    }], hasMore: false } },
  }] } }));
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750604", operationId: "d".repeat(64), ordinal: 1,
    capabilityId: "sync.outbox.inspect", input: {} };
  const result = await runAssistantWorkflowWithDeviceActions(account, "request-sync-4", action);
  assert.match(result.deviceSummary, /discard the rejected local change/i);
  assert.equal((await getOutbox(account)).some(row => row.clientMutationId === original.clientMutationId), true,
    "inspection is read-only");
}));

test("explicit rejected-change discard removes only that failed local outbox entry", async () => withDevice(async account => {
  const original = await addConflict(account, { rejected: true });
  const calls = workflowTransport(account, receipt => ({ status: "COMMITTED", continuation: { outcomes: [{
    capabilityId: "sync.conflict.resolve", result: { accepted: true, state: receipt.state },
  }] } }));
  const action = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750603", operationId: "c".repeat(64), ordinal: 1,
    capabilityId: "sync.conflict.resolve", input: { clientMutationId: original.clientMutationId, resolution: "discard_rejected" } };
  const result = await runAssistantWorkflowWithDeviceActions(account, "request-sync-3", action);
  assert.equal(calls.length, 2);
  assert.match(result.deviceSummary, /discarded the server-rejected local change/i);
  assert.match(result.deviceSummary, /does not confirm a server change/i);
  assert.equal((await getOutbox(account)).some(row => row.clientMutationId === original.clientMutationId), false);
}));
