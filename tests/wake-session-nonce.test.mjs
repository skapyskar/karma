import test from "node:test";
import assert from "node:assert/strict";
import { clearWakeSessionNonce, createWakeSessionNonce, getWakeSessionNonce } from "../src/lib/voice/wakeSessionNonce.ts";

test("wake session nonce is a fresh cryptographic UUID", () => {
  const first = createWakeSessionNonce();
  const second = createWakeSessionNonce();
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.match(second, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.notEqual(first, second);
});

test("wake nonce survives WebView recreation and rotates on sign-out", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } } });
  try {
    const firstSession = getWakeSessionNonce();
    assert.equal(getWakeSessionNonce(), firstSession);
    clearWakeSessionNonce();
    assert.notEqual(getWakeSessionNonce(), firstSession);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  }
});
