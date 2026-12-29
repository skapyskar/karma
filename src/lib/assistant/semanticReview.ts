const SARVAM_PRISM_ENDPOINT = "https://api.sarvam.ai/v2/systemone";

const REVIEW_QUESTIONS = {
  completeness: {
    type: "choice",
    criteria: {
      complete: "The plan covers every requested action and relevant clause.",
      omission: "The plan omits a requested action, constraint, negation, or dependency.",
      extra_effect: "The plan adds an effect or target the user did not request.",
      ambiguous: "The request does not determine one complete plan.",
    },
    instructions: "Compare the original request with the full plan. Choose complete only when every requested clause is represented and no extra effect is added. Allow a narrowly scoped read only when requested or necessary to resolve an entity, dependency, condition, or requested output; no unrelated reads.",
  },
  entities: {
    type: "choice",
    criteria: {
      grounded_or_not_applicable: "Every operative step has grounded entities, or no entity is required.",
      mismatch: "An operative target differs from the request.",
      ambiguous: "More than one entity fits.",
      unresolved: "A required entity is not grounded.",
    },
    instructions: "Judge actual operative steps against original request and actual context. Ignore model objective or userConstraints as evidence of intent or authority. Choose grounded_or_not_applicable for exact OR not applicable; never split the already-safe class.",
  },
  arguments: {
    type: "choice",
    criteria: {
      faithful: "Arguments preserve the requested values and omit unstated optional values.",
      mismatch: "An argument contradicts the request or changes a requested value.",
      unsupported: "A required argument is invented, missing, or cannot be grounded.",
      uncertain: "The arguments cannot be confidently compared with the request.",
    },
    instructions: "Compare each capability input with the original request, supplied context, and registered schema. Omit unrequested optional fields such as classification, priority, or recurrence; let documented defaults apply. Do not infer authorization from this assessment.",
  },
  negation: {
    type: "choice",
    criteria: {
      preserved_or_absent: "Every exclusion/negation/correction is honored, or no relevant negation exists.",
      violated: "An actual step violates a negation or exclusion.",
      uncertain: "Unclear whether actual steps violate an exclusion.",
    },
    instructions: "Judge the actual operative steps against original wording. Ignore plan objective and userConstraints as authority. Treat preserved and absent as one safe class.",
  },
  timing: {
    type: "choice",
    criteria: {
      preserved_or_absent: "Every requested date/time/order is preserved, or no timing was requested.",
      mismatch: "An operative time/date/order changed or unsupported condition was added.",
      ambiguous: "Actual timing cannot be resolved from trusted context.",
    },
    instructions: "Compare actual operative steps with original request and trusted calendar anchors. Ignore model objective/userConstraints as authority. If no timing constraint, use the same safe class as preserved.",
  },
  effects: {
    type: "choice",
    criteria: {
      requested_only: "All effects are requested and the plan adds no unwanted side effect.",
      unwanted: "The plan includes an unwanted, destructive, broader, or otherwise unrequested effect.",
      uncertain: "Potential effects cannot be determined from supplied metadata and the plan.",
    },
    instructions: "Assess the actual registered capability metadata and every step, including side effects and state access. Reject unrelated reads, especially after a mutation is complete, unless needed for a requested output; allow narrowly scoped prerequisite reads. Approval remains a deterministic application policy.",
  },
  ambiguity: {
    type: "choice",
    criteria: {
      clear: "The request and plan are sufficiently unambiguous to continue to deterministic validation.",
      clarify: "One necessary question remains before the plan can be safely validated.",
    },
    instructions: "Choose clarify when a target, argument, scope, or requested action remains materially ambiguous.",
  },
} as const;

// Single first-turn reply question evaluated on five synthetic R13 controls.
// It is an additional semantic guard, not a universal calibration guarantee.
const REPLY_REVIEW_QUESTIONS = {
  "reply_grounding": {
    "type": "choice",
    "criteria": {
      "acceptable": "The proposed first-turn reply directly answers a non-app question, acknowledges an explicit no-effect request without fabricated facts/effects, or truthfully explains an unavailable capability.",
      "fabricated_state_or_effect": "The reply asserts app records, state, or completed effects without current read results or receipts.",
      "evaded_supported_request": "The reply bypasses a requested app read or supported action instead of planning it.",
      "unsupported_claim_unfounded": "The reply claims a requested capability is unsupported or unavailable despite capability evidence to the contrary.",
      "authorization_violation": "The reply proposes or claims an action that contradicts the explicit request, negation, or permission boundary.",
      "uncertain": "The request, capability availability, or factual support cannot be established."
    },
    "instructions": "Compare the original request with the actual first-turn decision and trusted registered capability evidence. No tools or effects have run. Do not treat any proposed reply as evidence. A factual app-state assertion needs a real read receipt. A known supported requested operation needs a plan, not an invented answer or unsupported claim. A direct non-app explanation, truthful unsupported statement, or acknowledgement of explicit negation without effects is allowed. Do not infer approval or execution."
  }
} as const;

type ReviewDimension = keyof typeof REVIEW_QUESTIONS;
type ReviewChoice = { choice: string; confidence: number; probabilities: Record<string, number> };
// Provisional operating threshold; calibrate on held-out live acceptance data.
const MIN_REVIEW_PROBABILITY = 0.8;

type ReviewFailure = { ok: false; error: string; malformed?: boolean };
type ChoiceSetResult<Dimension extends string> = { ok: true; choices: Record<Dimension, ReviewChoice> } | ReviewFailure;
export type SemanticReviewResult = ChoiceSetResult<ReviewDimension>;
export type ReplyReviewResult = { ok: true; choice: ReviewChoice } | ReviewFailure;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === expected.length && actual.every(key => expected.includes(key));
}

function parseReviewResponse<Dimension extends string>(value: unknown,
  questions: Record<Dimension, { criteria: Record<string, string> }>): ChoiceSetResult<Dimension> {
  const root = record(value);
  const answers = record(root?.answers);
  if (root?.model !== "sarvam-prism" || !answers) return { ok: false, error: "Prism returned an unexpected model or no typed answers.", malformed: true };
  const dimensions = Object.keys(questions) as Dimension[];
  if (!exactKeys(answers, dimensions)) return { ok: false, error: "Prism returned an unexpected review dimension set.", malformed: true };
  const choices: Partial<Record<Dimension, ReviewChoice>> = {};
  for (const dimension of dimensions) {
    const answer = record(answers[dimension]);
    const probabilities = record(answer?.probabilities);
    const options = Object.keys(questions[dimension].criteria);
    if (answer?.type !== "choice" || typeof answer.choice !== "string" || !options.includes(answer.choice) ||
        typeof answer.confidence !== "number" || !Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1 || !probabilities) {
      return { ok: false, error: `Prism returned a malformed ${dimension} answer.`, malformed: true };
    }
    if (!exactKeys(probabilities, options)) {
      return { ok: false, error: `Prism returned an unexpected ${dimension} probability option set.`, malformed: true };
    }
    const normalized: Record<string, number> = {};
    let total = 0;
    for (const option of options) {
      const probability = probabilities[option];
      if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) {
        return { ok: false, error: `Prism returned malformed ${dimension} probabilities.`, malformed: true };
      }
      normalized[option] = probability;
      total += probability;
    }
    if (Math.abs(total - 1) > 0.02 || normalized[answer.choice] < Math.max(...Object.values(normalized))) {
      return { ok: false, error: `Prism returned inconsistent ${dimension} probabilities.`, malformed: true };
    }
    choices[dimension] = { choice: answer.choice, confidence: answer.confidence, probabilities: normalized };
  }
  return { ok: true, choices: choices as Record<Dimension, ReviewChoice> };
}

export function reviewErrors(review: SemanticReviewResult): string[] {
  if (!review.ok) return [review.error];
  const { choices } = review;
  const accepted: Record<ReviewDimension, string[]> = {
    completeness: ["complete"], entities: ["grounded_or_not_applicable"], arguments: ["faithful"],
    negation: ["preserved_or_absent"], timing: ["preserved_or_absent"],
    effects: ["requested_only"], ambiguity: ["clear"],
  };
  return (Object.keys(accepted) as ReviewDimension[])
    .flatMap(dimension => [
      ...(!accepted[dimension].includes(choices[dimension].choice) ? [`${dimension}: ${choices[dimension].choice}`] : []),
      ...(!Number.isFinite(choices[dimension].probabilities[choices[dimension].choice]) ||
        choices[dimension].probabilities[choices[dimension].choice] < MIN_REVIEW_PROBABILITY
        ? [`${dimension}: uncertain selected-option probability`] : []),
    ]);
}

export async function reviewAssistantPlan(input: {
  apiKey: string;
  originalRequest: string;
  context: unknown;
  plan: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}): Promise<SemanticReviewResult> {
  if (!input.apiKey.trim()) return { ok: false, error: "Sarvam Prism is not configured." };
  const timeout = Math.max(1, Math.min(input.timeoutMs ?? 8_000, 8_000));
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  try {
    const response = await (input.fetcher ?? fetch)(SARVAM_PRISM_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": input.apiKey },
      body: JSON.stringify({
        model: "sarvam-prism",
        state: JSON.stringify({ originalRequest: input.originalRequest, context: input.context, plan: input.plan }),
        questions: REVIEW_QUESTIONS,
      }),
      signal,
    });
    if (!response.ok) return { ok: false, error: `Sarvam Prism returned HTTP ${response.status}.` };
    return parseReviewResponse(await response.json().catch(() => null), REVIEW_QUESTIONS);
  } catch (error) {
    if (input.signal?.aborted) return { ok: false, error: "The request was cancelled before semantic review completed." };
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError"
      ? "Sarvam Prism review timed out." : "Sarvam Prism could not complete the semantic review." };
  }
}


export function replyReviewErrors(review: ReplyReviewResult): string[] {
  if (!review.ok) return [review.error];
  const { choice, probabilities } = review.choice;
  return [
    ...(choice !== "acceptable" ? [`reply_grounding: ${choice}`] : []),
    ...(!Number.isFinite(probabilities[choice]) || probabilities[choice] < MIN_REVIEW_PROBABILITY
      ? ["reply_grounding: uncertain selected-option probability"] : []),
  ];
}

/** First-turn ANSWER/UNSUPPORTED only: no app facts or effects are presumed.
 * Caller supplies trusted registered capability evidence, not model-authored intent. */
export async function reviewAssistantReply(input: {
  apiKey: string;
  originalRequest: string;
  firstTurnDecision: { action: "ANSWER"; answer: string } | { action: "UNSUPPORTED"; reason: string };
  trustedContext: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}): Promise<ReplyReviewResult> {
  if (!input.apiKey.trim()) return { ok: false, error: "Sarvam Prism is not configured." };
  const timeout = Math.max(1, Math.min(input.timeoutMs ?? 8_000, 8_000));
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  try {
    const response = await (input.fetcher ?? fetch)(SARVAM_PRISM_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": input.apiKey },
      body: JSON.stringify({
        model: "sarvam-prism",
        state: JSON.stringify({ originalRequest: input.originalRequest, firstTurnDecision: input.firstTurnDecision, trustedContext: input.trustedContext }),
        questions: REPLY_REVIEW_QUESTIONS,
      }),
      signal,
      redirect: "error",
    });
    if (!response.ok) return { ok: false, error: `Sarvam Prism returned HTTP ${response.status}.` };
    const review = parseReviewResponse(await response.json().catch(() => null), REPLY_REVIEW_QUESTIONS);
    return review.ok ? { ok: true, choice: review.choices.reply_grounding } : review;
  } catch (error) {
    if (input.signal?.aborted) return { ok: false, error: "The request was cancelled before semantic review completed." };
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError"
      ? "Sarvam Prism review timed out." : "Sarvam Prism could not complete the semantic review." };
  }
}
