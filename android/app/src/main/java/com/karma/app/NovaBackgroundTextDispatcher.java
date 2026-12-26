package com.karma.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.util.Map;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;
import org.json.JSONArray;

/** Explicit online text request only. No fallback to the action-bearing chat API. */
final class NovaBackgroundTextDispatcher {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private NovaBackgroundTextDispatcher() {}
    static void execute(Context context, String scope, String transcript, String question, String turnId,
            BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        execute(context, scope, transcript, question, turnId, valid, reply, null, false);
    }
    static void proposeCompletion(Context context, String scope, String transcript, String question, String turnId,
            BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        execute(context, scope, transcript, question, turnId, valid, reply, "completion-plan-v1", false);
    }
    static void proposeAction(Context context, String scope, String transcript, String question, String turnId,
            BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        execute(context, scope, transcript, question, turnId, valid, reply, "action-plan-v1", false);
    }
    static void executeRecoverable(Context context, String scope, String transcript, String question, String turnId,
            BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        execute(context, scope, transcript, question, turnId, valid, reply, null, true);
    }
    private static void execute(Context context, String scope, String transcript, String question, String turnId,
            BooleanSupplier valid, NovaWorkerHost.ResultReply reply, String purpose, boolean recoverAnswer) {
        boolean completionPlan = "completion-plan-v1".equals(purpose);
        boolean actionPlan = "action-plan-v1".equals(purpose);
        String mode = purpose == null ? "background-text-v1" : purpose;
        Context app = context.getApplicationContext();
        long epoch = KarmaRequestRuntime.sessionEpoch();
        BooleanSupplier current = () -> valid.getAsBoolean() && epoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch)
            && NovaWorkerHost.rejection(app, scope) == null;
        if (!current.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
        NovaDiagnosticJournal.record("background_text_started");
        String followup = purpose != null ? null : NovaBackgroundTextPolicy.followup(question);
        if (followup != null && followup.isEmpty()) { finish(reply, "online_context_empty"); return; }
        NovaWorkerHost.ResultReply bound = binding -> {
            if (!current.getAsBoolean() || !"bound".equals(binding.status)) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
            final boolean[] received = {false};
            try {
                JSONObject input = new JSONObject().put("message", followup == null ? question : followup).put("requestId", turnId)
                    .put("startBefore", System.currentTimeMillis() + 20_000L);
                if (purpose != null) input.put("backgroundPurpose", purpose);
                if (recoverAnswer) input.put("recoverAnswer", true);
                if (followup != null) {
                    JSONArray history = new JSONArray(binding.text);
                    if (history.length() != 2) { finish(reply, "online_context_empty"); return; }
                    input.put("history", history);
                }
                // Fail closed before POST if the attempt identity cannot survive process death.
                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                if (!NovaBackgroundTextReceiptStore.begin(app, scope, turnId)) { finish(reply, "online_receipt_failed"); return; }
                NovaDiagnosticJournal.record("background_text_receipt_saved");
                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                    "/api/assistant/background-text", "POST", turnId, binding.account, null, null, input.toString(), false, false, epoch),
                    new KarmaRequestRuntime.Reply() {
                        @Override public void resolve(int status, String body, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                if (!current.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
                                if (status == 404 || status == 405) { finish(reply, "online_unavailable"); return; }
                                if (status == 401 || status == 403) { finish(reply, "online_denied"); return; }
                                if (status == 400 || status == 413 || status == 429) { finish(reply, "online_failed"); return; }
                                if (status != 200 || body == null || body.length() > 128 * 1024) { finish(reply, "online_uncertain"); return; }
                                String answer;
                                String command = null;
                                try {
                                    JSONObject result = new JSONObject(body);
                                    if (result.has("issue") && mode.equals(result.opt("mode")) && turnId.equals(result.opt("requestId"))) {
                                        String issue = result.optString("issue", "");
                                        if (completionPlan) {
                                            String event = switch (issue) {
                                                case "provider-timeout" -> "completion_provider_timeout";
                                                case "invalid-completion-plan" -> "completion_provider_invalid_plan";
                                                case "incomplete-answer" -> "completion_provider_incomplete";
                                                case "provider-429" -> "completion_provider_rate_limited";
                                                default -> "background_text_online_failed";
                                            };
                                            NovaDiagnosticJournal.record(event);
                                        }
                                        String feedback = switch (issue) {
                                            case "provider-timeout" -> "The AI provider timed out. No app action was performed.";
                                            case "invalid-action-plan" -> "AI could not produce a valid complete action proposal. Nothing changed. Give the exact title and requested change.";
                                            case "invalid-completion-plan" -> "AI could not produce a valid single completion proposal. Nothing changed. Give the exact task or habit title.";
                                            case "incomplete-answer" -> "AI returned an incomplete answer. No app action was performed.";
                                            case "provider-429" -> "The AI provider is rate limited. No app action was performed.";
                                            default -> "Online AI did not return a usable answer. No app action was performed.";
                                        };
                                        NovaDiagnosticJournal.record("background_text_online_failed");
                                        reply.complete(new NovaWorkerHost.Result("command_failed", 0, 0, feedback, null, null)); return;
                                    }
                                    if (!Boolean.TRUE.equals(result.opt("success")) || !mode.equals(result.opt("mode")) ||
                                        !turnId.equals(result.opt("requestId")) || !"COMPLETED".equals(result.opt("workflowStatus")) || result.has("issue") ||
                                        !(result.opt("workflowId") instanceof String) || result.getString("workflowId").trim().isEmpty() ||
                                        result.getJSONArray("toolResults").length() != 0) { finish(reply, "online_failed"); return; }
                                    if (!(result.opt("reply") instanceof String)) { finish(reply, "online_failed"); return; }
                                    answer = result.getString("reply");
                                    if (answer.trim().isEmpty() || answer.length() > 5000) { finish(reply, "online_failed"); return; }
                                    if (actionPlan) {
                                        if (answer.length() > 1000) { finish(reply, "online_failed"); return; }
                                        JSONObject plan = new JSONObject(answer);
                                        if (plan.length() == 1 && "none".equals(plan.opt("kind"))) {
                                            answer = "I could not identify a complete supported task edit proposal. Give the exact title and requested change. Nothing changed.";
                                        } else {
                                            // No model command is admitted here. The worker independently
                                            // validates the JSON against the original transcript and saves only a draft.
                                            NovaWorkerHost.prepareActionPlan(app, scope, transcript, answer, turnId, binding.account, epoch, current, saved -> {
                                                if (!current.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
                                                if ("read_complete".equals(saved.status)) NovaBackgroundTextReceiptStore.saved(app, scope, turnId);
                                                reply.complete(saved);
                                            });
                                            return;
                                        }
                                    }
                                    if (completionPlan) {
                                        JSONObject plan = new JSONObject(answer);
                                        if (plan.length() == 1 && "none".equals(plan.opt("kind"))) {
                                            answer = "I could not identify one named task or habit to complete. Please give its exact name and date if needed. Nothing has changed.";
                                        } else {
                                            if (plan.length() != 3 || !(plan.opt("kind") instanceof String) || !(plan.opt("title") instanceof String) ||
                                                !plan.has("day") || (!plan.isNull("day") && !(plan.opt("day") instanceof String))) { finish(reply, "online_failed"); return; }
                                            NovaCompletionProposal proposal = NovaCompletionProposal.fromFields(plan.getString("kind"), plan.getString("title"), plan.isNull("day") ? null : plan.getString("day"));
                                            if (proposal == null) { finish(reply, "online_failed"); return; }
                                            answer = proposal.description; command = proposal.command;
                                        }
                                    }
                                } catch (Exception error) { finish(reply, "online_failed"); return; }
                                NovaDiagnosticJournal.record("background_text_answer_received");
                                if (command != null) {
                                    NovaWorkerHost.prepareCompletion(app, scope, transcript, command, turnId, saved -> {
                                        if (!current.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
                                        if ("read_complete".equals(saved.status)) NovaBackgroundTextReceiptStore.saved(app, scope, turnId);
                                        reply.complete(saved);
                                    });
                                    return;
                                }
                                NovaWorkerHost.saveTextAnswer(app, scope, transcript, turnId, answer, binding.account, epoch, current, saved -> {
                                    if (current.getAsBoolean() && "read_complete".equals(saved.status)) NovaBackgroundTextReceiptStore.saved(app, scope, turnId);
                                    reply.complete(saved);
                                });
                            });
                        }
                        @Override public void reject(String message, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                finish(reply, current.getAsBoolean() ? "online_uncertain" : "binding_mismatch");
                            });
                        }
                    });
            } catch (Exception error) {
                if (!received[0]) { received[0] = true; finish(reply, "online_uncertain"); }
            }
        };
        if (followup == null) NovaWorkerHost.bindForTurn(app, scope, turnId, bound);
        else NovaWorkerHost.bindTextContextForTurn(app, scope, turnId, bound);
    }
    /** Explicit, read-only reconciliation. Never sends a provider request or saves a chat. */
    static void status(Context context, String scope, String turnId, BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        Context app = context.getApplicationContext();
        long epoch = KarmaRequestRuntime.sessionEpoch();
        BooleanSupplier current = () -> valid.getAsBoolean() && epoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch)
            && NovaWorkerHost.rejection(app, scope) == null;
        if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
        NovaWorkerHost.bindForTurn(app, scope, turnId, binding -> {
            if (!current.getAsBoolean() || !"bound".equals(binding.status)) { finish(reply, "binding_mismatch"); return; }
            NovaBackgroundTextRecovery.Attempt attempt = NovaBackgroundTextReceiptStore.latest(app, scope);
            if (attempt == null) { statusResult(reply, "No recent background AI request to check. Only the latest attempt in this session can be checked for 24 hours."); return; }
            if (attempt.saved()) { statusResult(reply, "The latest background AI answer was saved on this device. Check your conversations in Karma. No request was repeated."); return; }
            NovaDiagnosticJournal.record("background_text_status_started");
            final boolean[] received = {false};
            try {
                // Transport ID belongs to this status turn; only the query refers to the earlier request.
                KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                    "/api/assistant/workflow?view=delivery&requestId=" + attempt.requestId(), "GET", turnId, binding.account, null, null, null, false, false),
                    new KarmaRequestRuntime.Reply() {
                        @Override public void resolve(int http, String body, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                                String state = null; boolean verified = false, noIssue = false;
                                if (http == 200 && body != null && body.length() <= 8192) {
                                    try {
                                        JSONObject value = new JSONObject(body);
                                        state = value.getString("status");
                                        verified = value.opt("workflowId") instanceof String && !value.getString("workflowId").trim().isEmpty();
                                        noIssue = value.has("issue") && value.isNull("issue");
                                    } catch (Exception error) { verified = false; }
                                }
                                statusResult(reply, NovaBackgroundTextRecovery.deliveryMessage(http, state, verified, noIssue));
                            });
                        }
                        @Override public void reject(String message, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                                statusResult(reply, NovaBackgroundTextRecovery.deliveryMessage(0, null, false, false));
                            });
                        }
                    });
            } catch (Exception error) {
                if (!received[0]) {
                    received[0] = true;
                    if (!current.getAsBoolean()) finish(reply, "binding_mismatch");
                    else statusResult(reply, NovaBackgroundTextRecovery.deliveryMessage(0, null, false, false));
                }
            }
        });
    }
    /** Explicit answer recovery. No provider request, action proposal, or chat insertion. */
    static void recover(Context context, String scope, String turnId, BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        Context app = context.getApplicationContext();
        long epoch = KarmaRequestRuntime.sessionEpoch();
        BooleanSupplier current = () -> valid.getAsBoolean() && epoch >= 0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch)
            && NovaWorkerHost.rejection(app, scope) == null;
        if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
        NovaWorkerHost.bindForTurn(app, scope, turnId, binding -> {
            if (!current.getAsBoolean() || !"bound".equals(binding.status)) { finish(reply, "binding_mismatch"); return; }
            NovaBackgroundTextRecovery.Attempt attempt = NovaBackgroundTextReceiptStore.latest(app, scope);
            if (attempt == null) { statusResult(reply, "No recent AI request can be recovered in this session."); return; }
            if (attempt.saved()) { statusResult(reply, "The latest AI answer was already saved on this device. Check your conversations."); return; }
            final boolean[] received = {false};
            String unavailable = "No recoverable answer was confirmed. The AI request was not repeated.";
            try {
                KarmaRequestRuntime.request(new KarmaRequestRuntime.Input(NovaAccountVerifier.packagedOrigin(app), false,
                    "/api/assistant/workflow?view=background-answer&requestId=" + attempt.requestId(), "GET", turnId, binding.account, null, null, null, false, false, epoch),
                    new KarmaRequestRuntime.Reply() {
                        @Override public void resolve(int http, String body, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                                NovaBackgroundTextRecovery.Attempt latest = NovaBackgroundTextReceiptStore.latest(app, scope);
                                if (latest == null || latest.saved() || !attempt.requestId().equals(latest.requestId()) || attempt.at() != latest.at()) {
                                    statusResult(reply, unavailable); return;
                                }
                                String answer = null;
                                if (http == 200 && body != null && body.length() <= 64 * 1024) {
                                    try {
                                        JSONObject value = new JSONObject(body);
                                        answer = NovaBackgroundTextRecovery.recoveredAnswer(attempt.requestId(), value.opt("requestId"), value.opt("mode"), value.opt("status"), value.opt("workflowId"), value.opt("reply"), value.length());
                                    } catch (Exception ignored) { /* Invalid or incompatible reply: fail closed. */ }
                                }
                                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                                if (answer == null) statusResult(reply, unavailable);
                                else reply.complete(new NovaWorkerHost.Result("recite_complete", 0, 0, answer, null, null));
                            });
                        }
                        @Override public void reject(String message, Map<String, Long> timing) {
                            MAIN.post(() -> {
                                if (received[0]) return;
                                received[0] = true;
                                if (!current.getAsBoolean()) { finish(reply, "binding_mismatch"); return; }
                                statusResult(reply, unavailable);
                            });
                        }
                    });
            } catch (Exception error) {
                if (!received[0]) {
                    received[0] = true;
                    if (!current.getAsBoolean()) finish(reply, "binding_mismatch");
                    else statusResult(reply, unavailable);
                }
            }
        });
    }
    private static void statusResult(NovaWorkerHost.ResultReply reply, String text) {
        NovaDiagnosticJournal.record("background_text_status_result");
        reply.complete(new NovaWorkerHost.Result("status_complete", 0, 0, text, null, null));
    }
    private static void finish(NovaWorkerHost.ResultReply reply, String status) {
        NovaDiagnosticJournal.record("background_text_" + status);
        reply.complete(NovaWorkerHost.Result.status(status));
    }
}
