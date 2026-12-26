package com.karma.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AudioEffect;
import android.os.SystemClock;
import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;

/** Local experimental wake detector. PCM is transient; no recordings or network calls. */
final class NovaKeywordDetector {
    interface Callback {
        void listening(NovaKeywordDetector source);
        default void audio(short[] buffer, int count) { }
        void detected(NovaKeywordDetector source);
        default void stopDetected(NovaKeywordDetector source) { }
        void stopped(NovaKeywordDetector source, boolean released, boolean failed);
    }
    private static final int RATE = 16000;
    private static final String DIR = "nova-kws/";
    private final Context context;
    private final Callback callback;
    private final WakeProfile profile;
    private final boolean interruption;
    private volatile boolean stopping;

    static boolean available() { return true; }
    NovaKeywordDetector(Context context, WakeProfile profile, Callback callback) {
        this.context = context;
        this.callback = callback;
        this.profile = profile;
        this.interruption = false;
    }
    private NovaKeywordDetector(Context context, Callback callback) {
        this.context = context; this.callback = callback; this.profile = null; this.interruption = true;
    }
    static NovaKeywordDetector interruption(Context context, Callback callback) { return new NovaKeywordDetector(context, callback); }
    void start() { new Thread(this::run, "nova-keyword-spotter").start(); }
    void requestStop() { stopping = true; }

    // All recorder and JNI access stays on the same worker, including teardown.
    @SuppressLint("MissingPermission")
    private void run() {
        KeywordSpotter spotter = null;
        OnlineStream stream = null;
        AudioRecord recorder = null;
        AcousticEchoCanceler echo = null;
        boolean released = true;
        boolean failed = false;
        try {
            OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
            transducer.setEncoder(DIR + "encoder-epoch-12-avg-2-chunk-16-left-64.onnx");
            transducer.setDecoder(DIR + "decoder-epoch-12-avg-2-chunk-16-left-64.onnx");
            transducer.setJoiner(DIR + "joiner-epoch-12-avg-2-chunk-16-left-64.onnx");
            OnlineModelConfig model = new OnlineModelConfig();
            model.setTransducer(transducer);
            model.setTokens(DIR + "tokens.txt");
            model.setModelType("zipformer2");
            model.setNumThreads(1);
            KeywordSpotterConfig config = new KeywordSpotterConfig();
            config.setModelConfig(model);
            config.setKeywordsFile(interruption ? DIR + "keywords-interrupt-sorry.txt" : profile.keywordAsset());
            // Balanced uses the pinned defaults; other profiles specify a threshold in the keyword file.
            spotter = new KeywordSpotter(context.getAssets(), config);
            if (stopping) return;
            stream = spotter.createStream("");
            if (stopping) return;
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) throw new IllegalStateException("Recorder configuration unsupported");
            recorder = new AudioRecord(interruption ? MediaRecorder.AudioSource.VOICE_COMMUNICATION : MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(min * 2, 6400));
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("Recorder unavailable");
            if (stopping) return;
            if (interruption) {
                if (!AcousticEchoCanceler.isAvailable()) throw new IllegalStateException("Echo cancellation unavailable");
                echo = AcousticEchoCanceler.create(recorder.getAudioSessionId());
                if (echo == null || echo.setEnabled(true) != AudioEffect.SUCCESS || !echo.getEnabled())
                    throw new IllegalStateException("Echo cancellation could not be enabled");
            }
            if (stopping) return;
            recorder.startRecording();
            if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException("Recorder not recording");
            if (stopping) return;
            boolean audioReady = false;
            short[] buffer = new short[1600];
            long lastSamples = SystemClock.elapsedRealtime();
            while (!stopping) {
                if (interruption && (!context.getSystemService(android.os.PowerManager.class).isInteractive() ||
                    context.getSystemService(android.app.KeyguardManager.class).isDeviceLocked())) break;
                int count = recorder.read(buffer, 0, buffer.length, AudioRecord.READ_NON_BLOCKING);
                if (count < 0) throw new IllegalStateException("Recorder read failed");
                if (count == 0) {
                    if (SystemClock.elapsedRealtime() - lastSamples > 3000L) throw new IllegalStateException("Recorder stalled");
                    SystemClock.sleep(20);
                    continue;
                }
                lastSamples = SystemClock.elapsedRealtime();
                float[] samples = new float[count];
                for (int i = 0; i < count; i++) samples[i] = buffer[i] / 32768f;
                callback.audio(buffer, count);
                stream.acceptWaveform(samples, RATE);
                if (!audioReady && !stopping) { audioReady = true; callback.listening(this); }
                while (!stopping && spotter.isReady(stream)) {
                    spotter.decode(stream);
                    String keyword = spotter.getResult(stream).getKeyword();
                    if (keyword != null && !keyword.isEmpty()) {
                        spotter.reset(stream);
                        if (!stopping && (interruption ? "KARMA_INTERRUPT" : "KARMA_WAKE").equals(keyword)) callback.detected(this);
                        else if (!stopping && interruption && "KARMA_STOP".equals(keyword)) callback.stopDetected(this);
                    }
                }
            }
        } catch (RuntimeException | LinkageError error) {
            failed = !stopping;
        } finally {
            if (echo != null) { try { echo.release(); } catch (RuntimeException ignored) { } }
            if (recorder != null) {
                try { if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop(); }
                catch (RuntimeException ignored) { }
                try { recorder.release(); }
                catch (RuntimeException error) { released = false; }
            }
            try { if (stream != null) stream.release(); }
            catch (RuntimeException | LinkageError error) { failed = !stopping; }
            try { if (spotter != null) spotter.release(); }
            catch (RuntimeException | LinkageError error) { failed = !stopping; }
            callback.stopped(this, released, failed);
        }
    }
}
