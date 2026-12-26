import test from "node:test";
import assert from "node:assert/strict";
import { adjustFocusSession, focusStartBlock, normalizeFocusSession, remainingFocusSeconds } from "../src/lib/assistant/focusSession.ts";

test("focus session restores running time from its absolute deadline after restart", () => {
  const session = normalizeFocusSession({ durationSeconds: 1500, remainingSeconds: 1450, endsAt: 106_000, paused: false }, 101_000);
  assert.deepEqual(session, { durationSeconds: 1500, remainingSeconds: 5, endsAt: 106_000, paused: false });
  assert.equal(remainingFocusSeconds(session, 104_100), 2);
});

test("focus session preserves a paused remainder and rejects invalid or expired snapshots", () => {
  assert.deepEqual(normalizeFocusSession({ durationSeconds: 900, remainingSeconds: 480, endsAt: null, paused: true }, 5),
    { durationSeconds: 900, remainingSeconds: 480, endsAt: null, paused: true });
  assert.equal(normalizeFocusSession({ durationSeconds: 59, remainingSeconds: 20, endsAt: null, paused: false }), null);
  assert.equal(normalizeFocusSession({ durationSeconds: 11_000, remainingSeconds: 20, endsAt: null, paused: true }), null);
  assert.deepEqual(normalizeFocusSession({ durationSeconds: 300, remainingSeconds: 30, endsAt: 50, paused: false }, 50),
    { durationSeconds: 300, remainingSeconds: 0, endsAt: null, paused: false });
});

test("focus task association survives restoration, expiry and duration changes", () => {
  const running = normalizeFocusSession({ durationSeconds: 1500, remainingSeconds: 1200, endsAt: 106_000, paused: false,
    taskId: "task-1", taskTitle: "DBMS" }, 101_000);
  assert.deepEqual(running, { durationSeconds: 1500, remainingSeconds: 5, endsAt: 106_000, paused: false,
    taskId: "task-1", taskTitle: "DBMS" });
  assert.deepEqual(adjustFocusSession(running, 300, 102_000), { durationSeconds: 1800, remainingSeconds: 304,
    endsAt: 406_000, paused: false, taskId: "task-1", taskTitle: "DBMS" });
  assert.deepEqual(normalizeFocusSession({ durationSeconds: 300, remainingSeconds: 30, endsAt: 50, paused: false,
    taskId: "task-1", taskTitle: "DBMS" }, 50), { durationSeconds: 300, remainingSeconds: 0, endsAt: null, paused: false,
    taskId: "task-1", taskTitle: "DBMS" });
});

test("focus timer adjustments preserve running or paused state and enforce duration bounds", () => {
  const running = { durationSeconds: 1500, remainingSeconds: 900, endsAt: 1_900_000, paused: false };
  assert.deepEqual(adjustFocusSession(running, 300, 1_000_000), {
    durationSeconds: 1800, remainingSeconds: 1200, endsAt: 2_200_000, paused: false,
  });
  const paused = { durationSeconds: 900, remainingSeconds: 300, endsAt: null, paused: true };
  assert.deepEqual(adjustFocusSession(paused, -180, 1_000_000), {
    durationSeconds: 720, remainingSeconds: 120, endsAt: null, paused: true,
  });
  assert.deepEqual(adjustFocusSession(paused, 600, 1_000_000), {
    durationSeconds: 1500, remainingSeconds: 900, endsAt: null, paused: true,
  });
  assert.equal(adjustFocusSession({ durationSeconds: 10_800, remainingSeconds: 100, endsAt: 1_100_000, paused: false }, 60, 1_000_000), null);
  assert.equal(adjustFocusSession({ durationSeconds: 900, remainingSeconds: 300, endsAt: null, paused: true }, -180, 1_000_000).remainingSeconds, 120);
  assert.equal(adjustFocusSession({ durationSeconds: 900, remainingSeconds: 300, endsAt: null, paused: false }, 60, 1_000_000), null);
});

test("starting focus distinguishes live, paused and expired sessions", () => {
  const session = { durationSeconds: 1500, remainingSeconds: 900, endsAt: 2000, paused: false };
  assert.equal(focusStartBlock(session, 1500, 1000), "running");
  assert.equal(focusStartBlock(session, 1500, 2000), null);
  assert.equal(focusStartBlock({ ...session, endsAt: null, paused: true }, 1500, 2000), "paused");
  assert.equal(focusStartBlock({ ...session, endsAt: null, paused: false }, 1500, 2000), null);
  assert.equal(focusStartBlock(session, 59, 1000), "invalid-duration");
  assert.equal(focusStartBlock(session, 10801, 1000), "invalid-duration");
});
