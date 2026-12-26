import assert from "node:assert/strict";
import test from "node:test";
import { makeClientProof, validClientProof, protectedDevicePath, setDevicePolicy, setDeviceProof, setDeviceWritable, assertDeviceWritable, clearDeviceProof } from "../src/lib/activeDeviceClient.ts";
test("client proof expires conservatively on either clock", () => {
  const proof = makeClientProof("a", "key", "lease", 100, 200);
  assert.equal(validClientProof(proof, 80_099, 80_199), true);
  assert.equal(validClientProof(proof, 80_100, 200), false);
  assert.equal(validClientProof(proof, 100, 80_200), false);
});
test("local writes are disabled during acquisition, switching and ownership loss", () => {
  setDevicePolicy(true);
  try {
    assert.throws(() => assertDeviceWritable("a"));
    setDeviceProof(makeClientProof("a", "key", "lease", Date.now(), performance.now()));
    assert.throws(() => assertDeviceWritable("a"));
    setDeviceWritable(true);
    assert.doesNotThrow(() => assertDeviceWritable("a"));
    assert.throws(() => assertDeviceWritable("b"));
    clearDeviceProof();
    assert.throws(() => assertDeviceWritable("a"));
  } finally { setDevicePolicy(false); }
});
test("auth and ownership control requests remain separate from protected data APIs", () => {
  for (const path of ["/api/mobile/health", "/api/session/active-device", "/api/auth/session", "/api/auth/mobile-logout"]) assert.equal(protectedDevicePath(path), false);
  for (const path of ["/api/sync/pull", "/api/tasks/create", "/api/auth/complete-profile", "/api/assistant/chat"]) assert.equal(protectedDevicePath(path), true);
});
