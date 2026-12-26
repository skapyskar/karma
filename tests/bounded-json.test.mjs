import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedJson } from "../src/lib/boundedJson.ts";
const req = (body, headers = {}) => new Request("http://localhost/test", { method: "POST", body, headers });
test("bounded JSON accepts an object including UTF-8", async () => {
  assert.deepEqual(await readBoundedJson(req('{"name":"é"}')), { body: { name: "é" } });
});
test("bounded JSON rejects invalid objects and oversized declared bodies", async () => {
  for (const body of ["null", "[]", "1", "{bad"]) assert.deepEqual(await readBoundedJson(req(body)), { status: 400 });
  assert.deepEqual(await readBoundedJson(req("{}", { "content-length": "9999" })), { status: 413 });
});
test("bounded JSON enforces actual streamed bytes without length header", async () => {
  assert.deepEqual(await readBoundedJson(req('{"name":"é"}'), 12), { status: 413 });
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(20)); controller.close(); } });
  const request = new Request("http://localhost/test", { method: "POST", body: stream, duplex: "half" });
  assert.deepEqual(await readBoundedJson(request, 10), { status: 413 });
});
