import test from "node:test";
import assert from "node:assert/strict";
import { isToolBatchWithinBudget, MAX_PROVIDER_ROUNDS_PER_TURN } from "../src/lib/assistant/providerBudget.ts";

test("provider action batches are accepted only when the whole batch fits the per-turn budget", () => {
  assert.equal(isToolBatchWithinBudget(0, 8), true);
  assert.equal(isToolBatchWithinBudget(7, 1), true);
  assert.equal(isToolBatchWithinBudget(7, 2), false);
  assert.equal(isToolBatchWithinBudget(9, 0), false);
  assert.equal(isToolBatchWithinBudget(-1, 1), false);
  assert.equal(isToolBatchWithinBudget(0, 1.5), false);
});

test("provider follow-up calls use a small explicit round budget", () => {
  assert.equal(MAX_PROVIDER_ROUNDS_PER_TURN, 3);
});
