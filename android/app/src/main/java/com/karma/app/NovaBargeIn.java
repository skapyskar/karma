package com.karma.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

/** Main-thread-owned, playback-only keyword capture. It never forwards audio or commands.
 * Hold the process-wide microphone gate until the detector confirms actual release, even if its speech owner closes. */
final class NovaBargeIn implements NovaKeywordDetector.Callback {
    static final String INTERRUPTED = "Speech interrupted by Sorry";
    static final String ENDED = "Speech interrupted by Stop";
    private static NovaBargeIn active;
    private static boolean releaseFailed;
    private static boolean deferredWake;
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable detected, ended;
    private NovaKeywordDetector detector;
    private boolean stopping;
    private boolean delivered;
    private boolean waitingWake = true;
    private java.util.function.Consumer<Boolean> completion;
    private final Runnable releaseTimeout = () -> {
        if (active != this || !stopping) return;
        NovaDiagnosticJournal.record("barge_in_release_timeout");
        var done = completion; completion = null;
        // Report failure, but retain the microphone gate until the real release arrives.
        if (done != null) done.accept(false);
    };

    private NovaBargeIn(Context context, Runnable detected, Runnable ended) { this.context = context.getApplicationContext(); this.detected = detected; this.ended = ended; }
    static boolean microphoneBlocked() { return active != null || releaseFailed; }
    static boolean deferWakeIfBlocked() {
        if (!microphoneBlocked()) return false;
        if (!releaseFailed) deferredWake = true;
        return true;
    }
    static boolean playbackAllowed(String text) {
        // AEC effectiveness varies by device. Do not arm on a chunk that explicitly says the keyword.
        return text != null && !java.util.regex.Pattern.compile("(?iu)\\bsorry\\b").matcher(text).find();
    }
    static boolean stopAllowed(String text) {
        return text != null && !java.util.regex.Pattern.compile("(?iu)\\bstop\\b").matcher(text).find();
    }
    static NovaBargeIn start(Context context, Runnable detected, Runnable ended) {
        if (!NovaKeywordDetector.available() || microphoneBlocked() || !KarmaWakeService.isEnabled(context) ||
            !KarmaWakeService.isSelected(context) || !interactive(context)) return null;
        NovaBargeIn capture = new NovaBargeIn(context, detected, ended);
        active = capture;
        try {
            if (!KarmaWakeService.pauseForCommand(context, capture::startAfterWakeRelease)) {
                capture.finish(true, true); return null;
            }
        } catch (RuntimeException error) { capture.finish(true, true); return null; }
        return active == capture ? capture : null;
    }
    private static boolean interactive(Context context) {
        return context.getSystemService(android.os.PowerManager.class).isInteractive() &&
            !context.getSystemService(android.app.KeyguardManager.class).isDeviceLocked();
    }
    private void startAfterWakeRelease() {
        if (active != this) return;
        waitingWake = false;
        if (stopping) { finish(true, false); return; }
        if (!interactive(context)) { finish(true, false); return; }
        try {
            detector = NovaKeywordDetector.interruption(context, this);
            detector.start();
        } catch (RuntimeException | LinkageError error) { finish(true, true); }
    }
    void stop(java.util.function.Consumer<Boolean> done) {
        if (active != this) { done.accept(!releaseFailed); return; }
        stopping = true;
        completion = done;
        main.postDelayed(releaseTimeout, 3000L);
        if (detector != null) detector.requestStop();
        else if (!waitingWake) finish(true, false);
    }
    @Override public void listening(NovaKeywordDetector source) {
        main.post(() -> { if (active == this && source == detector && !stopping) NovaDiagnosticJournal.record("barge_in_listening"); });
    }
    @Override public void detected(NovaKeywordDetector source) {
        main.post(() -> {
            if (detected == null || active != this || source != detector || stopping || delivered || !interactive(context) ||
                !KarmaWakeService.isEnabled(context) || !KarmaWakeService.isSelected(context)) return;
            delivered = true;
            NovaDiagnosticJournal.record("barge_in_detected");
            detected.run();
        });
    }
    @Override public void stopDetected(NovaKeywordDetector source) {
        main.post(() -> {
            if (ended == null || active != this || source != detector || stopping || delivered || !interactive(context) ||
                !KarmaWakeService.isEnabled(context) || !KarmaWakeService.isSelected(context)) return;
            delivered = true;
            NovaDiagnosticJournal.record("barge_in_stop_detected");
            ended.run();
        });
    }
    @Override public void stopped(NovaKeywordDetector source, boolean released, boolean failed) {
        main.post(() -> { if (active == this && source == detector) finish(released, failed); });
    }
    private void finish(boolean released, boolean failed) {
        if (active != this) return;
        main.removeCallbacks(releaseTimeout);
        active = null;
        detector = null;
        if (!released) releaseFailed = true;
        NovaDiagnosticJournal.record(!released ? "barge_in_release_failed" : failed ? "barge_in_unavailable" : "barge_in_released");
        var done = completion; completion = null;
        boolean rearm = deferredWake && released;
        deferredWake = false;
        try { if (done != null) done.accept(released); }
        finally { if (rearm) KarmaWakeService.resumeIfEnabled(context); }
    }
}
