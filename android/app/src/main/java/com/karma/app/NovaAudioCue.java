package com.karma.app;

import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Handler;
import android.os.Looper;

/** Nonverbal feedback; never owns the microphone or starts an assistant turn. Main thread only. */
final class NovaAudioCue {
    private final Handler main = new Handler(Looper.getMainLooper());
    private ToneGenerator tone;
    private Runnable finish;

    boolean active() { return tone != null || finish != null; }

    void play(boolean ready, Runnable done) {
        stop();
        try {
            tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 65);
            int duration = ready ? 180 : 100;
            if (!tone.startTone(ready ? ToneGenerator.TONE_PROP_ACK : ToneGenerator.TONE_PROP_BEEP, duration)) {
                NovaDiagnosticJournal.record("audio_cue_unavailable"); stop(); done.run(); return;
            }
            NovaDiagnosticJournal.record(ready ? "answer_cue_started" : "listening_cue_started");
            finish = () -> { finish = null; release(); done.run(); };
            main.postDelayed(finish, duration + 30L);
        } catch (RuntimeException error) {
            release(); done.run();
            android.util.Log.w("NovaWake", "audio_cue_unavailable");
            NovaDiagnosticJournal.record("audio_cue_unavailable");
        }
    }

    void stop() {
        Runnable prior = finish;
        finish = null;
        if (prior != null) main.removeCallbacks(prior);
        release();
        if (prior != null) prior.run(); // Never leave a bridge promise pending.
    }

    private void release() {
        ToneGenerator previous = tone;
        tone = null;
        if (previous != null) {
            try { previous.release(); } catch (RuntimeException ignored) { }
        }
    }
}
