package com.karma.app;

/** One-shot background turn within a bounded conversation. All callbacks are serialized by the host on the main looper.
 * No Activity, Android or network dependencies; effects are delegated to the host. */
final class NovaBackgroundReadTurn {
    interface Recognized { void complete(String transcript); }
    interface ReadReply { void complete(String status, String text); }
    interface Port {
        boolean valid();
        void listen(Recognized reply);
        void awaitReleased(Runnable ready, Runnable failed);
        void read(String transcript, ReadReply reply);
        void cue(Runnable done);
        default void endPrompt(Runnable done) { done.run(); }
        default void recite(String text, java.util.function.Consumer<Boolean> done) { done.accept(false); }
        default String automaticRecitation() { return null; }
        void complete(String status, String text);
    }
    private enum Stage { NEW, CAPTURE, READ, CUE, RECITE, DONE }
    private final Port port;
    private Stage stage = Stage.NEW;
    NovaBackgroundReadTurn(Port port) { this.port = port; }
    boolean active() { return stage != Stage.DONE; }
    void start(String inline) {
        if (stage != Stage.NEW || !check()) return;
        stage = Stage.CAPTURE;
        try {
            if (inline == null || inline.trim().isEmpty()) port.listen(this::recognized);
            else port.awaitReleased(() -> recognized(inline), () -> { if (stage == Stage.CAPTURE) finish("recognition_failed", null); });
        } catch (RuntimeException e) { finish("recognition_failed", null); }
    }
    private boolean check() {
        if (stage == Stage.DONE) return false;
        if (!port.valid()) { finish("cancelled", null); return false; }
        return true;
    }
    private void recognized(String text) {
        if (stage != Stage.CAPTURE || !check()) return;
        if (text == null || text.trim().isEmpty() || text.length() > 4000) { finish("recognition_failed", null); return; }
        if (NovaConversationPolicy.stopCommand(text)) {
            stage = Stage.CUE;
            try { port.endPrompt(() -> { if (stage == Stage.CUE && check()) finish("conversation_ended", null); }); }
            catch (RuntimeException error) { finish("conversation_ended", null); }
            return;
        }
        stage = Stage.READ;
        try { port.read(text, this::readCompleted); }
        catch (RuntimeException e) { finish("read_failed", null); }
    }
    private void readCompleted(String status, String text) {
        if (stage != Stage.READ || !check()) return;
        if ("recite_empty".equals(status)) { finish(status, null); return; }
        if ("recite_complete".equals(status)) {
            if (text == null || text.trim().isEmpty() || text.length() > 5000) { finish("recite_failed", null); return; }
            stage = Stage.RECITE;
            try { port.recite(text, ok -> { if (stage == Stage.RECITE && check()) finish(Boolean.TRUE.equals(ok) ? "recited" : "recite_failed", null); }); }
            catch (RuntimeException e) { if (stage == Stage.RECITE && check()) finish("recite_failed", null); }
            return;
        }
        if ("online_receipt_failed".equals(status) || "online_context_empty".equals(status) || "online_unavailable".equals(status) || "online_denied".equals(status) || "online_uncertain".equals(status) || "online_failed".equals(status) || "unsupported".equals(status) || "journal_full".equals(status) || "journal_invalid".equals(status) ||
            "reply_too_large".equals(status) || "duplicate".equals(status) || "authorization_denied".equals(status) || "receipt_full".equals(status) || "command_failed".equals(status) || "authorization_network".equals(status) || "authorization_session".equals(status) || "authorization_policy".equals(status)) { finish(status, "command_failed".equals(status) ? text : null); return; }
        if (!("read_complete".equals(status) || "create_complete".equals(status) || "status_complete".equals(status) || "clarification_complete".equals(status)) || text == null || text.trim().isEmpty() || text.length() > 16000) {
            finish("read_failed", null); return;
        }
        String outcome = "status_complete".equals(status) ? "online_status" : "clarification_complete".equals(status) ? "clarification" : "completed";
        String automatic = ("completed".equals(outcome) || "clarification".equals(outcome)) ? port.automaticRecitation() : null;
        if (automatic != null && !automatic.trim().isEmpty() && automatic.length() <= 5000) {
            stage = Stage.RECITE;
            // The reply is already durable. Audio failure must not turn a committed action into a failure.
            try { port.recite(automatic, ok -> { if (stage == Stage.RECITE && check()) finish(outcome, text); }); }
            catch (RuntimeException e) { if (stage == Stage.RECITE && check()) finish(outcome, text); }
            return;
        }
        stage = Stage.CUE;
        // A failed or missing cue must not execute another command. The host watchdog bounds it.
        try { port.cue(() -> { if (stage == Stage.CUE && check()) finish(outcome, text); }); }
        catch (RuntimeException e) { if (stage == Stage.CUE && check()) finish(outcome, text); }
    }
    void cancel() { finish("cancelled", null); }
    void timeout() { finish("timeout", null); }
    private void finish(String status, String text) {
        if (stage == Stage.DONE) return;
        stage = Stage.DONE;
        port.complete(status, text);
    }
}
