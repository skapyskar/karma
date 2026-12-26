import test from "node:test";
import assert from "node:assert/strict";
import { shouldRetryPendingSync } from "../src/lib/offline/pendingSync.ts";
const clean = { pendingCount: 0, conflicts: [], lastFailureCode: null };
test("healthy idle accounts never trigger periodic network sync", () => {
  for (const lastFailureCode of [null, "NETWORK", "TEMPORARY_SERVER", "UNKNOWN"]) {
    assert.equal(shouldRetryPendingSync({ ...clean, lastFailureCode }, true, true), false);
  }
});
test("only actionable pending work is retried while online and visible", () => {
  const pending = { ...clean, pendingCount: 3 };
  for (const lastFailureCode of [null, "NETWORK", "TEMPORARY_SERVER"]) {
    assert.equal(shouldRetryPendingSync({ ...pending, lastFailureCode }, true, true), true);
  }
  assert.equal(shouldRetryPendingSync(pending, false, true), false);
  assert.equal(shouldRetryPendingSync(pending, true, false), false);
  assert.equal(shouldRetryPendingSync({ ...pending, conflicts: [{}] }, true, true), false);
  for (const lastFailureCode of ["AUTHENTICATION", "ACCESS_DENIED", "INVALID_RESPONSE", "UNKNOWN"]) {
    assert.equal(shouldRetryPendingSync({ ...pending, lastFailureCode }, true, true), false);
  }
});
