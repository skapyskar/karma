import test from "node:test";
import assert from "node:assert/strict";
import { canDismissCompactSurface } from "../src/lib/assistant/compactSurface.ts";
const idle = { compact: true, closing: false, busy: false, thinking: false, wakePending: false, mutations: [] };
test("compact surface can be dismissed only in compact mode", () => {
  assert.equal(canDismissCompactSurface(idle), true);
  assert.equal(canDismissCompactSurface({ ...idle, compact: false }), false);
});
test("compact surface cannot dismiss while processing or acknowledging a wake", () => {
  for (const flag of ["closing", "busy", "thinking", "wakePending"]) assert.equal(canDismissCompactSurface({ ...idle, [flag]: true }), false);
});
test("compact surface blocks every active mutation but permits cleared mutation state", () => {
  assert.equal(canDismissCompactSurface({ ...idle, mutations: [null, false, "approval-id"] }), false);
  assert.equal(canDismissCompactSurface({ ...idle, mutations: [null, false, undefined] }), true);
});
