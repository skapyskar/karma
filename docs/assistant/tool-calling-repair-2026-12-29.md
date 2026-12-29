# Tool calling repair — 2026-12-29

Baseline: stable Karma 1.0.0, commit `a03a7088a9455c4489fc12482593432fa5989a14`.

## Evidence and root causes

The supplied privacy-safe log records five successful HTTP 200 responses to assistant chat, four immediately followed by failed assistant/workflow outcomes. No network, authentication, native recording, sync or device-service failure is evident in those exchanges. Successful HTTP transport is not successful execution.

- `invalid-tool-json`: provider returned an imitation of a function call as assistant text rather than actual native tool-call metadata. The former implementation rejected it but immediately ended the turn.
- `invalid-action-plan`: the reported wording uniquely identifies the **legacy** semantic creation guard. The generated plan's mutation/count shape did not match the exact task targets discovered from the current user message. Raw rejected plans are not present in the safe export, so the precise generated step/count and provider/model cannot be recovered from those logs. The former correction path omitted ordinary semantic task creation.
- Legacy requests lacked calendar anchors independent of scene retrieval. The model asked the current date despite the app having a clock and timezone. A synthetic reproduction also admitted the wrong AM/PM value, even with correct title and valid ISO fields. Schema validity alone does not establish intent fidelity.
- Legacy capability discovery scopes writes using literal current-turn targets. A fragment correcting a prior recurrence cannot safely authorize a task whose title exists only in untrusted client history. V2 has a separate structured decision/intent-review architecture and remains opt-in. Neither client history nor provider-generated text grants new mutation authority.

## Changes

1. A bounded corrective native-tool attempt for textual call imitations, only before substantive tool activity and within the existing deadline and round budget. Text is never promoted into executable calls. No replay after reads/effects.
2. Require OpenRouter to route native-tool requests to endpoints supporting the requested parameters. Preserve selected provider/model; no implicit fallback.
3. Correct eligible rejected creation plans once, preserve existing capability, schema, title, count, approval, account, workflow and operation-receipt checks. More precise structural diagnostic without user data.
4. Legacy trusted local time, timezone and calendar anchors independent of scene retrieval, plus reusable evidence validation for recognizable explicit local date, clock range, weekday recurrence and tier. The parser is a constraint validator, not an action generator or a catalogue of user sentences. Unrecognized phrasing stays a semantic interpretation problem; no claim of all-language or all-calendar coverage.
5. Legacy clarification explicitly asks for a complete corrected request, or offers a corrected restatement to submit, instead of executing a fragment using history as authority. This is a safe mitigation, not a completed durable conversational continuation feature.
6. Existing opt-in diagnostic journal records allowlisted issue, selected provider and planner branch, never raw provider output, credentials, arbitrary model names or conversation content.

## Verification and release boundary

Synthetic regressions exercise both Sarvam and OpenRouter transport, exact receipt counts, malformed text, count mismatch, local date/clock and tier mismatch, recurrence substitution, and negative scenarios with no mutation. No actual provider request or production data mutation is required for these tests. The unsafe client-history-only recurrence case must not execute; a later durable, server-bound, single-use typed clarification contract with independent semantic review should cover successful continuation. Verify the live provider/model with held-out synthetic inputs, then physically verify the Android/web workflow including receipt and task list before rollout. Keep V2 flag unchanged; do not move or overwrite the stable v1.0.0 tag.

### Live Sarvam follow-up

The exact first candidate passed H01, E01, M01 and W01 with real selected-provider calls, synthetic receipts and exactly one in-memory creation each. A01 returned `truncated-reply` with zero writes. That is a safe non-execution, but not a satisfactory clarification. The follow-up recognizes a contradiction between a daily recurrence and a specific weekday recurrence without interpreting a named first day as a recurrence constraint. When positive creation intent is established, ask immediately; if the model truncates or malforms a reply before any substantive tool activity, ask the same localized constraint-level question rather than returning a transport-style error. Neither path authorizes a write. Preserve all genuine provider failures when there is no locally established contradiction. The exact source must pass the live diagnostic again before publishing.

### Structured correction for stochastic native output

The second live test passed the ambiguity case, but H01 (previously successful) returned `invalid-tool-json` after a bounded native retry, with zero writes. This demonstrates provider variability, not a deterministic task-argument failure. For Sarvam 105B specifically, eligible legacy semantic creation requests now get one explicitly requested strict JSON-schema PLAN-or-CLARIFY correction before any substantive tool effect. The correction uses the selected model with documented thinking disabled, sends no native tools, never reuses the rejected text, and retains all existing legacy admission, scope, title/count, timing, recurrence, tier, workflow binding and receipt checks. A corrected plan may contain only the named task creations and no conditions/dependencies, and a clarification has a null plan and no effect. Incompatible or malformed strict responses fail closed; no provider/model switching occurs. This is not V2 activation and does not bypass V2 semantic review. The live gate includes a clearly marked synthetic fault injection to exercise the actual corrective provider contract, as well as the original five unmodified live scenarios.

### Capability discovery transport

The R01 live trace on the strict-repair candidate first returned HTTP 200 with finish_reason length and empty assistant content from Sarvam 105B capability discovery. The next ordinary planner request had no native tools; no strict recovery was reachable and no writes occurred. The 105B classifier now uses a small schema derived from the existing domain/action allowlists, explicit thinking-off mode, low temperature and the same bounded token/deadline/privacy rules. A locally validated empty selection is distinguished from a truncated or invalid discovery result. Existing independent deterministic scope remains available; a task request without any independent scope receives an honest no-effect discovery-unavailable diagnostic rather than a misleading tool-free answer. The classifier never authorizes a mutation; all existing argument, capability and intent validation still applies.
