import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldUseV2SemanticRouting } from "../src/lib/assistant/clientPlannerRouting.ts";

test("authenticated V2 routing does not inspect utterance language or domain", () => {
  for (const message of [
    "ए टास्क जिम को टियर ए बना दो प्लीज",
    "Set Gym to tier A",
    "Create DSA and OS; after my timer finishes show tomorrow's schedule",
    "यदि शाम को समय हो तो मेरी क्लास का प्लान बनाओ",
    "আমার কাজটা সম্পূর্ণ করো",
  ]) {
    // The function intentionally has no message input: words and script cannot
    // alter selection of the semantic planner for an ordinary online turn.
    assert.equal(shouldUseV2SemanticRouting({onlineEnabled:true,v2PlannerEnabled:true}),true,message);
  }
  for (const mode of [false,undefined]) assert.equal(shouldUseV2SemanticRouting({onlineEnabled:true,v2PlannerEnabled:mode}),false);
  assert.equal(shouldUseV2SemanticRouting({onlineEnabled:false,v2PlannerEnabled:true}),false);
  assert.equal(shouldUseV2SemanticRouting({onlineEnabled:true,v2PlannerEnabled:true,explicitLocalChoice:true}),false);
  assert.equal(shouldUseV2SemanticRouting({onlineEnabled:true,v2PlannerEnabled:true,explicitReviewedProtocol:true}),false);
});

test("shared actual device/web UI bypasses legacy intent gates without bypassing explicit controls or changing the transcript",()=>{
  const ui = readFileSync(new URL("../src/app/dashboard/components/VoiceAssistantDock.tsx", import.meta.url),"utf8");
  for(const gate of [
    "const compositionCreation = clarifiedCreation ?? (!v2SemanticRouting",
    "const unsupportedCondition = !v2SemanticRouting",
    "const workflow = !v2SemanticRouting",
    "const batchRequest = !v2SemanticRouting",
    "const actionQuestion = !v2SemanticRouting",
    "const namedRequest = v2SemanticRouting ? null",
    "const needsCompletionPlan = !v2SemanticRouting",
    "const localInterpretation = v2SemanticRouting ? null",
    "const habitWorkflowDraft = v2SemanticRouting ? null",
    "if (!v2SemanticRouting && isReminderRequest(phrase))",
    "const parsedDeviceControl = v2SemanticRouting ? null",
    "const route = v2SemanticRouting ? { route: simpleLocalControl",
    "message: v2SemanticRouting || clarificationId ? trimmed",
  ]) assert.ok(ui.includes(gate),gate);
  assert.match(ui,/explicitReviewedProtocol: explicitReviewProtocol !== null/);
  assert.match(ui,/if \(confirmingCompletion \|\| completionControlRequest \|\| namedRequest/);
  assert.match(ui,/latestPendingApprovals\.length === 1 && approvalFollowUp/);
  assert.match(ui,/message: v2SemanticRouting \|\| clarificationId \? trimmed : clarifiedCreationRequest \?\? trimmed, sourceLanguageCode, history/);
  assert.match(ui,/reason: "server-selected-v2"/);
});
