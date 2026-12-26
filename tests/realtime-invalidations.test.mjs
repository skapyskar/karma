import assert from "node:assert/strict";
import test from "node:test";
import { createRealtimeInvalidations } from "../src/lib/offline/realtimeInvalidations.ts";

test("subscription before startup pull needs no blind catch-up", () => {
  const r = createRealtimeInvalidations(); r.joined(); r.beginBaseline();
  assert.equal(r.takePending(), false);
});
test("subscription after startup begins requires catch-up", () => {
  const r = createRealtimeInvalidations(); r.beginBaseline(); r.joined();
  assert.equal(r.takePending(), true); assert.equal(r.takePending(), false);
});
test("broadcasts during startup remain pending and coalesce", () => {
  const r = createRealtimeInvalidations(); r.joined(); r.beginBaseline(); r.invalidate(); r.invalidate();
  assert.equal(r.takePending(), true); assert.equal(r.takePending(), false);
});
test("reconnect requires catch-up even without broadcast", () => {
  const r = createRealtimeInvalidations(); r.joined(); r.beginBaseline(); r.disconnected(); r.joined();
  assert.equal(r.takePending(), true);
});
test("duplicate subscribed notification on healthy channel does not pull", () => {
  const r = createRealtimeInvalidations(); r.joined(); r.beginBaseline(); r.joined();
  assert.equal(r.takePending(), false);
});
test("starting a baseline while disconnected cannot erase a pending invalidation", () => {
  const r = createRealtimeInvalidations(); r.joined(); r.disconnected(); r.beginBaseline();
  assert.equal(r.takePending(), true);
});
