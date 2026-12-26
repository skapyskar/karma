package com.karma.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.ArrayList;
import java.util.Locale;

/** Android speech/audio implementation with no Activity, WebView, or bridge dependency.
 * One lifecycle owner at a time; all entry points and callbacks run on the main looper.
 * Permission prompting and turn admission belong to the caller. */
final class NovaSpeechEngine {
    interface SpeechCompletion { void complete(String error); }
    interface RecognitionClient {
        void requestMicrophone(Runnable resume);
        void activity();
        void partial(String text);
        void result(String text, Float confidence);
        void failed(String error);
    }
    private final Context context;
    private boolean closed;
    private final NovaCloudAudio cloudAudio;
    NovaSpeechEngine(Context context) {
        this.context = context.getApplicationContext();
        cloudAudio = new NovaCloudAudio(this.context);
    }
    void cloudStart(String id, java.util.function.BooleanSupplier foreground, NovaCloudAudio.Reply reply) {
        assertMain();
        if (closed || busy() || audioCue.active()) { reply.complete(null, "Another voice operation is active."); return; }
        cloudAudio.start(id, foreground, reply);
    }
    void cloudFinish(String id, NovaCloudAudio.Reply reply) { assertMain(); cloudAudio.finish(id, reply); }
    void cloudPlay(String id, String audio, java.util.function.BooleanSupplier foreground, NovaCloudAudio.Reply reply) {
        assertMain();
        if (closed || busy() || audioCue.active()) { reply.complete(null, "Another voice operation is active."); return; }
        cloudAudio.play(id, audio, foreground, reply);
    }
    /** Only the active service lease and exact wake ticket may admit background cloud audio.
     * The caller additionally supplies its account/provider-consent and turn-validity guard.
     * NovaCloudAudio retains the unlocked-device, epoch and microphone-release checks. */
    private boolean serviceCloudEligible(WakeHandoff.Payload wake, java.util.function.BooleanSupplier valid) {
        return !closed && wake != null && valid.getAsBoolean()
            && "service".equals(NovaSpeechRuntime.ownerKind()) && NovaSpeechRuntime.currentIs(this)
            && SkarInteractionService.backgroundTurnActive()
            && WakeHandoff.peek(wake.token, wake.ownerScope, System.currentTimeMillis()) != null;
    }
    void serviceCloudStart(String id, WakeHandoff.Payload wake, java.util.function.BooleanSupplier valid, NovaCloudAudio.Reply reply) {
        assertMain();
        if (!serviceCloudEligible(wake, valid) || busy() || audioCue.active()) { reply.complete(null, "Cloud voice turn is no longer active."); return; }
        cloudAudio.start(id, () -> serviceCloudEligible(wake, valid), true, reply);
    }
    void serviceCloudPlay(String id, String audio, WakeHandoff.Payload wake, java.util.function.BooleanSupplier valid, NovaCloudAudio.Reply reply) {
        assertMain();
        if (!serviceCloudEligible(wake, valid) || busy() || audioCue.active()) { reply.complete(null, "Cloud voice turn is no longer active."); return; }
        cloudAudio.play(id, audio, () -> serviceCloudEligible(wake, valid), true, reply);
    }
    void cloudCancel(String id) { assertMain(); cloudAudio.cancel(id); }
    private static void assertMain() {
        if (Looper.myLooper() != Looper.getMainLooper()) throw new IllegalStateException("Speech engine requires main looper");
    }
    boolean busy() { assertMain(); return cloudAudio.busy() || pending != null || speechReply != null || speechDraining || promptReply != null; }
    boolean canYieldToService() { assertMain(); return !closed && !busy() && !audioCue.active(); }
    void answerReadyCue(Runnable done) { controlPrompt("answer", error -> done.run()); }
    void stopRecognition() { assertMain(); cloudAudio.cancel(null); cancelPrompt("Listening stopped"); finish(null, "Listening stopped"); }
    private SpeechCompletion promptReply;
    private Runnable promptHandoffTimeout;
    /** Pause the wake recorder before speaking a short control prompt. No detector
     * is opened during the prompt, so the recognizer cannot capture its own greeting. */
    void controlPrompt(String kind, SpeechCompletion call) {
        assertMain();
        if (closed || busy() || NovaBargeIn.microphoneBlocked()) { call.complete("Speech prompt unavailable"); return; }
        promptReply = call;
        promptHandoffTimeout = () -> finishPrompt(call, "Speech prompt microphone handoff failed");
        recognitionHandler.postDelayed(promptHandoffTimeout, 3000L);
        if (!KarmaWakeService.pauseForCommand(context, () -> {
            if (promptReply != call || closed) return;
            clearPromptHandoff();
            speakInternal(NovaVoicePrompt.choose(kind), true, false, error -> finishPrompt(call, error));
        })) finishPrompt(call, "Speech prompt microphone handoff failed");
    }
    private void clearPromptHandoff() {
        if (promptHandoffTimeout != null) recognitionHandler.removeCallbacks(promptHandoffTimeout);
        promptHandoffTimeout = null;
    }
    private void finishPrompt(SpeechCompletion expected, String error) {
        if (promptReply != expected) return;
        promptReply = null;
        clearPromptHandoff();
        expected.complete(error);
    }
    private void cancelPrompt(String error) {
        SpeechCompletion old = promptReply;
        if (old == null) return;
        promptReply = null;
        clearPromptHandoff();
        if (voiceReady && voice != null) voice.stop();
        finishSpeech(false);
        old.complete(error);
    }
    void listenWithPrompt(String kind, RecognitionClient call) {
        if (kind == null) { listen(call); return; }
        controlPrompt(kind, error -> {
            if (closed || context.getSystemService(android.app.KeyguardManager.class).isDeviceLocked() || "Listening stopped".equals(error) || "Speech stopped".equals(error)) call.failed("Listening stopped");
            else listen(call); // TTS unavailable must not disable an otherwise safe recognizer.
        });
    }
    void close() {
        assertMain();
        if (closed) return;
        closed = true;
        audioCue.stop();
        stopRecognition();
        stopSpeaking();
        voiceGeneration++;
        if (voice != null) { voice.shutdown(); voice = null; }
        voiceReady = false;
        NovaDiagnosticJournal.record("native_speech_engine_closed");
    }

    private SpeechRecognizer recognizer;
    private RecognitionClient pending;
    private final android.os.Handler recognitionHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private Runnable recognitionWatchdog;
    private Runnable handoffTimeout;
    private final NovaAudioCue audioCue = new NovaAudioCue();
    private TextToSpeech voice;
    private boolean voiceReady;
    private String queuedSpeech;
    private boolean requireUnlocked;
    private SpeechCompletion speechReply;
    private NovaBargeIn bargeIn;
    private boolean speechDraining;
    private boolean interruptibleChunk, stopInterruptibleChunk;
    private int utteranceSequence;
    private int voiceGeneration;
    private Runnable speechWatchdog;
    private AudioManager audioManager;
    private final AudioManager.OnAudioFocusChangeListener speechFocusListener = change -> {
        if (change < AudioManager.AUDIOFOCUS_GAIN && voice != null) {
            NovaDiagnosticJournal.record("tts_audio_focus_lost");
            voice.stop();
            finishSpeech(false);
        }
    };

    void speak(String text, boolean unlocked, SpeechCompletion call) {
        assertMain();
        if (promptReply != null) { call.complete("Control speech still active"); return; }
        speakInternal(text, unlocked, true, call);
    }

    private void speakInternal(String text, boolean unlocked, boolean allowInterrupt, SpeechCompletion call) {
        assertMain();
        if (closed) { call.complete("Speech engine closed"); return; }
        if (cloudAudio.busy() || speechDraining || pending != null || NovaBargeIn.microphoneBlocked()) { call.complete("Microphone or speech is still active"); return; }
        text = text.trim();
        if (text.isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()) {
            call.complete("Invalid speech output");
            return;
        }
        NovaDiagnosticJournal.record("tts_requested");
        if (unlocked &&
            context.getSystemService(android.app.KeyguardManager.class).isDeviceLocked()) {
            NovaDiagnosticJournal.record("tts_locked");
            call.complete("Unlock Karma before reciting a private reply."); return;
        }
        if (KarmaWakeService.calibrationActive()) { call.complete("Finish calibration first."); return; }
        audioCue.stop();
        if (voiceReady && voice != null) voice.stop();
        finishSpeech(false);
        if (!requestSpeechFocus()) {
            NovaDiagnosticJournal.record("tts_audio_focus_denied");
            call.complete("Audio focus is unavailable. Stop or pause other audio and try again.");
            return;
        }
        speechReply = call;
        requireUnlocked = unlocked;
        utteranceSequence++;
        queuedSpeech = text;
        interruptibleChunk = allowInterrupt && unlocked && NovaBargeIn.playbackAllowed(text);
        stopInterruptibleChunk = allowInterrupt && unlocked && NovaBargeIn.stopAllowed(text);
        // A missing engine initialization callback must not block the assistant indefinitely.
        armSpeechWatchdog(15_000L);
        if (voice == null) {
            NovaDiagnosticJournal.record("tts_engine_initializing");
            final int engineGeneration = ++voiceGeneration;
            voice = new TextToSpeech(context, status -> recognitionHandler.post(() -> {
                if (voice == null || voiceGeneration != engineGeneration) return;
                voiceReady = status == TextToSpeech.SUCCESS && useOfflineVoice();
                if (voiceReady) {
                    NovaDiagnosticJournal.record("tts_voice_ready");
                    voice.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) { recognitionHandler.post(() -> {
                            if (!String.valueOf(utteranceSequence).equals(id) || speechReply == null) return;
                            NovaDiagnosticJournal.record("tts_started");
                            if ((interruptibleChunk || stopInterruptibleChunk) && bargeIn == null) {
                                final SpeechCompletion expected = speechReply;
                                final long epoch = KarmaRequestRuntime.sessionEpoch();
                                if (epoch < 0 || !KarmaRequestRuntime.isSessionEpochCurrent(epoch)) return;
                                bargeIn = NovaBargeIn.start(context, interruptibleChunk ? () -> {
                                    if (closed || speechReply != expected || !KarmaRequestRuntime.isSessionEpochCurrent(epoch)) return;
                                    try {
                                        if (voice != null && voice.stop() == TextToSpeech.SUCCESS) {
                                            NovaDiagnosticJournal.record("tts_interrupted_by_sorry");
                                            finishSpeech(false, NovaBargeIn.INTERRUPTED);
                                        }
                                    } catch (RuntimeException error) { NovaDiagnosticJournal.record("barge_in_unavailable"); }
                                } : null, stopInterruptibleChunk ? () -> {
                                    if (closed || speechReply != expected || !KarmaRequestRuntime.isSessionEpochCurrent(epoch)) return;
                                    try {
                                        if (voice != null && voice.stop() == TextToSpeech.SUCCESS) {
                                            NovaDiagnosticJournal.record("tts_interrupted_by_stop");
                                            finishSpeech(false, NovaBargeIn.ENDED);
                                        }
                                    } catch (RuntimeException error) { NovaDiagnosticJournal.record("barge_in_unavailable"); }
                                } : null);
                            }
                        }); }
                        @Override public void onDone(String id) { finishUtterance(id, true); }
                        @Override public void onError(String id) { finishUtterance(id, false); }
                        @Override public void onError(String id, int code) {
                            recognitionHandler.post(() -> {
                                if (!String.valueOf(utteranceSequence).equals(id) || speechReply == null) return;
                                String reason = code == TextToSpeech.ERROR_NOT_INSTALLED_YET ? "tts_engine_error_not_installed" :
                                    code == TextToSpeech.ERROR_OUTPUT ? "tts_engine_error_output" :
                                    code == TextToSpeech.ERROR_SERVICE ? "tts_engine_error_service" :
                                    code == TextToSpeech.ERROR_SYNTHESIS ? "tts_engine_error_synthesis" : "tts_engine_error_other";
                                NovaDiagnosticJournal.record(reason);
                                finishSpeech(false);
                            });
                        }
                        @Override public void onStop(String id, boolean interrupted) {
                            recognitionHandler.post(() -> {
                                if (!String.valueOf(utteranceSequence).equals(id) || speechReply == null) return;
                                NovaDiagnosticJournal.record("tts_cancelled");
                                finishSpeech(false);
                            });
                        }
                    });
                    speakQueued();
                } else {
                    NovaDiagnosticJournal.record(status == TextToSpeech.SUCCESS ? "tts_offline_voice_unavailable" : "tts_engine_init_failed");
                    voice.shutdown();
                    voice = null;
                    finishSpeech(false, status == TextToSpeech.SUCCESS ? "No installed offline English text-to-speech voice. Check Android text-to-speech settings." : "Text-to-speech engine initialization failed.");
                }
            }));
        } else {
            speakQueued();
        }
    }

    private void finishUtterance(String id, boolean done) {
        recognitionHandler.post(() -> {
            if (String.valueOf(utteranceSequence).equals(id) && speechReply != null) finishSpeech(done);
        });
    }

    private void armSpeechWatchdog(long timeoutMs) {
        if (speechWatchdog != null) recognitionHandler.removeCallbacks(speechWatchdog);
        final SpeechCompletion expected = speechReply;
        speechWatchdog = () -> {
            if (speechReply != expected || expected == null) return;
            android.util.Log.w("NovaWake", "native_tts_watchdog");
            NovaDiagnosticJournal.record("native_tts_watchdog");
            if (voice != null) {
                if (voiceReady) voice.stop();
                else { voiceGeneration++; voice.shutdown(); voice = null; }
            }
            finishSpeech(false);
        };
        recognitionHandler.postDelayed(speechWatchdog, timeoutMs);
    }

    private void finishSpeech(boolean done) { finishSpeech(done, "Speech output stopped or unavailable"); }

    private void finishSpeech(boolean done, String error) {
        if (speechWatchdog != null) {
            recognitionHandler.removeCallbacks(speechWatchdog);
            speechWatchdog = null;
        }
        queuedSpeech = null;
        SpeechCompletion reply = speechReply;
        speechReply = null;
        requireUnlocked = false;
        abandonSpeechFocus();
        interruptibleChunk = false; stopInterruptibleChunk = false;
        if (reply == null) return;
        NovaBargeIn capture = bargeIn; bargeIn = null;
        speechDraining = capture != null;
        java.util.function.Consumer<Boolean> complete = released -> {
            speechDraining = false;
            String result = !released ? "Interruption microphone release failed" : closed ? "Speech engine closed" : done ? null : error;
            NovaDiagnosticJournal.record(result == null ? "tts_completed" : (NovaBargeIn.INTERRUPTED.equals(result) || NovaBargeIn.ENDED.equals(result)) ? "tts_cancelled" : "tts_failed");
            reply.complete(result);
        };
        if (capture == null) complete.accept(true); else capture.stop(complete);
    }

    private boolean requestSpeechFocus() {
        if (audioManager == null) audioManager = (AudioManager) context.getSystemService(android.content.Context.AUDIO_SERVICE);
        return audioManager != null && audioManager.requestAudioFocus(speechFocusListener, AudioManager.STREAM_MUSIC,
            AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void abandonSpeechFocus() {
        if (audioManager != null) audioManager.abandonAudioFocus(speechFocusListener);
    }

    private static Locale commandLanguage() {
        Locale locale = Locale.getDefault();
        return "en".equals(locale.getLanguage()) ? locale : Locale.US;
    }

    private boolean useOfflineVoice() {
        var voices = voice.getVoices();
        if (voices == null) return false;
        var candidates = new java.util.ArrayList<>(voices);
        candidates.sort(java.util.Comparator.comparing(candidate -> !commandLanguage().equals(candidate.getLocale())));
        for (var candidate : candidates) {
            if (candidate.isNetworkConnectionRequired() || !"en".equals(candidate.getLocale().getLanguage()) ||
                (candidate.getFeatures() != null && candidate.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) continue;
            try { if (voice.setVoice(candidate) == TextToSpeech.SUCCESS) return true; }
            catch (RuntimeException ignored) { /* Another installed voice may be usable. */ }
        }
        return false;
    }

    private void speakQueued() {
        if (!voiceReady || queuedSpeech == null) return;
        // The device can lock during asynchronous TTS engine initialization.
        if (speechReply != null && requireUnlocked &&
            context.getSystemService(android.app.KeyguardManager.class).isDeviceLocked()) {
            NovaDiagnosticJournal.record("tts_locked");
            finishSpeech(false, "Unlock Karma before reciting a private reply.");
            return;
        }
        String text = queuedSpeech;
        queuedSpeech = null;
        // Size-dependent upper bound for a chunk, not a short timeout on long legitimate speech.
        armSpeechWatchdog(Math.max(15_000L, Math.min(300_000L, 15_000L + 110L * text.length())));
        if (voice.speak(text, TextToSpeech.QUEUE_FLUSH, null, String.valueOf(utteranceSequence)) == TextToSpeech.ERROR) {
            NovaDiagnosticJournal.record("tts_enqueue_failed");
            finishSpeech(false);
        }
    }

    void stopSpeaking() {
        assertMain();
        cloudAudio.cancel(null);
        cancelPrompt("Speech stopped");
        audioCue.stop();
        if (voiceReady && voice != null) voice.stop();
        finishSpeech(false);
    }

    void listen(RecognitionClient call) {
        assertMain();
        if (closed) { call.failed("Speech engine closed"); return; }
        if (cloudAudio.busy() || promptReply != null || speechReply != null || speechDraining || NovaBargeIn.microphoneBlocked()) { call.failed("Speech microphone still active"); return; }
        if (pending != null) {
            call.failed("Already listening");
            return;
        }
        pending = call;
        NovaDiagnosticJournal.record("native_recognition_started");
        // JS supports at most 45s capture + 10s startup + 3s finalization.
        // Native hard cap also covers a missing callback while WebView is suspended.
        recognitionWatchdog = () -> {
            if (pending == call) {
                android.util.Log.w("NovaWake", "native_recognition_watchdog");
                NovaDiagnosticJournal.record("native_recognition_watchdog");
                finish(null, "recognition-timeout");
            }
        };
        recognitionHandler.postDelayed(recognitionWatchdog, 60_000L);
        handoffTimeout = () -> {
            if (pending == call) {
                NovaDiagnosticJournal.record("native_recognition_handoff_timeout");
                finish(null, "The wake microphone did not release. Try the microphone again in a moment.");
            }
        };
        recognitionHandler.postDelayed(handoffTimeout, 3_000L);
        boolean handoffStarted = KarmaWakeService.pauseForCommand(context, () -> {
            if (pending != call) return;
            clearHandoffTimeout();
            requestCommandMic(call);
        });
        if (!handoffStarted && pending == call) {
            clearHandoffTimeout();
            finish(null, "The wake microphone is still releasing. Wait a moment, then try again.");
        }
    }

    String finishListening() {
        assertMain();
        if (pending == null || recognizer == null) return "Not listening";
        try { recognizer.stopListening(); return null; }
        catch (RuntimeException error) { return "Could not finish speech recognition"; }
    }

    private void requestCommandMic(RecognitionClient call) {
        if (pending != call) return;
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            try { call.requestMicrophone(() -> startRecognition(call)); }
            catch (RuntimeException error) { finish(null, "Microphone permission denied"); }
        } else startRecognition(call);
    }

    private void startRecognition(RecognitionClient call) {
        assertMain();
        if (pending != call || recognizer != null) return;
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            NovaDiagnosticJournal.record("native_recognition_permission_denied");
            finish(null, "Microphone permission denied");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
            finish(null, "On-device speech recognition unavailable. You can still type commands.");
            return;
        }
        try {
            recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context);
            recognizer.setRecognitionListener(new RecognitionListener() {
                public void onReadyForSpeech(Bundle params) {
                    if (pending == call) {
                        android.util.Log.i("NovaWake", "native_recognition_ready");
                        NovaDiagnosticJournal.record("native_recognition_ready");
                        call.activity();
                    }
                }
                public void onBeginningOfSpeech() { if (pending == call) call.activity(); }
                public void onRmsChanged(float rms) {}
                public void onBufferReceived(byte[] buffer) {}
                public void onEndOfSpeech() {}
                public void onPartialResults(Bundle results) {
                    if (pending != call) return;
                    call.activity();
                    ArrayList<String> partial = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (partial != null && !partial.isEmpty()) {
                        call.partial(partial.get(0));
                    }
                }
                public void onEvent(int type, Bundle params) {}
                public void onError(int code) {
                    if (pending != call) return;
                    switch (code) {
                        case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
                        case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
                            finish(null, "Install or enable offline English speech in Android settings, then try again.");
                            break;
                        case SpeechRecognizer.ERROR_NO_MATCH:
                            finish(null, "no-match");
                            break;
                        case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                            finish(null, "no-speech");
                            break;
                        default:
                            finish(null, "On-device speech recognition failed (" + code + "). You can still type commands.");
                    }
                }
                public void onResults(Bundle results) {
                    if (pending != call) return;
                    ArrayList<String> words = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    float[] scores = results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES);
                    finish(words == null || words.isEmpty() ? null : words.get(0), "No speech recognized",
                        scores != null && scores.length > 0 ? scores[0] : null);
                }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, commandLanguage().toLanguageTag());
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1400L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L);
            recognizer.startListening(intent);
        } catch (RuntimeException error) {
            finish(null, "On-device speech recognition unavailable. You can still type commands.");
        }
    }

    private void clearHandoffTimeout() {
        if (handoffTimeout != null) { recognitionHandler.removeCallbacks(handoffTimeout); handoffTimeout = null; }
    }

    private void finish(String transcript, String error) {
        finish(transcript, error, null);
    }

    private void finish(String transcript, String error, Float confidence) {
        RecognitionClient call = pending;
        pending = null;
        clearHandoffTimeout();
        if (recognitionWatchdog != null) {
            recognitionHandler.removeCallbacks(recognitionWatchdog);
            recognitionWatchdog = null;
        }
        if (recognizer != null) {
            SpeechRecognizer previous = recognizer;
            recognizer = null;
            try { previous.destroy(); } catch (RuntimeException ignored) { }
        }
        if (call == null) return;
        NovaDiagnosticJournal.record(transcript == null ? "native_recognition_failed" : "native_recognition_completed");
        if (transcript == null) call.failed(error);
        else call.result(transcript, confidence != null && Float.isFinite(confidence) ? confidence : null);
    }

}
