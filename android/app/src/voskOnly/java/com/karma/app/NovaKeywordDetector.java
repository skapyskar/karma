package com.karma.app;

import android.content.Context;

/** Build variant without bundled Sherpa dependencies. */
final class NovaKeywordDetector {
    interface Callback {
        void listening(NovaKeywordDetector source);
        default void audio(short[] buffer, int count) { }
        void detected(NovaKeywordDetector source);
        default void stopDetected(NovaKeywordDetector source) { }
        void stopped(NovaKeywordDetector source, boolean released, boolean failed);
    }
    static boolean available() { return false; }
    NovaKeywordDetector(Context context, WakeProfile profile, Callback callback) { }
    static NovaKeywordDetector interruption(Context context, Callback callback) { throw new IllegalStateException("Sherpa is not included in this build"); }
    void start() { throw new IllegalStateException("Sherpa is not included in this build"); }
    void requestStop() { }
}
