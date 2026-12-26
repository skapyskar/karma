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

const { probeOpenRouterModel } = await import("../src/lib/assistant/openRouterProbe.ts");

test("provider probe checks chat, strict tool calling, tool-result turns and streaming without app context", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    const body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) return Response.json({ choices: [{ message: { content: "SKAR_PLAIN_OK" } }] });
    if (requests.length === 2) {
      assert.equal(body.tools[0].function.strict, true);
      assert.equal(body.tool_choice.function.name, "skar_probe");
      return Response.json({ choices: [{ message: { tool_calls: [{ id: "probe-call", type: "function",
        function: { name: "skar_probe", arguments: '{"accepted":true,"nonce":"skar-probe-v1"}' } }] } }] });
    }
    if (requests.length === 3) {
      assert.equal(body.messages.find(message => message.role === "tool").content, "SKAR_TOOL_RESULT_OK");
      return Response.json({ choices: [{ message: { content: "SKAR_TOOL_RESULT_OK" } }] });
    }
    assert.equal(body.stream, true);
    assert.equal(JSON.stringify(body).includes("Karma"), false);
    return new Response('data: {"choices":[{"delta":{"content":"SKAR_STREAM_OK"}}]}\n\ndata: [DONE]\n\n', {
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const result = await probeOpenRouterModel({ apiKey: "test-secret", model: "vendor/test-model", fetchImpl });
  assert.equal(requests.length, 4);
  assert.deepEqual(result.checks, {
    plainChat: { supported: true },
    strictToolCall: { supported: true },
    toolResultRoundTrip: { supported: true },
    streaming: { supported: true },
  });
  assert.equal(JSON.stringify(requests).includes("test-secret"), false);
  assert.equal(JSON.stringify(requests).includes("task history"), false);
});

test("probe stops after provider rejection and returns a sanitized failure code", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1 ? Response.json({ choices: [{ message: { content: "ok" } }] }) :
      Response.json({ error: { message: "private upstream detail" } }, { status: 429 });
  };
  const result = await probeOpenRouterModel({ apiKey: "test-secret", model: "vendor/test-model", fetchImpl });
  assert.equal(calls, 2);
  assert.deepEqual(result.checks.strictToolCall, { supported: false, code: "provider_rate_limited" });
  assert.equal(result.checks.toolResultRoundTrip.supported, null);
  assert.equal(JSON.stringify(result).includes("private upstream detail"), false);
});
