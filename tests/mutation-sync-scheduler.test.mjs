import test from "node:test";
import assert from "node:assert/strict";
import { createMutationSyncScheduler } from "../src/lib/offline/mutationSyncScheduler.ts";

function harness() {
  let time = 0;
  const timers = new Set();
  const calls = [];
  const scheduler = createMutationSyncScheduler(() => time, (delay, run) => {
    const timer = { at: time + delay, run };
    timers.add(timer);
    return () => timers.delete(timer);
  });
  function advance(target) {
    while (true) {
      const timer = [...timers].sort((a,b) => a.at - b.at)[0];
      if (!timer || timer.at > target) break;
      time = timer.at;
      timers.delete(timer);
      timer.run();
    }
    time = target;
  }
  return { scheduler, calls, advance, request: id => scheduler.request(id, () => calls.push([id, time])), timers };
}

test("idle does not schedule work and rapid changes produce one flush", () => {
  const h = harness();
  h.advance(60000);
  assert.equal(h.timers.size, 0);
  for (let i = 0; i < 5; i++) { h.advance(60000 + i * 100); h.request("a"); }
  h.advance(61149);
  assert.deepEqual(h.calls, []);
  h.advance(61150);
  assert.deepEqual(h.calls, [["a", 61150]]);
  h.advance(120000);
  assert.equal(h.calls.length, 1);
});

test("continuous changes cannot postpone a flush beyond three seconds", () => {
  const h = harness();
  for (let t = 0; t < 3000; t += 200) { h.advance(t); h.request("a"); }
  h.advance(2999);
  assert.equal(h.calls.length, 0);
  h.advance(3000);
  assert.deepEqual(h.calls, [["a", 3000]]);
});

test("account timers remain independent and canceled accounts never flush", () => {
  const h = harness();
  h.request("a");
  h.advance(100); h.request("b");
  h.scheduler.cancel("a");
  h.advance(850);
  assert.deepEqual(h.calls, [["b", 850]]);
  h.request("b"); h.advance(1600);
  assert.deepEqual(h.calls, [["b", 850], ["b", 1600]]);
});
