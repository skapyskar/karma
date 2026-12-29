# Sarvam V2 rollout and rollback

**Production remains on the qualified legacy path until the gates below pass.**
Installing this source does not enable V2, select another model, switch an account's provider, deploy an app, or qualify a release.

## Server-owned rollout configuration

| Setting | Meaning |
| --- | --- |
| `KARMA_ASSISTANT_V2` | Master switch. Only the exact value `true` opts in. Unset or any other value leaves the established path in use. |
| `KARMA_ASSISTANT_V2_ROLLOUT` | `allowlist` admits only explicitly configured authenticated accounts; `all` explicitly permits all accounts using Sarvam. |
| `KARMA_ASSISTANT_V2_ACCOUNT_IDS` | Comma-separated **internal authenticated account IDs**, case-sensitive, max 256 unique valid IDs. Required in allowlist mode. Leave entirely unset for all mode. |
| `KARMA_V2_PLANNER_MODEL` | Optional V2 planner override; the supported model set is `sarvam-105b` or `glm5.3-flash`. Without an override the existing shared Sarvam model configuration applies. An unsupported selected model fails closed; no model or provider substitution. |

Legacy compatibility: an explicitly enabled master flag with both rollout mode and account IDs **unset** retains its original global opt-in meaning. New deployments should specify `allowlist` or `all` to make the intended scope explicit. Empty, duplicate, wildcard, malformed, unrecognized, or conflicting scope configuration disables V2. Do not set the account-ID variable to an empty string in global mode; unset it. Every rollout decision is based on the authenticated server account and actual selected provider. A client may learn the effective mode boolean to prepare synchronization, but cannot choose its own rollout scope or grant execution authority.

An app's task-sync freshness signal describes its observed local outbox at dispatch. It is not a server-signed proof of device state or new authority to mutate anything. Existing account/device ownership, version, approval and receipt checks remain authoritative. A missing or dirty task-sync signal must not admit V2 task-state reads or writes; unrelated questions and explicit sync-recovery operations can still be planned where allowed. Apply the existing legacy task-state gate whenever the effective planner mode is not known.

Only Sarvam interactive turns are eligible. OpenRouter, background text recovery, and offline/local actions keep their existing independent paths. Do not change an account's provider to enter a rollout. Do not use `NEXT_PUBLIC_*` for these settings or credentials. Account allowlist IDs and provider credentials remain server-only; no raw IDs, user text, tokens, tool arguments or secrets should appear in rollout telemetry.

### Isolated staging example (not production)

Use an independently provisioned staging database, authentication and HTTPS origin. Set `KARMA_ASSISTANT_V2=true`, `KARMA_ASSISTANT_V2_ROLLOUT=allowlist`, and a comma-separated list of **synthetic staging accounts' actual internal IDs**. Select Sarvam through each staging account's normal settings. Explicitly choose the approved evaluation model in `KARMA_V2_PLANNER_MODEL` or pin the shared model; do not compare models on user-owned production data. Never put production account IDs or keys in git, fixtures, diagnostic reports or a public issue.

## Qualification sequence

1. **Freeze the exact candidate** (commit and tree, dependency lock, migration identity, staging origin). Keep production flag off. Generate Prisma client and run full typecheck, lint and regression suites; verify production web build, mobile build and native APK/JVM checks. Use a disposable database for transaction and sync integration tests. Record exact candidate SHA and test counts, not just a green screenshot.
2. **Synthetic actual-provider evaluation**: compare held-out and multilingual requests (English, Hindi, Hinglish and relevant Indian languages), multiple paraphrases, and unrelated requests. Exercise full registered server/device capability classes: task/habit/backlog, schedules/reminders, Fam, focus/audio, settings, synchronization conflicts, and durable workflow read/control. Test one-off/recurrence/timezone ambiguity, negation, hypothetical or quoted commands, compound dependencies, result-reference scope, missing/invalid arguments, malformed tool JSON, unsupported actions, receipt-grounded answers, stale/replayed approvals and provider unavailability. Record each intended effect and exact synthetic receipt, not HTTP status as proof. Keep controlled fixtures and natural actual-provider discovery/plan outcomes separate; a malformed or rejected plan must never execute.
3. **Reviewer qualification**: exercise actual strict structured planning and actual Prism plan and reply review. Include valid plans and intentionally wrong entity, tier/time/day, extra/missing effect, unrelated read, negation, unsupported answer and uncertainty cases. Require adverse/uncertain reviews to block execution. The provisional selected-option probability threshold is an independent gate, never lower it just to improve pass rates. Record reviewer availability, rejection classifications, latency and cost without raw request or response text. A single valid-plan rejection is a reliability failure, not a safety failure or successful mutation.
4. **Authenticated staging/physical acceptance**: use distinct synthetic accounts, actual database transactions, real web Chromium and an isolated Android app built against the staging origin. Verify committed records and durable receipts; test sync before a read, ownership/device revocation, account switching, cancellation, lost acknowledgements, outbox retry, reload/process death, approval binding, scoped realtime and no duplicate effects. Verify ambiguity never causes writes and stale historical clarification cannot become new authority. Preserve stable installed production package and production data.
5. **Limited canary**: after the above passes and explicit approval, deploy the exact reviewed candidate with allowlist scope for designated accounts. Verify GitHub and Vercel status and physical acceptance on that exact deployment; test a non-allowlisted account continues on the previous path. Monitor redacted per-stage counts for actual outcomes, provider/model response mismatch, reviewer failures and uncertainty, receipt failures and duplicate/unauthorized effect signals. Missing telemetry or uncertain receipts do not count as success. Expand to an explicit all deployment only after representative canary evidence and review.

### Clarification lifecycle privacy

A continuation handle must be account- and conversation-bound, short-lived, single-use and claimed atomically before its stored evidence reaches the provider. Prior request/question text is evidence only, not permission. The token must stay ephemeral on the client and must not be printed, saved in conversation exports or treated as a durable action receipt. Expiration at 15 minutes is an admission limit, not by itself a guarantee of storage deletion; confirm raw pending text is actually redacted by the configured cleanup mechanism and disclose any retention beyond that admission window before wider rollout. Include overlapping conversations, concurrent fresh requests, stale and replayed handles, account switch and interrupted continuation in staging acceptance.

## Rollback

Set `KARMA_ASSISTANT_V2=false` (or remove the master flag) in the target deployment and verify a fresh effective connection capability signal. Keep the selected provider and model settings unchanged unless separately authorized. Do not replay uncertain or interrupted workflows, undo committed actions, migrate production data or retag an existing release as part of this rollback. Already admitted effects remain bound to their durable workflow, account/device ownership and receipt mechanisms; inspect their status before any explicit recovery.

If any adverse case writes an unauthorized effect or crosses account/device boundaries, disable the V2 rollout immediately and investigate the exact receipt/journal evidence. If legitimate requests are frequently refused due to provider/reviewer failures, hold expansion and address the actual failed stage. Release readiness requires evidence from actual providers and physical authenticated execution, not mock-only results.

## Reproducible qualification commands

Use a freshly provisioned disposable PostgreSQL container with database `karma_test`, bound only to loopback, with migrations applied. Set both `DATABASE_URL` and `KARMA_TEST_DATABASE_URL` to that database using a loopback host and no connection override options. These checks must not run on an application database. Establish a unique disposable database proof through the **independently known test container**, not through the same URL the runner will check: generate a random 64-character lowercase hexadecimal marker, create `public.karma_qualification_identity(token text PRIMARY KEY)` and insert that one marker using `docker exec` into the test container's PostgreSQL socket. Export the same marker as `KARMA_QUALIFICATION_DB_MARKER`, without printing it. This proves the runner is connected to the intended isolated test service even when Docker reports a bridge address. A missing or mismatched marker is an infrastructure failure, never a successful test. Do not create this marker in an existing application database. Remove the disposable container when finished (CI removes its marker table before the service is torn down). The runner verifies the destination before creating fresh synthetic accounts, uses actual route handlers, registered workflow/tool services and persisted receipts, and deletes its synthetic accounts. Authentication and default provider transport are controlled fixtures; real native-device execution is not simulated as success.

```sh
node tests/assistant-v2-clarification-db.integration.mjs
node scripts/karma-v2-qualification.mjs --locale all
```

The second command runs 21 semantic scenario types in English, Hindi and Hinglish (63 rows) plus separate controlled transport/safety faults. New capability contracts come from the registry, and scenarios are test data, not runtime utterance routes. To qualify an explicitly selected, supported model with real provider/Prism transport, supply its existing key locally via `SARVAM_API_KEY` and run:

```sh
node scripts/karma-v2-qualification.mjs --live --model glm5.3-flash --rounds 2 --locale rotate
```

Substitute `sarvam-105b` explicitly for a comparison; do not automatically switch providers or models after a failure. The full rotated two-round gate is representative, not an exhaustive claim of all 72 capabilities or all supported languages. `--case` and single-round diagnostic runs are useful for narrowing failures, not production certification. An updated web/mobile client is required for V2 task-sync freshness and single-use clarification support. On staging, verify physical Android and web handoffs and actual account authentication before enabling even a limited production cohort.
