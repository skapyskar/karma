import test from "node:test";
import assert from "node:assert/strict";
import { createRuleRefreshGate } from "../src/lib/offline/ruleRefreshGate.ts";
test("rule reads deduplicate, remain fresh, and expire", async () => {
  let time = 0, calls = 0; const gate = createRuleRefreshGate(() => time, 60_000);
  const fetcher = async () => ++calls;
  assert.deepEqual(await Promise.all([gate.read(fetcher),gate.read(fetcher)]), [1,1]);
  time = 59_999; assert.equal(await gate.read(fetcher), 1);
  time = 60_000; assert.equal(await gate.read(fetcher), 2);
});
test("rule invalidation supersedes a pending response and failures back off", async () => {
  let time = 0; const gate = createRuleRefreshGate(() => time);
  let finish; const old = gate.read(() => new Promise(r => { finish = r; })); await Promise.resolve();
  gate.invalidate(); assert.equal(await gate.read(async () => "new"), "new"); finish("old"); assert.equal(await old, null);
  assert.equal(await gate.read(async () => "wrong"), "new");
  gate.invalidate(); assert.equal(await gate.read(async () => { throw Error("network"); }), null);
  assert.equal(await gate.read(async () => "retry"), null); time = 5000; assert.equal(await gate.read(async () => "retry"), "retry");
});
