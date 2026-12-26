import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });

const { unsupportedSensitiveActionReply, unsupportedSensitiveRequestReply } = await import("../src/lib/assistant/securityPolicy.ts");

test("unsupported account, credential, security-setting and payment actions stop before model submission", () => {
  for (const request of ["delete my account", "Could you reset my password?", "save this API key", "turn off 2FA", "pay the invoice", "transfer funds"]) {
    const reply = unsupportedSensitiveActionReply(request);
    assert.match(reply ?? "", /haven’t sent this request to online AI or changed anything/i, request);
    assert.match(reply ?? "", /never paste a password or API key/i, request);
  }
});

test("credential-looking values are blocked even when the user did not ask to perform an account action", () => {
  for (const request of [
    "Here is my API key: sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789",
    "My password is correct-horse-battery-staple",
    "AIza123456789012345678901234567890123456",
  ]) {
    assert.match(unsupportedSensitiveActionReply(request) ?? "", /looks like it contains a password, API key, or access token/i);
  }
});

test("provider requests are blocked when secret material appears in history or extracted attachment text", () => {
  assert.match(unsupportedSensitiveRequestReply({ message: "help me with this", history: ["my old API key is sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789"] }) ?? "", /haven’t sent (?:this request|it)/i);
  assert.match(unsupportedSensitiveRequestReply({ message: "import this schedule", history: [], attachmentText: "Access token: super-secret-token-value" }) ?? "", /haven’t sent (?:this request|it)/i);
});

test("questions and unrelated task requests are not mistaken for sensitive account actions", () => {
  for (const request of ["How do I reset my password?", "What is an API key?", "remind me to pay rent", "delete my Software Engineering task"]) {
    assert.equal(unsupportedSensitiveActionReply(request), null, request);
  }
});
