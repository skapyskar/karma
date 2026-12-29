import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedProviderJson } from "../src/lib/assistant/boundedProviderBody.ts";

const encoder = new TextEncoder();
const active = () => new AbortController().signal;
test("strict provider JSON reader preserves streamed UTF-8 and rejects malformed or oversized bodies", async () => {
  const payload = { choices: [{ message: { content: "नमस्ते" } }] };
  const bytes = encoder.encode(JSON.stringify(payload));
  const streamed = new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(new Uint8Array([byte])); c.close(); } }));
  assert.deepEqual(await readBoundedProviderJson(streamed, active(), bytes.length), payload);
  assert.equal(await readBoundedProviderJson(new Response("{broken"), active(), 32), null);
  assert.equal(await readBoundedProviderJson(new Response("{}", { headers: { "content-length": "1024" } }), active(), 32), null);
  assert.equal(await readBoundedProviderJson(new Response("{\"long\":\"abcdef\"}"), active(), 8), null);
});
test("abort after headers cancels the stalled body and never accepts partial JSON", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const response = new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode('{"action":"PLAN"')); }, cancel() { cancelled = true; } }));
  const result = readBoundedProviderJson(response, controller.signal, 1024);
  controller.abort();
  assert.equal(await result, null);
  assert.equal(cancelled, true);
});
