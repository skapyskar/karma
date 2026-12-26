package com.karma.app;

import android.content.Context;
import java.util.function.BooleanSupplier;

/** Read path stays offline. Only a parser-classified single create requests online authorization. */
final class NovaBackgroundCommandDispatcher {
    interface Authorizer { void authorize(Context app, String scope, String turnId, NovaMutationAuthorization.Reply reply); }
    private NovaBackgroundCommandDispatcher() {}
    static void execute(Context app, String scope, String transcript, String turnId, BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        execute(app, scope, transcript, turnId, valid, NovaMutationAuthorization::authorize, reply);
    }
    // Package-private seam for the isolated physical probe; no JS or Intent access.
    static void execute(Context app, String scope, String transcript, String turnId, BooleanSupplier valid, Authorizer authorizer, NovaWorkerHost.ResultReply reply) {
        execute(app, scope, transcript, turnId, valid, authorizer, reply, true, "");
    }
    static void executeConfirmed(Context app, String scope, String command, String turnId, BooleanSupplier valid, NovaWorkerHost.ResultReply reply) {
        String canonical = NovaCompletionProposal.confirmedCommand(command), expected = NovaCompletionProposal.confirmedProof(command);
        if (canonical == null || expected == null) { reply.complete(NovaWorkerHost.Result.status("command_failed")); return; }
        execute(app, scope, canonical, turnId, valid, NovaMutationAuthorization::authorize, reply, false, expected);
    }
    private static void execute(Context app, String scope, String transcript, String turnId, BooleanSupplier valid, Authorizer authorizer, NovaWorkerHost.ResultReply reply, boolean allowOnline, String expectedProof) {
        String lower = transcript.trim().toLowerCase(java.util.Locale.ROOT);
        if (lower.startsWith("cancel offline task")) {
            if (!allowOnline || !expectedProof.isEmpty() || !valid.getAsBoolean() || !lower.equals("cancel offline task")) {
                reply.complete(NovaWorkerHost.Result.status("command_failed")); return;
            }
            NovaMutationAuthorization.clearOfflineTask();
            String text = "Offline task preparation cancelled. Previously queued tasks are unchanged.";
            reply.complete(new NovaWorkerHost.Result("read_complete", 0, 0, text, null, null, text)); return;
        }
        if (lower.startsWith("prepare offline task") || lower.startsWith("create offline task")) {
            if (!allowOnline || !expectedProof.isEmpty()) { reply.complete(NovaWorkerHost.Result.status("command_failed")); return; }
            boolean prepare = lower.startsWith("prepare offline task");
            String title = NovaOfflineTaskPermit.title(transcript, prepare ? "prepare offline task " : "create offline task ");
            if (title == null || !valid.getAsBoolean()) {
                NovaMutationAuthorization.clearOfflineTask();
                reply.complete(NovaWorkerHost.Result.status("command_failed")); return;
            }
            if (prepare) {
                NovaMutationAuthorization.prepareOfflineTask(app, scope, turnId, title, valid, (status, grant) -> {
                    if ("granted".equals(status) && grant != null && valid.getAsBoolean()) {
                        String text = "One offline task is prepared for sixty seconds. When disconnected and unlocked, say create offline task " + title + ". Nothing has been queued.";
                        reply.complete(new NovaWorkerHost.Result("read_complete", 0, 0, text, null, null, text));
                    } else reply.complete(NovaWorkerHost.Result.status("policy_enforced".equals(status) ? "authorization_policy" : "authorization_denied"));
                });
            } else {
                NovaMutationGrant grant = NovaMutationAuthorization.takeOfflineTask(app, scope, turnId, title);
                if (grant == null) { reply.complete(NovaWorkerHost.Result.status("authorization_denied")); return; }
                NovaWorkerHost.executeOfflineCreate(app, scope, title, turnId, grant, valid, reply);
            }
            return;
        }
        if (expectedProof.isEmpty() && (transcript.trim().toLowerCase(java.util.Locale.ROOT).startsWith("batch edit ") || transcript.trim().toLowerCase(java.util.Locale.ROOT).startsWith("workflow edit "))) {
            reply.complete(NovaWorkerHost.Result.status("command_failed")); return;
        }
        if (NovaBackgroundTextPolicy.statusCommand(transcript)) {
            NovaBackgroundTextDispatcher.status(app, scope, turnId, valid, reply); return;
        }
        if (allowOnline && NovaBackgroundTextPolicy.recoverCommand(transcript)) {
            NovaBackgroundTextDispatcher.recover(app, scope, turnId, valid, reply); return;
        }
        String recoverable = allowOnline ? NovaBackgroundTextPolicy.recoverableQuestion(transcript) : null;
        if (recoverable != null) {
            NovaBackgroundTextDispatcher.executeRecoverable(app, scope, transcript, recoverable, turnId, valid, reply); return;
        }
        String question = NovaBackgroundTextPolicy.question(transcript);
        NovaWorkerHost.executeDispatchRead(app, scope, transcript, turnId, read -> {
            if (!valid.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
            if (allowOnline && "action_plan_candidate".equals(read.status)) {
                String review = NovaBackgroundTextPolicy.reviewQuestion(transcript);
                NovaBackgroundTextDispatcher.proposeAction(app, scope, transcript, review != null ? review : question != null ? question : transcript, turnId, valid, reply);
                return;
            }
            if (allowOnline && "unsupported".equals(read.status)) {
                if (question != null) {
                    if (NovaBackgroundTextPolicy.completionRequest(question)) NovaBackgroundTextDispatcher.proposeCompletion(app, scope, transcript, question, turnId, valid, reply);
                    else NovaBackgroundTextDispatcher.execute(app, scope, transcript, question, turnId, valid, reply);
                    return;
                }
                String natural = NovaBackgroundTextPolicy.naturalQuestion(transcript);
                if (natural != null) { NovaBackgroundTextDispatcher.execute(app, scope, transcript, natural, turnId, valid, reply); return; }
                if (NovaBackgroundTextPolicy.completionRequest(transcript)) { NovaBackgroundTextDispatcher.proposeCompletion(app, scope, transcript, transcript, turnId, valid, reply); return; }
            }
            if (!"create_candidate".equals(read.status)) { reply.complete(read); return; }
            // A reviewed Focus continuation is pinned at read preflight. The
            // ID is not a grant and must still be revalidated by the worker.
            if (read.text != null && (!expectedProof.isEmpty() || !transcript.trim().matches("(?i)start reviewed focus for [1-9][0-9]{0,2} minutes[.!]?") || !read.text.matches("focus-handoff:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"))) {
                reply.complete(NovaWorkerHost.Result.status("command_failed")); return;
            }
            final String focusHandoffProof = read.text;
            final boolean[] received = {false};
            authorizer.authorize(app, scope, turnId, (status, grant) -> {
                if (received[0]) return;
                received[0] = true;
                if (!valid.getAsBoolean()) { reply.complete(NovaWorkerHost.Result.status("binding_mismatch")); return; }
                if (!"granted".equals(status) || grant == null) {
                    String outcome = switch (status) {
                        case "timeout", "policy_unavailable", "profile_unavailable" -> "authorization_network";
                        case "reauthenticate", "account_denied", "scope_changed" -> "authorization_session";
                        case "policy_enforced", "policy_invalid" -> "authorization_policy";
                        default -> "authorization_denied";
                    };
                    reply.complete(NovaWorkerHost.Result.status(outcome)); return;
                }
                if (focusHandoffProof == null) NovaWorkerHost.executeAuthorizedCreate(app, scope, transcript, turnId, grant, valid, expectedProof, reply);
                else NovaWorkerHost.executeAuthorizedCreate(app, scope, transcript, turnId, grant, valid, focusHandoffProof, reply);
            });
        });
    }
}
