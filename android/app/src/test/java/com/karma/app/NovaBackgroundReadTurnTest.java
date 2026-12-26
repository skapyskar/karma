package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public final class NovaBackgroundReadTurnTest {
    private static final class Fake implements NovaBackgroundReadTurn.Port {
        boolean allowed = true;
        int listens, handoffs, reads, cues, finishes, recitations;
        java.util.function.Consumer<Boolean> recitation;
        String status, text, transcript, autoSpeech;
        NovaBackgroundReadTurn.Recognized recognition;
        NovaBackgroundReadTurn.ReadReply response;
        Runnable released, releaseFailed, cue, endPrompt;
        boolean deferEndPrompt;
        @Override public boolean valid() { return allowed; }
        @Override public void listen(NovaBackgroundReadTurn.Recognized reply) { listens++; recognition = reply; }
        @Override public void awaitReleased(Runnable ready, Runnable failed) { handoffs++; released = ready; releaseFailed = failed; }
        @Override public void read(String value, NovaBackgroundReadTurn.ReadReply reply) { reads++; transcript = value; response = reply; }
        @Override public void cue(Runnable done) { cues++; cue = done; }
        @Override public void endPrompt(Runnable done) { if (deferEndPrompt) endPrompt = done; else done.run(); }
        @Override public String automaticRecitation() { return autoSpeech; }
        @Override public void recite(String value, java.util.function.Consumer<Boolean> done) { recitations++; recitation = done; }
        @Override public void complete(String outcome, String value) { finishes++; status = outcome; text = value; }
    }
    @Test public void recognizedTurnCompletesOnce() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); t.start(""); assertEquals(1,p.listens);
        p.recognition.complete("show my tasks"); p.recognition.complete("another"); assertEquals(1,p.reads);
        p.response.complete("read_complete","answer"); p.response.complete("read_complete","other"); assertEquals(1,p.cues);
        p.cue.run(); p.cue.run(); t.timeout(); assertEquals(1,p.finishes); assertEquals("completed",p.status); assertEquals("answer",p.text); assertFalse(t.active());
    }
    @Test public void inlineWaitsForConfirmedRelease() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start("show my tasks"); assertEquals(0,p.reads); assertEquals(0,p.listens); assertEquals(1,p.handoffs);
        p.released.run(); p.released.run(); assertEquals(1,p.reads); assertEquals("show my tasks",p.transcript);
        p.response.complete("read_complete","answer"); p.cue.run(); assertEquals("completed",p.status);
    }
    @Test public void releaseFailureAndLateReleaseDoNotExecute() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start("show my tasks"); p.releaseFailed.run(); p.released.run(); assertEquals(0,p.reads); assertEquals("recognition_failed",p.status); assertEquals(1,p.finishes);
    }
    @Test public void unsupportedDoesNotFallBackToAnotherEngine() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("delete task"); p.response.complete("unsupported",null);
        assertEquals("unsupported",p.status); assertEquals(0,p.cues); assertNull(p.text); assertEquals(1,p.reads);
    }
    @Test public void journalFailureOrDuplicateNeverReportsSuccessfulTurn() {
        for (String status : new String[]{"journal_full", "journal_invalid", "reply_too_large", "duplicate", "authorization_denied", "receipt_full", "command_failed", "authorization_network", "authorization_session", "authorization_policy"}) {
            Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
            t.start(""); p.recognition.complete("show my tasks"); p.response.complete(status,"ignored");
            assertEquals(status,p.status); assertEquals(0,p.cues); assertEquals("command_failed".equals(status) ? "ignored" : null,p.text); assertEquals(1,p.finishes);
        }
    }
    @Test public void invalidAccountBeforeStartIsDenied() {
        Fake p = new Fake(); p.allowed = false; NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); assertEquals("cancelled",p.status); assertEquals(0,p.listens); assertEquals(0,p.reads);
    }
    @Test public void accountChangeDuringRecognitionDoesNotExecute() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.allowed = false; p.recognition.complete("show my tasks"); assertEquals("cancelled",p.status); assertEquals(0,p.reads);
    }
    @Test public void lockDuringReadCannotExposeAnswer() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("show my tasks"); p.allowed = false;
        p.response.complete("read_complete","private"); assertEquals("cancelled",p.status); assertNull(p.text); assertEquals(0,p.cues);
    }
    @Test public void lockDuringCueCannotExposeAnswer() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("show my tasks"); p.response.complete("read_complete","private");
        p.allowed = false; p.cue.run(); assertEquals("cancelled",p.status); assertNull(p.text);
    }
    @Test public void timeoutRejectsLateReadAndCue() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("show my tasks"); t.timeout(); p.response.complete("read_complete","private");
        assertEquals("timeout",p.status); assertEquals(0,p.cues); assertEquals(1,p.finishes); assertNull(p.text);
        Fake q = new Fake(); NovaBackgroundReadTurn u = new NovaBackgroundReadTurn(q);
        u.start(""); q.recognition.complete("show my tasks"); q.response.complete("read_complete","answer"); u.timeout(); q.cue.run();
        assertEquals("timeout",q.status); assertEquals(1,q.finishes); assertNull(q.text);
    }
    @Test public void failedReadAndRecognitionAreBounded() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete(null); assertEquals("recognition_failed",p.status); assertEquals(0,p.reads);
        Fake q = new Fake(); NovaBackgroundReadTurn u = new NovaBackgroundReadTurn(q);
        u.start(""); q.recognition.complete("show my tasks"); q.response.complete("storage_failed","ignored");
        assertEquals("read_failed",q.status); assertNull(q.text); assertEquals(0,q.cues);
    }
    @Test public void cancellationDuringCaptureIsOneShot() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); t.cancel(); p.recognition.complete("show my tasks"); t.cancel(); assertEquals(1,p.finishes); assertEquals(0,p.reads);
    }
    @Test public void committedCreationCompletesOnlyOnce() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("create task Test");
        p.response.complete("create_complete","queued to sync"); p.response.complete("create_complete","duplicate");
        assertEquals(1,p.cues); p.cue.run(); assertEquals("completed",p.status); assertEquals("queued to sync",p.text); assertEquals(1,p.finishes);
    }
    @Test public void recitationWaitsForSpeechAndNeverReportsNewChat() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("recite"); p.response.complete("recite_complete", "saved reply");
        assertEquals(1,p.recitations); assertEquals(0,p.cues); assertEquals(0,p.finishes);
        p.response.complete("recite_complete", "duplicate"); assertEquals(1,p.recitations);
        p.recitation.accept(true); p.recitation.accept(true); assertEquals("recited",p.status); assertNull(p.text); assertEquals(1,p.finishes);
    }
    @Test public void recitationLockAndTimeoutSuppressLateSpeechCompletion() {
        for (boolean lock : new boolean[]{true,false}) {
            Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
            t.start(""); p.recognition.complete("recite"); p.response.complete("recite_complete", "private");
            if (lock) p.allowed=false; else t.timeout();
            p.recitation.accept(true); assertEquals(lock ? "cancelled" : "timeout",p.status); assertNull(p.text); assertEquals(1,p.finishes);
        }
    }
    @Test public void missingAndFailedRecitationsAreNotSuccessfulTurns() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("recite"); p.response.complete("recite_empty",null);
        assertEquals("recite_empty",p.status); assertEquals(0,p.recitations);
        Fake q = new Fake(); NovaBackgroundReadTurn u = new NovaBackgroundReadTurn(q);
        u.start(""); q.recognition.complete("recite"); q.response.complete("recite_complete","answer"); q.recitation.accept(false);
        assertEquals("recite_failed",q.status); assertNull(q.text); assertEquals(0,q.cues);
    }
    @Test public void statusResultIsNotAChatSaveAndCompletesOnce() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("Check AI status");
        p.response.complete("status_complete", "Previous request not confirmed");
        assertEquals(1,p.cues); p.cue.run(); p.cue.run();
        assertEquals("online_status",p.status); assertEquals("Previous request not confirmed",p.text); assertEquals(1,p.finishes);
    }
    @Test public void statusAndReceiptFailureRespectCancellation() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("Check AI status");
        p.response.complete("status_complete", "Previous request not confirmed"); p.allowed = false; p.cue.run();
        assertEquals("cancelled",p.status); assertNull(p.text);
        Fake q = new Fake(); NovaBackgroundReadTurn u = new NovaBackgroundReadTurn(q);
        u.start(""); q.recognition.complete("Ask AI explain Redis");
        q.response.complete("online_receipt_failed", null);
        assertEquals("online_receipt_failed",q.status); assertEquals(0,q.cues);
    }
    @Test public void automaticRecitationPreservesCommittedReplyEvenIfTtsFails() {
        for (boolean success : new boolean[]{true, false}) {
            Fake p = new Fake(); p.autoSpeech = "clean spoken reply";
            NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
            t.start(""); p.recognition.complete("show my tasks"); p.response.complete("read_complete", "saved answer");
            assertEquals(1,p.recitations); assertEquals(0,p.cues); assertEquals(0,p.finishes);
            p.recitation.accept(success); p.recitation.accept(success);
            assertEquals("completed",p.status); assertEquals("saved answer",p.text); assertEquals(1,p.finishes);
        }
    }
    @Test public void autoRecitationNeverLeaksAfterInvalidationOrSpeaksFailure() {
        Fake p = new Fake(); p.autoSpeech = "private";
        NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("show my tasks"); p.response.complete("read_complete", "saved answer");
        p.allowed = false; p.recitation.accept(true);
        assertEquals("cancelled",p.status); assertNull(p.text);
        Fake q = new Fake(); q.autoSpeech = "unexpected";
        NovaBackgroundReadTurn u = new NovaBackgroundReadTurn(q);
        u.start(""); q.recognition.complete("create task test"); q.response.complete("authorization_denied",null);
        assertEquals(0,q.recitations); assertEquals("authorization_denied",q.status);
    }
    @Test public void stopListeningNeverExecutesCommand() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("Stop listening.");
        assertEquals(0,p.reads); assertEquals(0,p.cues); assertEquals("conversation_ended",p.status);
    }
    @Test public void savedRejectionIsNotReportedAsSuccessfulMutation() {
        Fake p = new Fake(); NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        p.autoSpeech = "No matching task. No change was made.";
        t.start(""); p.recognition.complete("complete task Unknown"); p.response.complete("clarification_complete", p.autoSpeech);
        assertEquals(1,p.recitations); assertEquals(0,p.finishes); p.recitation.accept(true);
        assertEquals("clarification",p.status); assertEquals(p.autoSpeech,p.text); assertEquals(1,p.finishes);
    }
    @Test public void stopAnnouncementCompletesBeforeSessionEnds() {
        Fake p = new Fake(); p.deferEndPrompt = true; NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("Stop"); assertEquals(0,p.reads); assertEquals(0,p.finishes);
        p.endPrompt.run(); p.endPrompt.run(); assertEquals("conversation_ended",p.status); assertEquals(1,p.finishes);
    }
    @Test public void cancelledStopPromptCannotRearmConversation() {
        Fake p = new Fake(); p.deferEndPrompt = true; NovaBackgroundReadTurn t = new NovaBackgroundReadTurn(p);
        t.start(""); p.recognition.complete("Stop"); t.cancel(); p.endPrompt.run();
        assertEquals("cancelled",p.status); assertEquals(1,p.finishes); assertEquals(0,p.reads);
    }
}
