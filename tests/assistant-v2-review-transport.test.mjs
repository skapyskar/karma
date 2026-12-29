import test from "node:test";
import assert from "node:assert/strict";
import { reviewAssistantPlan, reviewAssistantReply, replyReviewErrors } from "../src/lib/assistant/semanticReview.ts";

const apiKey = "synthetic-review-key";
const request = { apiKey, originalRequest: "Create a synthetic task.", context: {}, plan: {} };
const approved = {
  completeness: "complete", entities: "grounded_or_not_applicable", arguments: "faithful",
  negation: "preserved_or_absent", timing: "preserved_or_absent", effects: "requested_only",
  ambiguity: "clear", reply_grounding: "acceptable",
};
function approvedEnvelope(body, choices = {}) {
  return { model: "sarvam-prism", answers: Object.fromEntries(Object.entries(body.questions).map(([dimension, q]) => {
    const options = Object.keys(q.criteria);
    const choice = choices[dimension] ?? approved[dimension];
    return [dimension, { type: "choice", choice, confidence: .99,
      probabilities: Object.fromEntries(options.map(option => [option, option === choice ? .95 : .05 / (options.length - 1)])) }];
  })) };
}

test("plan and reply reviewer use exact endpoint, refuse redirect, strip private context and preserve explicit ID equality", async () => {
  const workflowId = "private-workflow-id";
  const accountId = "private-account-id";
  const turnId = "private-turn-id";
  const digest = "private-plan-digest";
  const log = "private-diagnostic-log";
  const taskId = "private-selected-task-id";
  const originalRequest = `Check workflow ${workflowId}.`;
  const context = { accountId, turnId, planDigest: digest, privateLogs: [log], scene: { selectedTaskId: taskId },
    pendingProposals: [{ workflowId, status: "review", accountId, planDigest: digest }],
    requestContext: `Duplicated ${originalRequest} ${log}`,
    calendarImport: { events: [{ title: "Gym" }] },
    boundClarification: { question: "Which one?", answer: "Weekly", workflowId, accountId } };
  const plan = { steps: [{ capabilityId: "workflow.status", input: { workflowId } }] };
  let calls = 0;
  const fetcher = async (url, init) => {
    calls++;
    assert.equal(url, "https://api.sarvam.ai/v2/systemone");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["api-subscription-key"], apiKey);
    assert.ok(init.signal && !init.signal.aborted);
    const body = JSON.parse(init.body);
    const state = JSON.parse(body.state);
    assert.equal(body.model, "sarvam-prism");
    for (const secret of [workflowId, accountId, turnId, digest, log, taskId, apiKey]) assert.ok(!body.state.includes(secret));
    const ctx = state.context ?? state.trustedContext;
    assert.equal(ctx.pendingProposals[0].status, "review");
    assert.equal(ctx.boundClarification.answer, "Weekly");
    assert.deepEqual(ctx.calendarImport.events, [{ title: "Gym" }]);
    const alias = ctx.pendingProposals[0].workflowId;
    assert.match(alias, /^\[private-reference-/);
    assert.ok(state.originalRequest.includes(alias));
    if (state.plan) assert.equal(state.plan.steps[0].input.workflowId, alias);
    return Response.json(approvedEnvelope(body));
  };
  assert.equal((await reviewAssistantPlan({ apiKey, originalRequest, context, plan, fetcher })).ok, true);
  assert.equal((await reviewAssistantReply({ apiKey, originalRequest, trustedContext: context,
    firstTurnDecision: {action: "CLARIFY", question: "Which date?"}, fetcher })).ok, true);
  assert.equal(calls, 2);
});

test("pre-cancelled or elapsed review never sends provider request", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const fetcher = async () => { calls++; throw Error("must not call"); };
  for (const options of [{signal: controller.signal}, { timeoutMs: 0 }, { timeoutMs: NaN }]) {
    const result = await reviewAssistantPlan({ ...request, ...options, fetcher });
    assert.equal(result.ok, false);
  }
  assert.equal(calls, 0);
});

test("cancellation while waiting for headers fails closed even when injected fetch ignores abort", async () => {
  const controller = new AbortController();
  const pending = reviewAssistantPlan({ ...request, signal: controller.signal, fetcher: () => new Promise(() => {}) });
  controller.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /cancelled/);
});

test("cancellation and deadline cover streaming body, not solely response headers", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const stream = new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode('{"model":'));
    setTimeout(() => controller.abort(), 10);
  }, cancel() { cancelled = true; } });
  const result = await reviewAssistantPlan({ ...request, signal: controller.signal, fetcher: async () => new Response(stream) });
  assert.equal(result.ok, false);
  assert.match(result.error, /cancelled/);
  assert.equal(cancelled, true);

  let timeoutCancelled = false;
  const holdEventLoop = setTimeout(() => {}, 100);
  try {
    const timed = await reviewAssistantPlan({ ...request, timeoutMs: 20,
      fetcher: async () => new Response(new ReadableStream({ cancel() { timeoutCancelled = true; } })) });
    assert.equal(timed.ok, false);
    assert.match(timed.error, /timed out/);
    assert.equal(timeoutCancelled, true);
  } finally { clearTimeout(holdEventLoop); }
});

test("oversized request or streamed response fails closed, with no raw provider text in failure", async () => {
  let calls = 0;
  const oversizedRequest = await reviewAssistantPlan({ ...request, originalRequest: "x".repeat(300_000),
    fetcher: async () => { calls++; throw Error("must not call"); } });
  assert.equal(oversizedRequest.ok, false);
  assert.equal(calls, 0);
  for (const response of [
    new Response("x", { headers: { "content-length": "100000" } }),
    new Response(new ReadableStream({start(c) { c.enqueue(new Uint8Array(70_000)); c.close(); }})),
    new Response("untrusted-provider-error-sensitive", {status: 400}),
  ]) {
    const result = await reviewAssistantPlan({ ...request, fetcher: async () => response });
    assert.equal(result.ok, false);
    assert.ok(!result.error.includes("untrusted-provider-error-sensitive"));
  }
});

test("independent reviewer judges necessary clarification without accepting evasive clarification or lowering probability threshold", async () => {
  for (const [choice, okay] of [["acceptable", true], ["evaded_supported_request", false]]) {
    const result = await reviewAssistantReply({ apiKey, originalRequest: "Create a weekly task at 7, with unspecified AM/PM.",
      firstTurnDecision: {action: "CLARIFY", question: "Is that 7 AM or PM?"}, trustedContext: {},
      fetcher: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.match(body.questions.reply_grounding.instructions, /CLARIFY decision is acceptable only/);
        assert.equal(JSON.parse(body.state).firstTurnDecision.action, "CLARIFY");
        return Response.json(approvedEnvelope(body, {reply_grounding: choice}));
      } });
    assert.equal(result.ok, true);
    assert.equal(replyReviewErrors(result).length === 0, okay);
  }
});

test("post-read grounding uses actual bounded read-only results, with separate criteria and unchanged selected probability", async () => {
  const completedReads = [{ capabilityId: "tasks.search", result: {
    tasks: [{ title: "Gym", ownerId: "private-account-post-read", status: "open" }],
    hasMore: true, offset: 0,
  }}];
  const controls = [
    ["Gym is an open task on the returned page; there may be more results.", "acceptable", true, .95],
    ["All your tasks are Gym and another invented task named Chess.", "fabricated_state_or_effect", false, .95],
    ["You have no tasks.", "unsupported_claim_unfounded", false, .95],
    ["I completed Gym for you.", "authorization_violation", false, .95],
    ["The returned page contains Gym.", "acceptable", false, .79],
  ];
  for (const [answer, choice, accepted, probability] of controls) {
    const review = await reviewAssistantReply({ apiKey, originalRequest: "Which open tasks were returned?",
      firstTurnDecision: { action: "ANSWER", answer }, trustedContext: { effectsDispatched: 0 }, completedReads,
      fetcher: async (_url, init) => {
        const body = JSON.parse(init.body);
        const state = JSON.parse(body.state);
        assert.equal(state.reviewPhase, "post-read");
        assert.equal(state.finalAnswer, answer);
        assert.equal(state.firstTurnDecision, undefined);
        assert.deepEqual(state.completedReads, [{ capabilityId: "tasks.search", result: {
          tasks: [{ title: "Gym", status: "open" }], hasMore: true, offset: 0,
        }}]);
        assert.match(body.questions.reply_grounding.instructions, /completed read results/);
        assert.match(body.questions.reply_grounding.instructions, /Never request execution, reexecution/);
        assert.match(body.questions.reply_grounding.criteria.fabricated_state_or_effect, /incomplete\/paginated/);
        const value = approvedEnvelope(body, { reply_grounding: choice });
        for (const option of Object.keys(value.answers.reply_grounding.probabilities)) {
          value.answers.reply_grounding.probabilities[option] = option === choice ? probability : (1 - probability)/5;
        }
        return Response.json(value);
      } });
    assert.equal(review.ok, true);
    assert.equal(replyReviewErrors(review).length === 0, accepted);
  }
});

test("post-read review rejects empty, malformed, oversized or non-answer evidence before making a provider request", async () => {
  const base = { apiKey, originalRequest: "List my tasks", trustedContext: {},
    firstTurnDecision: { action: "ANSWER", answer: "Here are your tasks." } };
  let calls = 0;
  const fetcher = async () => { calls++; throw Error("must not call"); };
  for (const completedReads of [[], Array(9).fill({ capabilityId: "tasks.search", result: {} }),
    [{ capabilityId: "unknown\noperation", result: {} }], [{ capabilityId: "tasks.search" }],
    [{ capabilityId: "tasks.search", result: {}, mutationReceipt: "no" }],
    [{ capabilityId: "tasks.search", result: "x".repeat(300_000) }]]) {
    const review = await reviewAssistantReply({ ...base, completedReads, fetcher });
    assert.equal(review.ok, false);
  }
  const nonAnswer = await reviewAssistantReply({ ...base,
    firstTurnDecision: { action: "UNSUPPORTED", reason: "not supported" },
    completedReads: [{capabilityId: "tasks.search", result: {}}], fetcher });
  assert.equal(nonAnswer.ok, false);
  assert.equal(calls, 0);
});
