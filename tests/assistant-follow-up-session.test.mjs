import test from "node:test";
import assert from "node:assert/strict";
import { followUpExpiresAt, isFollowUpSessionActive, normalizeFollowUpTimeout, FOLLOW_UP_TIMEOUTS, DEFAULT_FOLLOW_UP_TIMEOUT } from "../src/lib/voice/followUpSession.ts";

test("follow-up listening uses a bounded inactivity window rather than a turn count", () => {
  const now = 10_000;
  const expiry = followUpExpiresAt(now, 60_000);
  assert.equal(expiry, now + 60_000);
  assert.equal(isFollowUpSessionActive(expiry, expiry - 1), true);
  assert.equal(isFollowUpSessionActive(expiry, expiry), false);
});

test("follow-up timeout choices are bounded and invalid preferences use the default", () => {
  assert.deepEqual(FOLLOW_UP_TIMEOUTS, [30_000, 60_000, 120_000, 300_000]);
  assert.equal(normalizeFollowUpTimeout(30_000), 30_000);
  assert.equal(normalizeFollowUpTimeout(3_600_000), DEFAULT_FOLLOW_UP_TIMEOUT);
  assert.equal(normalizeFollowUpTimeout("120000"), DEFAULT_FOLLOW_UP_TIMEOUT);
});
