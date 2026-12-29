import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { ASSISTANT_REQUEST_MAX_BYTES, validateAssistantRequest } = await import("../src/lib/assistant/requestValidation.ts");
const requestId = "request-12345678";

test("request validation bounds history, validates role/content and preserves scene data", () => {
  const history = Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `turn ${index}` }));
  const result = validateAssistantRequest(JSON.stringify({ requestId, message: "List my tasks", history, scene: { screen: "tasks" } }));
  assert.equal(result.valid, true);
  assert.equal(result.value.history.length, 9);
  assert.equal(result.value.history[0].content, "turn 3");
  assert.deepEqual(result.value.scene, { screen: "tasks" });
});

test("request validation rejects malformed JSON, missing messages and invalid history", () => {
  assert.equal(validateAssistantRequest("{").status, 400);
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: " " })).status, 400);
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "hello", history: [{ role: "system", content: "bad" }] })).status, 400);
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "x".repeat(5001) })).status, 400);
  assert.equal(validateAssistantRequest(JSON.stringify({ message: "hello" })).status, 400);
});

test("request validation applies a UTF-8 byte limit", () => {
  const raw = JSON.stringify({ requestId, message: "💚".repeat(ASSISTANT_REQUEST_MAX_BYTES) });
  assert.equal(validateAssistantRequest(raw).status, 413);
});

test("request validation accepts bounded extracted timetable text without raising the typed prompt limit", () => {
  const result = validateAssistantRequest(JSON.stringify({ requestId, message: "Import the attached timetable into habits",
    attachment: { name: "registration.pdf", text: "BCSE301L - Software Engineering\nVL2026270500832 F2 - SJT423" } }));
  assert.equal(result.valid, true);
  assert.deepEqual(result.value.attachment, { name: "registration.pdf", text: "BCSE301L - Software Engineering\nVL2026270500832 F2 - SJT423" });
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "Import this", attachment: { name: "../private.pdf", text: "A" } })).valid, false);
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "Import this", attachment: { name: "table.png", text: "x".repeat(40_001) } })).valid, false);
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "Import this", attachment: { name: "table.png", text: " " } })).valid, false);
});

test('admission deadline is optional and accepts only a positive safe integer', () => {
  const base={requestId,message:'hello'};
  assert.equal(validateAssistantRequest(JSON.stringify(base)).valid,true);
  assert.equal(validateAssistantRequest(JSON.stringify({...base,startBefore:Date.now()+20_000})).valid,true);
  for(const startBefore of [0,-1,1.5,'123',null]) assert.equal(validateAssistantRequest(JSON.stringify({...base,startBefore})).valid,false);
});

test("voice language metadata accepts documented Saaras codes and rejects unknown codes", () => {
  const valid = validateAssistantRequest(JSON.stringify({ requestId, message: "native transcript", sourceLanguageCode: "as-IN" }));
  assert.equal(valid.valid, true);
  assert.equal(valid.value.sourceLanguageCode, "as-IN");
  assert.equal(validateAssistantRequest(JSON.stringify({ requestId, message: "native transcript", sourceLanguageCode: "xx-XX" })).valid, false);
});
