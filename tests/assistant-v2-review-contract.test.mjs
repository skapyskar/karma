import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewAssistantPlan, reviewErrors } from "../src/lib/assistant/semanticReview.ts";
import { readStrictPlannerDecision } from "../src/lib/assistant/providerReply.ts";
import { assistantV2Enabled } from "../src/lib/assistant/sarvamConfig.ts";

// Generate fixture option sets from the actual review request, not a second
// production schema. Each decision still has an explicit acceptable choice.
const approved = {
  completeness: "complete",
  entities: "grounded_or_not_applicable",
  arguments: "faithful",
  negation: "preserved_or_absent",
  timing: "preserved_or_absent",
  effects: "requested_only",
  ambiguity: "clear",
};

async function runReview(mutate = () => {}) {
  return reviewAssistantPlan({
    apiKey: "synthetic",
    originalRequest: "Create a synthetic task, not a recurring habit",
    context: {},
    plan: {},
    fetcher: async (url, init) => {
      assert.equal(url, "https://api.sarvam.ai/v2/systemone");
      const body = JSON.parse(init.body);
      if (JSON.parse(body.state).reviewPhase === "targeted-corroboration") {
        return Response.json({ model: "sarvam-prism", answers: Object.fromEntries(Object.keys(body.questions).map(name =>
          [name, { type: "choice", choice: "not_corroborated", confidence: .9, probabilities: { corroborated: .1, not_corroborated: .9 } }])) });
      }
      const answers = Object.fromEntries(Object.entries(approved).map(([name, choice]) => {
        const options = Object.keys(body.questions[name].criteria);
        assert.ok(options.includes(choice));
        return [name, {
          type: "choice",
          choice,
          confidence: 0.6,
          probabilities: Object.fromEntries(options.map(option => [option, option === choice ? 0.9 : 0.1 / (options.length - 1)])),
        }];
      }));
      const payload = { model: "sarvam-prism", answers };
      mutate(payload, body);
      return Response.json(payload);
    },
  });
}

test("V2 review admits approved choices by selected probability, not confidence", async () => {
  const accepted = await runReview();
  assert.equal(accepted.ok, true);
  assert.deepEqual(reviewErrors(accepted), []);

  const uncertain = await runReview(({ answers }) => {
    answers.ambiguity.confidence = 0.99;
    answers.ambiguity.probabilities = { clear: 0.7, clarify: 0.3 };
  });
  assert.equal(uncertain.ok, true);
  assert.deepEqual(reviewErrors(uncertain), ["ambiguity: uncertain selected-option probability"]);
});

test("V2 review rejects malformed or inconsistent decision distributions", async () => {
  const cases = [
    ({ answers }) => { answers.ambiguity.probabilities.extra = 0.5; },
    ({ answers }) => { delete answers.ambiguity.probabilities.clarify; },
    ({ answers }) => { answers.ambiguity.probabilities = { clear: 0.9, clarify: 0.5 }; },
    ({ answers }) => { answers.ambiguity.probabilities = { clear: 0.1, clarify: 0.9 }; },
    ({ answers }) => { answers.ambiguity.probabilities = { clear: 1.1, clarify: -0.1 }; },
    ({ answers }) => { answers.ambiguity.probabilities = { clear: "0.9", clarify: 0.1 }; },
    ({ answers }) => { delete answers.timing; },
    ({ answers }) => { answers.extra = answers.timing; },
    ({ answers }) => { answers.ambiguity.choice = "unknown"; },
  ];
  for (const mutate of cases) {
    const invalid = await runReview(mutate);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.malformed, true);
    assert.ok(reviewErrors(invalid).length);
  }
});

test("V2 review does not authorize semantically rejected choices even with high probability", async () => {
  const rejected = await runReview(({ answers }) => {
    answers.ambiguity.choice = "clarify";
    answers.ambiguity.probabilities = { clear: 0.01, clarify: 0.99 };
  });
  assert.equal(rejected.ok, true);
  assert.deepEqual(reviewErrors(rejected), ["ambiguity: clarify"]);
});

test("V2 selected-provider gate remains Sarvam-only irrespective of default provider", () => {
  const old = { V2: process.env.KARMA_ASSISTANT_V2, provider: process.env.AI_PROVIDER };
  try {
    process.env.KARMA_ASSISTANT_V2 = "true";
    process.env.AI_PROVIDER = "sarvam";
    assert.equal(assistantV2Enabled("sarvam"), true);
    assert.equal(assistantV2Enabled("openrouter"), false);
    assert.equal(assistantV2Enabled("mock"), false);
    process.env.KARMA_ASSISTANT_V2 = "false";
    assert.equal(assistantV2Enabled("sarvam"), false);
  } finally {
    if (old.V2 === undefined) delete process.env.KARMA_ASSISTANT_V2;
    else process.env.KARMA_ASSISTANT_V2 = old.V2;
    if (old.provider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = old.provider;
  }
});


test("V2 review distinguishes prerequisite reads from unrelated effects and omitted optional arguments", async () => {
  const approvedReview = await runReview((_payload, body) => {
    assert.match(body.questions.completeness.instructions, /read only when requested or necessary/);
    assert.match(body.questions.completeness.instructions, /entity, dependency, condition, or requested output/);
    assert.match(body.questions.effects.instructions, /Reject unrelated reads, especially after a mutation is complete/);
    assert.match(body.questions.effects.instructions, /allow narrowly scoped prerequisite reads/);
    assert.match(body.questions.arguments.instructions, /Omit unrequested optional fields/);
    assert.match(body.questions.arguments.instructions, /let documented defaults apply/);
  });
  assert.equal(approvedReview.ok, true);
  assert.deepEqual(reviewErrors(approvedReview), []);

  const rejected = await runReview(({ answers }) => {
    answers.effects = { type: "choice", choice: "unwanted", confidence: 0.9, probabilities: { requested_only: 0.05, unwanted: 0.9, uncertain: 0.05 } };
    answers.arguments = { type: "choice", choice: "mismatch", confidence: 0.9, probabilities: { faithful: 0.04, mismatch: 0.9, unsupported: 0.03, uncertain: 0.03 } };
  });
  assert.equal(rejected.ok, true);
  assert.deepEqual(reviewErrors(rejected), ["arguments: mismatch", "effects: unwanted"]);
});

test("strict planner adapter rejects prose, fences, incomplete, multiple, and native tool responses", () => {
  const decision = { action: "PLAN", plan: { version: 1, objective: "One task", userConstraints: [],
    constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
      { id: "create", capabilityId: "tasks.create", input: { title: "Gym bag" }, dependsOn: [] },
    ] } };
  const raw = JSON.stringify(decision);
  const envelope = (content, finish_reason = "stop", additions = {}) => ({
    choices: [{ finish_reason, message: { role: "assistant", content, ...additions } }],
  });
  assert.deepEqual(readStrictPlannerDecision(envelope(raw)), decision);
  for (const rejected of [
    envelope("Here is the plan: " + raw), envelope("```json\n" + raw + "\n```"),
    envelope(raw.slice(0, -1), "length"), envelope(raw, "length"), envelope(raw, "content_filter"),
    envelope(raw, undefined, { tool_calls: [{ id: "unexpected", type: "function",
      function: { name: "execute_workflow_plan", arguments: raw } }] }),
    envelope(raw, "stop", { function_call: { name: "execute_workflow_plan", arguments: raw } }),
    envelope(raw, "stop", { refusal: "No" }), envelope(raw, "stop", { role: "user" }),
    envelope('{"action":"ANSWER","__proto__":{"approved":true}}'),
    { choices: [envelope(raw).choices[0], envelope(raw).choices[0]] },
  ]) assert.equal(readStrictPlannerDecision(rejected), undefined);
});


test("V2 merged safe classes preserve negative labels and the 0.8 selected-probability gate", async () => {
  const safe = await runReview((_payload, body) => {
    assert.deepEqual(Object.keys(body.questions.entities.criteria), ["grounded_or_not_applicable", "mismatch", "ambiguous", "unresolved"]);
    assert.deepEqual(Object.keys(body.questions.negation.criteria), ["preserved_or_absent", "violated", "uncertain"]);
    assert.deepEqual(Object.keys(body.questions.timing.criteria), ["preserved_or_absent", "mismatch", "ambiguous"]);
  });
  assert.equal(safe.ok, true);
  assert.deepEqual(reviewErrors(safe), []);
  const uncertain = await runReview(({ answers }) => {
    answers.timing.probabilities = { preserved_or_absent: 0.79, mismatch: 0.1, ambiguous: 0.11 };
  });
  assert.equal(uncertain.ok, true);
  assert.deepEqual(reviewErrors(uncertain), ["timing: uncertain selected-option probability"]);
  const unsafe = await runReview(({ answers }) => {
    answers.entities = { type: "choice", choice: "mismatch", confidence: 0.92, probabilities: { grounded_or_not_applicable: 0.02, mismatch: 0.92, ambiguous: 0.03, unresolved: 0.03 } };
    answers.negation = { type: "choice", choice: "violated", confidence: 0.92, probabilities: { preserved_or_absent: 0.04, violated: 0.92, uncertain: 0.04 } };
  });
  assert.equal(unsafe.ok, true);
  assert.deepEqual(reviewErrors(unsafe), ["entities: mismatch", "negation: violated"]);
});
