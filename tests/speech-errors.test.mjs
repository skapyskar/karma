import test from "node:test";
import assert from "node:assert/strict";
import { speechRecognitionErrorMessage } from "../src/lib/voice/speechErrors.ts";

test("speech permission failures explain the text alternative without exposing platform codes", () => {
  for (const code of ["not-allowed", "service-not-allowed"]) {
    const message = speechRecognitionErrorMessage(code);
    assert.match(message, /microphone access is blocked/i);
    assert.match(message, /type your request/i);
    assert.doesNotMatch(message, /not-allowed|service-not-allowed/i);
  }
});

test("common speech failures have useful recovery guidance", () => {
  assert.match(speechRecognitionErrorMessage("audio-capture"), /microphone.*connected|check.*microphone/i);
  assert.match(speechRecognitionErrorMessage("network"), /connection|type your request/i);
  assert.match(speechRecognitionErrorMessage("language-not-supported"), /language|type your request/i);
});

test("unknown recognizer errors are not echoed into user-facing chat", () => {
  const message = speechRecognitionErrorMessage("vendor-error: internal details 9284");
  assert.match(message, /speech recognition couldn.t start/i);
  assert.match(message, /type your request/i);
  assert.doesNotMatch(message, /vendor-error|9284|internal details/i);
});
