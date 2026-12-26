import test from "node:test";
import assert from "node:assert/strict";
import { assistantRequestNeedsTaskState, flushTaskStateBeforeOnlinePlanning, taskSyncBlocksOnlinePlanning, waitForSyncOrAbort } from "../src/lib/assistant/effectiveState.ts";

test("only task and schedule requests require current task state", () => {
  assert.equal(assistantRequestNeedsTaskState(["tasks"]), true);
  assert.equal(assistantRequestNeedsTaskState(["schedule"]), true);
  assert.equal(assistantRequestNeedsTaskState(["fam", "productivity"]), false);
});

test("remaining queued writes and conflicts block online planning", () => {
  assert.equal(taskSyncBlocksOnlinePlanning({ pendingCount: 0, conflicts: 0 }), false);
  assert.equal(taskSyncBlocksOnlinePlanning({ pendingCount: 1, conflicts: 0 }), true);
  assert.equal(taskSyncBlocksOnlinePlanning({ pendingCount: 0, conflicts: 1 }), true);
});

test("sync wait resolves with its result", async () => {
  const controller = new AbortController();
  assert.deepEqual(await waitForSyncOrAbort(Promise.resolve({ pendingCount: 0 }), controller.signal), { pendingCount: 0 });
});

test("task state is read immediately and queued work is flushed before planning", async () => {
  const controller = new AbortController();
  let syncCalls = 0;
  const status = await flushTaskStateBeforeOnlinePlanning(
    async () => ({ pendingCount: 1, conflicts: [] }),
    async () => { syncCalls += 1; return { pendingCount: 0, conflicts: [] }; },
    controller.signal,
  );
  assert.equal(syncCalls, 1);
  assert.equal(taskSyncBlocksOnlinePlanning(status), false);
});

test("clean task state avoids an unnecessary sync", async () => {
  const controller = new AbortController();
  let syncCalls = 0;
  const status = await flushTaskStateBeforeOnlinePlanning(
    async () => ({ pendingCount: 0, conflicts: [] }),
    async () => { syncCalls += 1; return { pendingCount: 0, conflicts: [] }; },
    controller.signal,
  );
  assert.equal(syncCalls, 0);
  assert.equal(taskSyncBlocksOnlinePlanning(status), false);
});

test("sync wait rejects when cancelled", async () => {
  const controller = new AbortController();
  const pending = new Promise(() => {});
  const waiting = waitForSyncOrAbort(pending, controller.signal, 1000);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
});

test("sync wait fails closed after its deadline", async () => {
  const controller = new AbortController();
  await assert.rejects(waitForSyncOrAbort(new Promise(() => {}), controller.signal, 10), /did not sync in time/);
});
