import test from "node:test";
import assert from "node:assert/strict";
import { spokenOutcomeSummary, cleanSpokenText } from "../src/lib/voice/spokenSummary.ts";

test("spoken action summaries prefer verified receipts over model claims", () => {
  assert.equal(spokenOutcomeSummary({ reply: "Everything is done", committedReceipts: ["Saved the task priority."] }), "Saved the task priority.");
  assert.match(spokenOutcomeSummary({ reply: "Done", approvalPending: true }), /review/);
  assert.match(spokenOutcomeSummary({ reply: "Done", workflowStatus: "OUTCOME_UNKNOWN" }), /can’t confirm/);
  assert.match(spokenOutcomeSummary({ reply: "Everything completed", workflowStatus: "PARTIALLY_COMMITTED" }), /can’t confirm that every requested action finished/);
  assert.match(spokenOutcomeSummary({ reply: "Done", deviceConfirmed: true }), /state was confirmed/);
});

test("spoken text strips implementation identifiers, links and JSON fragments", () => {
  const summary = cleanSpokenText("Saved task 6f2c5a70-5648-4fd1-bd27-1c2a054ad8ce. https://example.test {\"raw\":true}");
  assert.equal(summary.includes("6f2c5a70"), false);
  assert.equal(summary.includes("https://"), false);
  assert.equal(summary.includes("raw"), false);
});
