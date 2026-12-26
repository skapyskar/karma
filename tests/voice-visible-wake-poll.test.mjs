import test from "node:test";
import assert from "node:assert/strict";
import { createVisibleWakePoll } from "../src/lib/voice/visibleWakePoll.ts";

function harness(initialVisible = true) {
  let visible = initialVisible;
  const reads = [], received = [], timers = new Set();
  const poll = createVisibleWakePoll({
    visible: () => visible,
    read: () => new Promise((resolve, reject) => reads.push({resolve,reject})),
    receive: value => received.push(value),
    schedule: (run, delay) => {
      assert.equal(delay, 1000);
      timers.add(run);
      return () => timers.delete(run);
    },
  });
  return {reads, received, timers, poll, change(value) { visible=value; poll.visibilityChanged(); },
    tick() { assert.equal(timers.size, 1); const [run]=timers; timers.delete(run); run(); }};
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test("hidden wake polling schedules zero timers and starts immediately on visibility", async () => {
  const h=harness(false); h.poll.visibilityChanged();
  assert.equal(h.reads.length,0); assert.equal(h.timers.size,0);
  h.change(true); assert.equal(h.reads.length,1);
  h.reads[0].resolve("wake"); await settle();
  assert.deepEqual(h.received,["wake"]); assert.equal(h.timers.size,1);
  h.change(false); assert.equal(h.timers.size,0); h.poll.stop();
});
test("slow native read cannot stack refresh calls or timers", async () => {
  const h=harness(); h.poll.visibilityChanged();
  for(let i=0;i<100;i++) h.poll.visibilityChanged();
  assert.equal(h.reads.length,1); assert.equal(h.timers.size,0);
  h.reads[0].resolve("old"); await settle();
  assert.deepEqual(h.received,[]); assert.equal(h.reads.length,2);
  h.reads[1].resolve("fresh"); await settle();
  assert.deepEqual(h.received,["fresh"]); h.tick(); assert.equal(h.reads.length,3); h.poll.stop();
});
test("hide during native read suppresses stale result and all further hidden polls", async () => {
  const h=harness(); h.poll.visibilityChanged(); h.change(false);
  h.reads[0].resolve("private"); await settle();
  assert.deepEqual(h.received,[]); assert.equal(h.timers.size,0); assert.equal(h.reads.length,1);
  h.change(true); assert.equal(h.reads.length,2); h.poll.stop();
});
test("hide and resume during read waits for it then takes a fresh non-consuming peek", async () => {
  const h=harness(); h.poll.visibilityChanged(); h.change(false); h.change(true);
  assert.equal(h.reads.length,1); h.reads[0].resolve("stale"); await settle();
  assert.deepEqual(h.received,[]); assert.equal(h.reads.length,2);
  h.reads[1].resolve("new wake"); await settle(); assert.deepEqual(h.received,["new wake"]); h.poll.stop();
});
test("failed native read retries at normal cadence without a busy loop", async () => {
  const h=harness(); h.poll.visibilityChanged(); h.reads[0].reject(Error("bridge")); await settle();
  assert.equal(h.timers.size,1); assert.equal(h.reads.length,1); h.tick(); assert.equal(h.reads.length,2); h.poll.stop();
});
test("disposed account/session effect neither delivers nor schedules a stale callback", async () => {
  const h=harness(); h.poll.visibilityChanged(); h.poll.stop(); h.change(true);
  h.reads[0].resolve("old account"); await settle(); assert.equal(h.timers.size,0);
  assert.deepEqual(h.received,[]); assert.equal(h.reads.length,1);
});
