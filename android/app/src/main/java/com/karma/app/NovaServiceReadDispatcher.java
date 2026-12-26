package com.karma.app;

import android.app.Notification;
import android.os.Handler;
import android.os.Looper;
import java.lang.ref.WeakReference;

/** Service-owned, unlocked fallback for reads and authorized single-task creation. The existing UI path is unchanged.
 * Results are committed to the account chat inbox before notification feedback. */
final class NovaServiceReadDispatcher {
    private static final long TURN_TIMEOUT_MS = 85_000L;
    private final SkarInteractionService service;
    private final Handler main = new Handler(Looper.getMainLooper());
    private NovaBackgroundReadTurn current;
    private WeakReference<Notification> resultNotice;
    NovaServiceReadDispatcher(SkarInteractionService service) { this.service = service; }
    boolean active() { return current != null; }
    boolean accept(WakeHandoff.Payload wake) {
        return wake != null && accept(wake, 0, android.os.SystemClock.elapsedRealtime(), KarmaRequestRuntime.sessionEpoch(), wake.correlationId, "listen", null, 0, null);
    }
    private boolean accept(WakeHandoff.Payload wake, int completedTurns, long sessionStarted, long epoch, String conversationId, String prompt, String pendingCommand, long pendingExpires, String pendingDay) {
        if (wake == null || current != null || !eligible(wake) || epoch < 0 || !KarmaRequestRuntime.isSessionEpochCurrent(epoch)) return false;
        NovaSpeechEngine engine = service.acquireTurnSpeech();
        if (engine == null) return false;
        if (completedTurns == 0) clearResult();
        final class TurnPort implements NovaBackgroundReadTurn.Port {
            NovaBackgroundReadTurn turn;
            String automaticSpeech;
            String proposedCommand;
            boolean proposalSpoken;
            String proposedDay;
            boolean quietRecognitionEnd;
            boolean spokenStop;
            boolean spokenSorry;
            final Runnable watchdog = () -> turn.timeout();
            @Override public boolean valid() {
                return current == turn && eligible(wake) && KarmaRequestRuntime.isSessionEpochCurrent(epoch);
            }
            @Override public void listen(NovaBackgroundReadTurn.Recognized reply) {
                NovaDiagnosticJournal.record(completedTurns == 0 ? "background_read_listening" : "background_followup_listening");
                engine.controlPrompt(prompt, error -> {
                    if (!valid()) { reply.complete(null); return; }
                    engine.listen(new NovaSpeechEngine.RecognitionClient() {
                    @Override public void requestMicrophone(Runnable resume) { reply.complete(null); }
                    @Override public void activity() {}
                    @Override public void partial(String text) {}
                    @Override public void result(String text, Float confidence) { reply.complete(text); }
                    @Override public void failed(String error) {
                        quietRecognitionEnd = completedTurns > 0 && NovaConversationPolicy.quietEnd(error);
                        reply.complete(null);
                    }
                    });
                });
            }
            @Override public void awaitReleased(Runnable ready, Runnable failed) {
                if (!KarmaWakeService.pauseForCommand(service, ready)) failed.run();
            }
            @Override public void read(String transcript, NovaBackgroundReadTurn.ReadReply reply) {
                if (completedTurns > 0 && !KarmaAssistantNotification.followUpPreferenceEnabled(service, wake.ownerScope)) {
                    turn.cancel(); return;
                }
                NovaWorkerHost.bindConversation(wake.ownerScope, wake.correlationId, conversationId);
                NovaDiagnosticJournal.record("background_read_executing");
                NovaWorkerHost.ResultReply resultReply = result -> {
                    if (!valid()) { reply.complete("binding_mismatch", null); return; }
                    if (!NovaConversationPolicy.shouldSaveRejection(result.status)) {
                        automaticSpeech = result.spokenText;
                        proposedCommand = result.completionProposal;
                        if (proposedCommand != null) proposedDay = java.time.LocalDate.now().toString();
                        reply.complete(result.status, result.text); return;
                    }
                    // Save a recognized, rejected turn as a chat, not as a successful mutation.
                    // The same UUID protects against overwriting an already committed answer.
                    String feedback = KarmaAssistantNotification.backgroundResultMessage(result.status, result.text);
                    NovaDiagnosticJournal.record("background_read_" + result.status);
                    NovaWorkerHost.bindForTurn(service, wake.ownerScope, wake.correlationId, binding -> {
                        if (!valid() || !"bound".equals(binding.status)) { reply.complete(result.status, result.text); return; }
                        NovaWorkerHost.saveTextAnswer(service, wake.ownerScope, transcript, wake.correlationId,
                            feedback, binding.account, epoch, this::valid, saved -> {
                                if (!valid() || !"read_complete".equals(saved.status)) { reply.complete(result.status, result.text); return; }
                                automaticSpeech = saved.spokenText;
                                reply.complete("clarification_complete", saved.text);
                            });
                    });
                };
                if (NovaCompletionProposal.confirmation(transcript)) {
                    if (java.time.LocalDate.now().toString().equals(pendingDay) && NovaCompletionProposal.usable(pendingCommand, pendingExpires, android.os.SystemClock.elapsedRealtime(), transcript)) {
                        NovaDiagnosticJournal.record("completion_proposal_confirmed");
                        NovaBackgroundCommandDispatcher.executeConfirmed(service, wake.ownerScope, pendingCommand, wake.correlationId, this::valid, resultReply);
                    } else {
                        NovaDiagnosticJournal.record("completion_proposal_missing");
                        resultReply.complete(new NovaWorkerHost.Result("command_failed", 0, 0, "There is no active action proposal. Say resume action to review a saved proposal, or ask for a new one. Nothing has changed.", null, null));
                    }
                } else NovaBackgroundCommandDispatcher.execute(service, wake.ownerScope, transcript, wake.correlationId, this::valid, resultReply);
            }
            @Override public String automaticRecitation() {
                return proposedCommand != null || KarmaAssistantNotification.alwaysReciteEnabled(service, wake.ownerScope) ? automaticSpeech : null;
            }
            @Override public void cue(Runnable done) { engine.answerReadyCue(done); }
            @Override public void endPrompt(Runnable done) { engine.controlPrompt("stop", error -> done.run()); }
            @Override public void recite(String text, java.util.function.Consumer<Boolean> done) {
                NovaDiagnosticJournal.record("background_recitation_started");
                // Keep the exclusive speech lease until every chunk completes.
                // The normal turn watchdog and screen-off/session cancellation still apply.
                speakChunk(text, done);
            }
            private void speakChunk(String remaining, java.util.function.Consumer<Boolean> done) {
                if (!valid()) { done.accept(false); return; }
                if (remaining.isEmpty()) { proposalSpoken = proposedCommand != null; done.accept(true); return; }
                int limit = Math.min(3000, android.speech.tts.TextToSpeech.getMaxSpeechInputLength());
                if (limit < 32) { done.accept(false); return; }
                int cut = Math.min(remaining.length(), limit);
                if (cut < remaining.length()) {
                    int boundary = remaining.lastIndexOf(' ', cut - 1);
                    if (boundary > cut / 2) cut = boundary;
                    if (Character.isHighSurrogate(remaining.charAt(cut - 1))) cut--;
                }
                String chunk = remaining.substring(0, cut).trim();
                String rest = remaining.substring(cut).trim();
                engine.speak(chunk, true, error -> main.post(() -> {
                    if (NovaBargeIn.ENDED.equals(error) && valid()) { spokenStop = true; engine.controlPrompt("stop", ignored -> done.accept(true)); }
                    else if (NovaBargeIn.INTERRUPTED.equals(error) && valid()) { spokenSorry = true; done.accept(true); }
                    else if (error != null || !valid()) done.accept(false);
                    else speakChunk(rest, done);
                }));
            }
            @Override public void complete(String status, String text) {
                if (current != turn) return;
                boolean allowed = valid();
                current = null;
                NovaWorkerHost.cancelTurn(wake.ownerScope, wake.correlationId);
                NovaWorkerHost.clearConversation(wake.ownerScope, wake.correlationId);
                KarmaRequestRuntime.cancelQueuedRequest(wake.correlationId);
                main.removeCallbacks(watchdog);
                String outcome = allowed ? status : "cancelled";
                NovaDiagnosticJournal.record("background_read_" + outcome);
                if (quietRecognitionEnd) NovaDiagnosticJournal.record("background_followup_silence");
                try {
                    if (allowed && !quietRecognitionEnd && !"conversation_ended".equals(outcome) && !"cancelled".equals(outcome) && !"recited".equals(outcome) && eligible(wake) &&
                        KarmaRequestRuntime.isSessionEpochCurrent(epoch) &&
                        KarmaAssistantNotification.conversationPreferenceEnabled(service, wake.ownerScope)) {
                        resultNotice = new WeakReference<>(KarmaAssistantNotification.showBackgroundReadResult(service, outcome, text));
                    }
                } catch (RuntimeException error) {
                    NovaDiagnosticJournal.record("background_read_notification_failed");
                }
                WakeHandoff.Payload next = null;
                boolean continued = false;
                try {
                    // Retain the service lease only after a terminal success, with the old command's
                    // identity retired. No new wake detector or second recognizer is created.
                    if (!spokenStop && allowed && eligible(wake) && KarmaRequestRuntime.isSessionEpochCurrent(epoch) &&
                        NovaConversationPolicy.mayContinue(outcome, KarmaAssistantNotification.followUpPreferenceEnabled(service, wake.ownerScope),
                            completedTurns + 1, android.os.SystemClock.elapsedRealtime() - sessionStarted) &&
                        WakeHandoff.acknowledge(wake.correlationId, wake.ownerScope, System.currentTimeMillis())) {
                        next = WakeHandoff.publish("", null, wake.ownerScope, System.currentTimeMillis());
                        if (next != null) continued = accept(next, completedTurns + 1, sessionStarted, epoch, conversationId, spokenSorry ? "sorry" : "followup", proposalSpoken && !spokenSorry ? proposedCommand : null,
                            android.os.SystemClock.elapsedRealtime() + NovaCompletionProposal.CONFIRM_MS, proposedDay);
                    }
                } finally {
                    if (!continued) {
                        // Revoke before destroying recognition/TTS so late callbacks cannot execute.
                        try { service.releaseTurnSpeech(); }
                        finally { KarmaWakeService.finishBackgroundWake(service, next == null ? wake : next, service.isReadyForTurns()); }
                        // No pending work means no HTTP request. The worker also drains
                        // previously persisted mutations after a subsequent conversation.
                        if (allowed && !"cancelled".equals(outcome)) service.syncAfterConversation(wake.ownerScope, epoch);
                    }
                }
            }
        }
        TurnPort port = new TurnPort();
        NovaBackgroundReadTurn turn = new NovaBackgroundReadTurn(port);
        port.turn = turn;
        current = turn;
        NovaDiagnosticJournal.record("background_read_admitted");
        main.postDelayed(port.watchdog, TURN_TIMEOUT_MS);
        // handleWake pauses the wake recorder after delivery returns. Never start recognition synchronously here.
        main.post(() -> turn.start(wake.command));
        return true;
    }
    private boolean eligible(WakeHandoff.Payload wake) {
        return service.isReadyForTurns() && KarmaWakeService.isEnabled(service) && KarmaWakeService.isSelected(service) &&
            NovaNotificationCoordinator.hasWake() && NovaWorkerHost.rejection(service, wake.ownerScope) == null &&
            WakeHandoff.peek(wake.token, wake.ownerScope, System.currentTimeMillis()) != null;
    }
    void cancel() { if (current != null) current.cancel(); clearResult(); }
    void clearResult() {
        Notification notice = resultNotice == null ? null : resultNotice.get(); resultNotice = null;
        if (notice != null) {
            try { NovaNotificationCoordinator.clearIfCurrent(service, notice); }
            catch (RuntimeException error) { NovaDiagnosticJournal.record("background_read_notification_failed"); }
        }
    }
}
