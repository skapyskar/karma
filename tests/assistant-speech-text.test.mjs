import test from "node:test";
import assert from "node:assert/strict";
import { splitSpeechText } from "../src/lib/voice/speechText.ts";
import { reviewablePartialTranscript, MAX_REVIEWABLE_PARTIAL_TRANSCRIPT } from "../src/lib/voice/speechEndpoint.ts";

test("long speech is split at sentence boundaries without dropping words", () => {
  const input = `${"First complete sentence. ".repeat(8)}${"Second complete sentence! ".repeat(7)}`;
  const chunks = splitSpeechText(input, 90);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 90));
  assert.equal(chunks.join(" "), input.trim().replace(/\s+/g, " "));
  assert.ok(chunks.slice(0, -1).every(chunk => /[.!?]$/.test(chunk)));
});

test("oversized sentences split on whitespace and preserve the full text", () => {
  const input = `${"word ".repeat(50)}tail`;
  const chunks = splitSpeechText(input, 64);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 64));
  assert.equal(chunks.join(" "), input.trim().replace(/\s+/g, " "));
  assert.ok(chunks.every(chunk => !chunk.startsWith(" ") && !chunk.endsWith(" ")));
});

test("speech chunking handles blank input, long tokens, and invalid limits", () => {
  assert.deepEqual(splitSpeechText("  \n "), []);
  assert.deepEqual(splitSpeechText("hello world"), ["hello world"]);
  const token = "x".repeat(100);
  assert.deepEqual(splitSpeechText(token, 40), [token.slice(0, 40), token.slice(40, 80), token.slice(80)]);
  assert.throws(() => splitSpeechText("hello", 10), RangeError);
});

test("uncertain speech partials are bounded for review and empty values are rejected", () => {
  assert.equal(reviewablePartialTranscript("  move the task to  "), "move the task to");
  assert.equal(reviewablePartialTranscript(" \n "), null);
  assert.equal(reviewablePartialTranscript(null), null);
  assert.equal(reviewablePartialTranscript("x".repeat(500)).length, MAX_REVIEWABLE_PARTIAL_TRANSCRIPT);
});
