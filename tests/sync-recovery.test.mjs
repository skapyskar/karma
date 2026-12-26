import test from "node:test";
import assert from "node:assert/strict";
import { classifySyncFailure, createSyncRecovery } from "../src/lib/offline/syncRecovery.ts";

test("native bridge errors retain safe failure categories", () => {
  for (const message of ["Karma network queue is busy", "Karma background network queue is busy",
    "Karma request cancelled or expired before dispatch", "Karma network request failed", "Offline"]) {
    assert.equal(classifySyncFailure({ message }), "NETWORK", message);
    assert.equal(classifySyncFailure(new Error(message)), "NETWORK", message);
  }
  assert.equal(classifySyncFailure({ message: "Karma session is changing" }), "AUTHENTICATION");
  assert.equal(classifySyncFailure(new Error("Pull failed (HTTP 403)")), "ACCESS_DENIED");
  assert.equal(classifySyncFailure(new Error("Pull failed (HTTP 429)")), "TEMPORARY_SERVER");
  assert.equal(classifySyncFailure(new Error("Invalid page cursor")), "INVALID_RESPONSE");
});

test("fast recovery is coalesced, bounded and resettable", () => {
  let pending, calls = 0;
  const delays = [];
  const recovery = createSyncRecovery((delay, run) => {
    delays.push(delay); pending = run;
    return () => { pending = undefined; };
  }, () => { calls++; }, () => 0);
  for (let i = 0; i < 4; i++) {
    recovery.failed("NETWORK"); recovery.failed("TEMPORARY_SERVER");
    const run = pending; pending = undefined; run();
  }
  recovery.failed("NETWORK");
  assert.deepEqual(delays, [3000, 6000, 12000, 24000]);
  assert.equal(calls, 4); assert.equal(pending, undefined);
  recovery.reset(); recovery.failed("NETWORK");
  assert.equal(delays.at(-1), 3000);
  recovery.failed("AUTHENTICATION"); assert.equal(pending, undefined);
  recovery.failed("ACCESS_DENIED"); recovery.failed("LOCAL_STORAGE");
  assert.equal(delays.length, 5);
});
