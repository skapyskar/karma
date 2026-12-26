package com.karma.app;

import android.app.Notification;
import android.content.Context;
import android.content.ComponentName;
import android.service.voice.VoiceInteractionService;
import androidx.core.content.ContextCompat;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import java.util.function.Consumer;
import java.io.File;
import java.io.IOException;
import java.net.URL;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.concurrent.Executors;
import java.util.zip.ZipInputStream;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.RecognitionListener;
import org.vosk.android.SpeechService;

public final class KarmaWakeService extends Service implements RecognitionListener {
    static final String STOP = "com.karma.app.STOP_WAKE";
    static final String WAKE_TOKEN = "karma.wakeToken";
    static final String WAKE_CORRELATION_ID = "karma.wakeCorrelationId";
    static final String WAKE_COMMAND = "karma.wakeCommand";
    static final String WAKE_CONFIDENCE = "karma.wakeConfidence";
    static final String WAKE_HAS_CONFIDENCE = "karma.wakeHasConfidence";
    static final String WAKE_OWNER_SCOPE = "karma.wakeOwnerScope";
    static final String WAKE_EXPIRES_AT = "karma.wakeExpiresAt";
    private static final String LISTEN_CHANNEL = NovaNotificationCoordinator.CHANNEL;
    private static final String ACKNOWLEDGED_WAKE_ID = "wakeAcknowledgedEventId";
    private static final String ACKNOWLEDGED_WAKE_SCOPE = "wakeAcknowledgedEventScope";
    private static final String ACKNOWLEDGED_WAKE_EXPIRES = "wakeAcknowledgedEventExpires";
    private static final int LISTEN_NOTICE = NovaNotificationCoordinator.ID;
    private static final String MODEL_NAME = "vosk-model-small-en-us-0.15";
    private static final int MODEL_BYTES = 41205931;
    private static final String MODEL_SHA256 = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498";
    private static final Object MODEL_LOCK = new Object();
    private static final WakeMicHandoff MIC_HANDOFF = new WakeMicHandoff();
    static volatile String status = "off";
    static volatile String failureReason = "";
    private static volatile int automaticOffRestartAttempts;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final java.util.concurrent.ExecutorService worker = Executors.newSingleThreadExecutor();
    private Model model;
    private Recognizer recognizer;
    private SpeechService listener;
    // Only the main thread changes this ownership token. It survives service teardown
    // until the Sherpa worker has actually released its recorder.
    private static NovaKeywordDetector activeSherpa;
    private static volatile CalibrationTrial calibration;
    private static boolean sherpaFailedThisProcess;
    private NovaKeywordDetector sherpa;
    private boolean destroyed;
    private final NovaLockScreenControl stopControl = new NovaLockScreenControl();
    // Main-thread-owned foreground service; recorder lifetime is independent.
    private static KarmaWakeService running;
    private static boolean backgroundRearmPending;
    private boolean modelLoading;
    private long detectorGeneration;

    private static void trace(String event) {
        android.util.Log.i("NovaWake", event + " state=" + status);
        NovaDiagnosticJournal.record(event);
    }
    private WakeProfile wakeProfile = WakeProfile.defaults();
    private int recoveryAttempts;
    private Runnable recoveryRunnable;
    private Runnable stableListeningRunnable;

    static String setWakeSession(Context context, String accountId, String sessionNonce) {
        String scope = WakeSessionScope.create(accountId, sessionNonce);
        if (scope == null) return null;
        var preferences = context.getSharedPreferences("skar", MODE_PRIVATE);
        String previous = preferences.getString("wakeSessionScope", "");
        if (!scope.equals(previous)) {
            if (!previous.isEmpty()) {
                SkarInteractionService.cancelBackgroundTurn();
                NovaSpeechRuntime.invalidateSession();
                NovaWorkerHost.invalidateSession();
            }
            NovaDiagnosticJournal.fenceScope(context, scope);
            cancelCalibration();
            clearWake();
            if (!KarmaFocusAlarm.replaceWakeScope(context,scope)) return null;
        }
        return scope;
    }

    static WakeHandoff.Payload peekWake(Intent intent, Context context, String accountId, String sessionNonce) {
        String currentScope = setWakeSession(context, accountId, sessionNonce);
        if (currentScope == null) {
            clearWake();
            return null;
        }
        if (intent == null) return null;
        long now = System.currentTimeMillis();
        String token = intent.getStringExtra(WAKE_TOKEN);
        WakeHandoff.Payload pending = WakeHandoff.peek(token, currentScope, now);
        if (pending != null || token == null) return pending;
        Float confidence = intent.getBooleanExtra(WAKE_HAS_CONFIDENCE, false)
            ? intent.getFloatExtra(WAKE_CONFIDENCE, Float.NaN) : null;
        var preferences = context.getSharedPreferences("skar", MODE_PRIVATE);
        return WakeHandoff.restore(token, intent.getStringExtra(WAKE_CORRELATION_ID),
            intent.getStringExtra(WAKE_COMMAND), confidence, intent.getStringExtra(WAKE_OWNER_SCOPE),
            intent.getLongExtra(WAKE_EXPIRES_AT, 0L), currentScope, now,
            preferences.getString(ACKNOWLEDGED_WAKE_ID, ""), preferences.getString(ACKNOWLEDGED_WAKE_SCOPE, ""),
            preferences.getLong(ACKNOWLEDGED_WAKE_EXPIRES, 0L));
    }

    static void clearWakeIntent(Intent intent) {
        if (intent == null) return;
        intent.removeExtra(WAKE_TOKEN);
        intent.removeExtra(WAKE_CORRELATION_ID);
        intent.removeExtra(WAKE_COMMAND);
        intent.removeExtra(WAKE_CONFIDENCE);
        intent.removeExtra(WAKE_HAS_CONFIDENCE);
        intent.removeExtra(WAKE_OWNER_SCOPE);
        intent.removeExtra(WAKE_EXPIRES_AT);
    }

    static boolean acknowledgeWake(Context context, String correlationId, String accountId, String sessionNonce) {
        String currentScope = WakeSessionScope.create(accountId, sessionNonce);
        String configured = context.getSharedPreferences("skar", MODE_PRIVATE).getString("wakeSessionScope", "");
        if (!WakeSessionScope.matches(configured, currentScope)) return false;
        long now = System.currentTimeMillis();
        if (!WakeHandoff.acknowledge(correlationId, currentScope, now)) return false;
        context.getSharedPreferences("skar", MODE_PRIVATE).edit()
            .putString(ACKNOWLEDGED_WAKE_ID, correlationId)
            .putString(ACKNOWLEDGED_WAKE_SCOPE, currentScope)
            .putLong(ACKNOWLEDGED_WAKE_EXPIRES, now + WakeHandoff.TTL_MILLIS).apply();
        return true;
    }

    static boolean isSelected(Context context) {
        return VoiceInteractionService.isActiveService(context, new ComponentName(context, SkarInteractionService.class));
    }

    static WakeProfile readProfile(Context context) {
        var prefs = context.getSharedPreferences("skar", MODE_PRIVATE);
        WakeProfile selected = WakeProfile.create(prefs.getString("wakePhrase", WakeProfile.DEFAULT_PHRASE),
            prefs.getString("wakeSensitivity", WakeProfile.DEFAULT_SENSITIVITY));
        return selected == null ? WakeProfile.defaults() : selected;
    }

    // Called on the main thread. A running detector keeps its immutable profile.
    static boolean saveProfile(Context context, WakeProfile profile) {
        if (profile == null || isEnabled(context) || activeSherpa != null ||
            MIC_HANDOFF.isWaitingForRelease() || WakeRecoveryPolicy.requiresMicrophoneHandoff(status)) return false;
        clearWake();
        boolean saved = context.getSharedPreferences("skar", MODE_PRIVATE).edit()
            .putString("wakePhrase", profile.phrase).putString("wakeSensitivity", profile.sensitivity).commit();
        if (saved) sherpaFailedThisProcess = false;
        return saved;
    }

    static boolean isEnabled(Context context) {
        return context.getSharedPreferences("skar", MODE_PRIVATE).getBoolean("wakeEnabled", false);
    }

    static synchronized void setEnabled(Context context, boolean enabled) {
        context.getSharedPreferences("skar", MODE_PRIVATE).edit().putBoolean("wakeEnabled", enabled).apply();
        if (enabled) automaticOffRestartAttempts = 0;
        else {
            NovaMutationAuthorization.clearOfflineTask();
            if (running != null) running.stopControl.clear();
        }
    }

    static synchronized void resumeIfEnabled(Context context) {
        if (NovaCloudAudio.isActive() || NovaBargeIn.deferWakeIfBlocked() || SkarInteractionService.backgroundTurnActive() || activeSherpa != null) return;
        if (running == null && !MIC_HANDOFF.isMicrophoneFree()) return;
        // Do not start a new detector while the previous wake service is tearing down.
        if ("handoff".equals(status) && !MIC_HANDOFF.isReleaseConfirmed()) return;
        if (!WakeRecoveryPolicy.shouldStart(status, isEnabled(context), isSelected(context),
            WakeHandoff.isPending(System.currentTimeMillis()), MIC_HANDOFF.isWaitingForRelease())) return;
        if ("off".equals(status)) {
            if (!WakeRecoveryPolicy.shouldRearmAfterServiceStop(automaticOffRestartAttempts)) {
                status = "unavailable";
                failureReason = "automatic_restart_limit_reached";
                return;
            }
            automaticOffRestartAttempts++;
        }
        // An ordinary command handoff keeps the existing foreground service.
        // Rearm its recorder directly instead of asking Android to start a new FGS.
        if (running != null) {
            if ("handoff".equals(status) && MIC_HANDOFF.isReleaseConfirmed()) {
                running.resumeRecorder();
            }
            return;
        }
        // Claim the restart before queuing the foreground-service start. Both
        // the WebView and VoiceInteractionService can request recovery at once.
        status = "starting";
        failureReason = "";
        MIC_HANDOFF.markWakeStarting();
        try {
            ContextCompat.startForegroundService(context, new Intent(context, KarmaWakeService.class));
        } catch (RuntimeException error) {
            status = "unavailable";
            failureReason = "foreground_service_start_rejected";
            // No recorder was created by this rejected start.
            MIC_HANDOFF.confirmRelease();
            trace("foreground_start_rejected");
        }
    }

    static boolean pauseForCommand(Context context, Runnable onMicrophoneReleased) {
        if (calibration != null || MIC_HANDOFF.isWaitingForRelease()) return false;
        if ("handoff".equals(status)) {
            Runnable released = MIC_HANDOFF.awaitReleaseOrReturn(onMicrophoneReleased);
            if (released != null) released.run();
            return true;
        }
        if (running != null && WakeRecoveryPolicy.requiresMicrophoneHandoff(status)) {
            MIC_HANDOFF.awaitRelease(onMicrophoneReleased);
            running.pauseRecorder();
            return true;
        }
        // A queued start or unresolved release is not evidence that the mic is free.
        // Reject safely; never start a second recorder based on stopService's result.
        if (activeSherpa != null || !MIC_HANDOFF.isMicrophoneFree() ||
            WakeRecoveryPolicy.requiresMicrophoneHandoff(status)) return false;
        onMicrophoneReleased.run();
        return true;
    }

    private void pauseRecorder() {
        status = "handoff";
        if (recoveryRunnable != null) { main.removeCallbacks(recoveryRunnable); recoveryRunnable = null; }
        if (stableListeningRunnable != null) { main.removeCallbacks(stableListeningRunnable); stableListeningRunnable = null; }
        NovaNotificationCoordinator.updateWake(this, ongoing("Wake listening paused for the assistant. Open Karma if it does not resume."));
        trace("recorder_pause_requested");
        if (sherpa != null) {
            sherpa.requestStop(); // The worker confirms actual microphone release.
        } else {
            try {
                releaseDetector();
                confirmMicrophoneRelease();
            } catch (RuntimeException error) {
                // Fail closed: do not give command recognition an unconfirmed mic.
                fail("unavailable", "microphone_release_failed");
            }
        }
    }

    private void resumeRecorder() {
        if (destroyed || running != this || !WakeRecoveryPolicy.shouldResumeRetainedService(status,
            isEnabled(this), isSelected(this), WakeHandoff.isPending(System.currentTimeMillis()),
            MIC_HANDOFF.isWaitingForRelease(), MIC_HANDOFF.isReleaseConfirmed())) return;
        MIC_HANDOFF.markWakeStarting();
        status = "preparing";
        failureReason = "";
        NovaNotificationCoordinator.updateWake(this, ongoing("Preparing the offline wake phrase…"));
        trace("recorder_rearm_same_service");
        if (NovaKeywordDetector.available() && !sherpaFailedThisProcess) startSherpa();
        else if (model != null) startDetector(model);
        else loadVoskModel();
    }

    static void disable(Context context) {
        cancelCalibration();
        setEnabled(context, false);
        SkarInteractionService.cancelBackgroundTurn();
        backgroundRearmPending = false;
        automaticOffRestartAttempts = 0;
        status = "off";
        failureReason = "";
        clearWake();
        context.stopService(new Intent(context, KarmaWakeService.class));
    }

    // Foreground-only trial. Uses the same detector and ownership lock as hands-free wake,
    // but never hands audio or a detection to command execution. No audio is persisted.
    interface CalibrationResult { void complete(Boolean detected, String error, CalibrationAudioStats.Snapshot audio, long setupMs, long detectionMs); }

    static boolean calibrationActive() { return calibration != null; }

    static boolean startCalibration(Context context, WakeProfile profile, CalibrationResult result, Consumer<CalibrationAudioStats.Snapshot> progress) {
        if (NovaBargeIn.microphoneBlocked() || profile == null || !NovaKeywordDetector.available() || isEnabled(context) ||
            activeSherpa != null || calibration != null || !MIC_HANDOFF.isMicrophoneFree() ||
            WakeRecoveryPolicy.requiresMicrophoneHandoff(status) || WakeHandoff.isPending(System.currentTimeMillis())) return false;
        CalibrationTrial trial = new CalibrationTrial(result, progress);
        calibration = trial;
        trial.detector = new NovaKeywordDetector(context.getApplicationContext(), profile, trial);
        activeSherpa = trial.detector;
        MIC_HANDOFF.markWakeStarting();
        status = "calibrating";
        failureReason = "";
        trial.handler.postDelayed(trial.deadline, 15_000L);
        try { trial.detector.start(); }
        catch (RuntimeException | LinkageError error) {
            // No second recorder is allowed if the worker could have acquired the mic.
            trial.stop("Could not start calibration.", null);
        }
        return true;
    }

    static void cancelCalibration() {
        if (calibration != null) calibration.cancel();
    }

    private static final class CalibrationTrial implements NovaKeywordDetector.Callback {
        final Handler handler = new Handler(Looper.getMainLooper());
        final CalibrationResult result;
        NovaKeywordDetector detector;
        boolean ready;
        boolean stopping;
        boolean answered;
        Boolean detected;
        String error;
        final Runnable deadline = () -> stop(ready ? null : "Detector did not become ready.", ready ? Boolean.FALSE : null);
        final Runnable releaseDeadline = () -> answer(null, "Microphone release not confirmed. Close and reopen Karma before retrying.");

        final CalibrationAudioStats audioStats = new CalibrationAudioStats();
        final Consumer<CalibrationAudioStats.Snapshot> progress;
        final long startedAt = SystemClock.elapsedRealtime();
        long readyAt, detectionMs = -1;
        // This timestamp is only accessed by the detector worker.
        long lastProgress;
        CalibrationTrial(CalibrationResult result, Consumer<CalibrationAudioStats.Snapshot> progress) {
            this.result = result; this.progress = progress;
        }
        @Override public void audio(short[] buffer, int count) {
            audioStats.add(buffer, count);
            long now = SystemClock.elapsedRealtime();
            if (now - lastProgress < 250) return;
            lastProgress = now;
            CalibrationAudioStats.Snapshot snapshot = audioStats.snapshot();
            handler.post(() -> {
                if (calibration == this && ready && !stopping) progress.accept(snapshot);
            });
        }

        void answer(Boolean value, String problem) {
            if (answered) return;
            answered = true;
            result.complete(value, problem, audioStats.snapshot(), readyAt == 0 ? -1 : readyAt - startedAt, detectionMs);
        }

        void cancel() {
            if (stopping) {
                if (!answered) { error = "Calibration cancelled."; detected = null; }
            } else stop("Calibration cancelled.", null);
        }

        void stop(String problem, Boolean value) {
            if (stopping) return;
            stopping = true;
            error = problem;
            detected = value;
            handler.removeCallbacks(deadline);
            detector.requestStop();
            handler.postDelayed(releaseDeadline, 3_000L);
        }

        @Override public void listening(NovaKeywordDetector source) {
            handler.post(() -> {
                if (calibration != this || source != detector || stopping) return;
                ready = true;
                readyAt = SystemClock.elapsedRealtime();
                status = "calibration_listening";
                handler.removeCallbacks(deadline);
                handler.postDelayed(deadline, 8_000L);
            });
        }

        @Override public void detected(NovaKeywordDetector source) {
            handler.post(() -> {
                if (calibration == this && source == detector && ready && !stopping) {
                    detectionMs = SystemClock.elapsedRealtime() - readyAt;
                    stop(null, Boolean.TRUE);
                }
            });
        }

        @Override public void stopped(NovaKeywordDetector source, boolean released, boolean failed) {
            handler.post(() -> {
                if (calibration != this || source != detector) return;
                handler.removeCallbacks(deadline);
                handler.removeCallbacks(releaseDeadline);
                if (!released) {
                    status = "unavailable";
                    failureReason = "microphone_release_failed";
                    answer(null, "Microphone release failed. Restart Karma before retrying.");
                    return; // Fail closed: retain ownership token until process restarts.
                }
                calibration = null;
                activeSherpa = null;
                confirmMicrophoneRelease();
                status = "off";
                failureReason = "";
                if (failed || !stopping || !ready && error == null) answer(null, "Sherpa calibration failed; no trial recorded.");
                else answer(detected, error);
            });
        }
    }

    static void clearWake() {
        WakeHandoff.clear();
    }

    static void clearWakeSession(Context context) {
        NovaDiagnosticJournal.initialize(context);
        SkarInteractionService.cancelBackgroundTurn();
        NovaSpeechRuntime.invalidateSession();
        NovaWorkerHost.invalidateSession();
        NovaDiagnosticJournal.invalidate();
        KarmaFocusAlarm.replaceWakeScope(context,null);
        disable(context);
    }

    private boolean screenObserverRegistered;
    private final android.content.BroadcastReceiver screenObserver = new android.content.BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                NovaDiagnosticJournal.record("screen_off");
                NovaMutationAuthorization.clearOfflineTask();
                clearWake();
                SkarInteractionService.cancelBackgroundTurn();
                KarmaAssistantNotification.closePrivateSurfaceForLock(context);
            }
            else if (Intent.ACTION_SCREEN_ON.equals(action)) NovaDiagnosticJournal.record("screen_on");
            else if (Intent.ACTION_USER_PRESENT.equals(action)) NovaDiagnosticJournal.record("device_unlocked");
        }
    };
    @Override public void onCreate() {
        super.onCreate();
        NovaDiagnosticJournal.initialize(this);
        android.content.IntentFilter filter = new android.content.IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        try {
            ContextCompat.registerReceiver(this, screenObserver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
            screenObserverRegistered = true;
        } catch (RuntimeException ignored) { /* Optional diagnostics must not prevent startup. */ }
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        NovaDiagnosticJournal.initialize(this);
        trace(intent == null ? "wake_service_sticky_restart" : "wake_service_start_command");
        // Old service PendingIntents cannot stop a replacement service. New stop
        // controls are immutable broadcasts bound to this running instance.
        if (intent != null && STOP.equals(intent.getAction())) {
            if (running == this) return START_STICKY;
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!isEnabled(this)) {
            trace("wake_service_disabled");
            status = "off";
            failureReason = "";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!isSelected(this)) {
            trace("wake_service_role_missing");
            // Do not leave the shared state at "starting" after Android or the
            // user changes the assistant role while a queued service start runs.
            status = "unavailable";
            failureReason = "assistant_role_not_selected";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running == this) return START_STICKY;
        if (activeSherpa != null) {
            if (activeSherpa == sherpa) return START_STICKY;
            stopSelf();
            return START_NOT_STICKY;
        }
        if ("preparing".equals(status) || "listening".equals(status) || "reconnecting".equals(status)) return START_STICKY;
        MIC_HANDOFF.markWakeStarting();
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(LISTEN_CHANNEL, "Nova assistant", NotificationManager.IMPORTANCE_LOW));
        clearWake();
        try {
            Notification notice = ongoing("Preparing the offline wake phrase…");
            NovaNotificationCoordinator.startWake(this, notice);
        } catch (RuntimeException error) {
            status = "unavailable";
            failureReason = "foreground_service_start_rejected";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (notifications.getNotificationChannel(LISTEN_CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            fail("notifications_off", "notifications_disabled");
            return START_NOT_STICKY;
        }
        running = this;
        trace("foreground_service_started");
        wakeProfile = readProfile(this);
        if (NovaBargeIn.deferWakeIfBlocked()) {
            status = "handoff";
            confirmMicrophoneRelease(); // this new wake service has not opened any recorder
            return START_STICKY;
        }
        status = "preparing";
        if (NovaKeywordDetector.available() && !sherpaFailedThisProcess) {
            startSherpa();
        } else {
            loadVoskModel();
        }
        return START_STICKY;
    }

    private void startSherpa() {
        sherpa = new NovaKeywordDetector(getApplicationContext(), wakeProfile, new NovaKeywordDetector.Callback() {
            @Override public void listening(NovaKeywordDetector source) {
                main.post(() -> {
                    if (destroyed || activeSherpa != source || !"preparing".equals(status)) return;
                    markListening("Say " + wakeProfile.spokenPhrase() + ", then wait for the prompt. (Sherpa)");
                });
            }
            @Override public void detected(NovaKeywordDetector source) {
                main.post(() -> {
                    if (!destroyed && activeSherpa == source && "listening".equals(status)) handleWake("", null);
                });
            }
            @Override public void stopped(NovaKeywordDetector source, boolean released, boolean failed) {
                main.post(() -> onSherpaStopped(source, released, failed));
            }
        });
        activeSherpa = sherpa;
        sherpa.start();
    }

    private void onSherpaStopped(NovaKeywordDetector source, boolean released, boolean failed) {
        if (activeSherpa != source) return;
        if (!released) {
            // Fail closed: no command recorder or fallback may take ownership.
            status = "unavailable";
            failureReason = "microphone_release_failed";
            android.util.Log.w("NovaWake", "sherpa_recorder_release_failed");
            NovaDiagnosticJournal.record("sherpa_recorder_release_failed");
            if (!destroyed) stopSelf();
            return;
        }
        activeSherpa = null;
        sherpa = null;
        if (destroyed) {
            confirmMicrophoneRelease();
            return;
        }
        if ("handoff".equals(status)) {
            confirmMicrophoneRelease();
            return;
        }
        if (failed && isEnabled(this) && isSelected(this) &&
            ("preparing".equals(status) || "listening".equals(status))) {
            sherpaFailedThisProcess = true;
            android.util.Log.w("NovaWake", "sherpa_failed_using_vosk");
            NovaDiagnosticJournal.record("sherpa_failed_using_vosk");
            status = "preparing";
            loadVoskModel();
        } else {
            stopSelf();
        }
    }

    private void loadVoskModel() {
        if (modelLoading) return;
        modelLoading = true;
        worker.execute(() -> {
            try {
                File modelDirectory;
                synchronized (MODEL_LOCK) {
                    if (Thread.currentThread().isInterrupted()) return;
                    modelDirectory = prepareModel();
                }
                try {
                    Model loaded = new Model(modelDirectory.getPath());
                    main.post(() -> {
                        modelLoading = false;
                        if (destroyed) { loaded.close(); return; }
                        model = loaded;
                        // Loading can finish during a command handoff. Keep the
                        // model, but never acquire its microphone until rearmed.
                        if ("preparing".equals(status)) startDetector(loaded);
                    });
                } catch (IOException error) {
                    Files.deleteIfExists(new File(modelDirectory, ".ready").toPath());
                    throw error;
                }
            } catch (Exception error) {
                main.post(() -> {
                    modelLoading = false;
                    if (!destroyed && "preparing".equals(status)) fail("model_error", "offline_model_load_failed");
                });
            }
        });
    }

    private PendingIntent stopListeningIntent() {
        String scope = getSharedPreferences("skar", MODE_PRIVATE).getString("wakeSessionScope", "");
        String token = stopControl.issue(scope);
        if (token == null) return null;
        Intent stop = new Intent(this, StopReceiver.class).setAction(STOP)
            .setData(android.net.Uri.parse("karma-nova-stop://control/" + token))
            .putExtra("stopToken", token);
        return PendingIntent.getBroadcast(this, LISTEN_NOTICE, stop, PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification publicNotice(PendingIntent stop) {
        Notification.Builder notice = new Notification.Builder(this, LISTEN_CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("Nova · Karma")
            .setContentText("Unlock to use the assistant.").setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true).setOnlyAlertOnce(true);
        if (stop != null) notice.addAction(new Notification.Action.Builder(null, "Stop listening", stop).build());
        return notice.build();
    }

    public static final class StopReceiver extends android.content.BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null || !STOP.equals(intent.getAction())) return;
            KarmaWakeService owner = running;
            if (owner == null || owner.destroyed || !isEnabled(context)) return;
            String scope = context.getSharedPreferences("skar", MODE_PRIVATE).getString("wakeSessionScope", "");
            if (!owner.stopControl.consume(intent.getStringExtra("stopToken"), scope)) return;
            // No transcript, account data, WebView, API call or approval is involved.
            disable(context);
        }
    }

    private Notification ongoing(String text) {
        PendingIntent stop = stopListeningIntent();
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        var launch = PendingIntent.getActivity(this, LISTEN_NOTICE, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder notice = new Notification.Builder(this, LISTEN_CHANNEL).setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Nova · Karma").setContentText(text).setContentIntent(launch).setOngoing(true)
            .setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(publicNotice(stop));
        if (stop != null) notice.addAction(new Notification.Action.Builder(null, "Stop listening", stop).build());
        return notice.build();
    }

    private void startDetector(Model loaded) {
        if (destroyed) { loaded.close(); return; }
        model = loaded;
        try {
            // Use the model's normal vocabulary so a command spoken immediately after
            // the wake word is retained. The result is still accepted only when it
            // starts with the wake phrase.
            recognizer = new Recognizer(model, 16000f);
            listener = new SpeechService(recognizer, 16000f);
            final long generation = ++detectorGeneration;
            RecognitionListener callbacks = new RecognitionListener() {
                private void current(Runnable event) {
                    main.post(() -> {
                        if (!destroyed && generation == detectorGeneration) event.run();
                    });
                }
                @Override public void onResult(String result) { current(() -> KarmaWakeService.this.onResult(result)); }
                @Override public void onPartialResult(String result) {}
                @Override public void onFinalResult(String result) {}
                @Override public void onError(Exception error) { current(() -> scheduleRecovery()); }
                @Override public void onTimeout() { current(() -> scheduleRecovery()); }
            };
            if (!listener.startListening(callbacks)) { scheduleRecovery(); return; }
            markListening("Say " + wakeProfile.spokenPhrase() + " to call the assistant." + (sherpaFailedThisProcess ? " (Vosk fallback)" : " (Vosk)"));
        } catch (Exception error) {
            scheduleRecovery();
        }
    }

    private void markListening(String message) {
        status = "listening";
        failureReason = "";
        trace("recorder_listening");
        NovaNotificationCoordinator.updateWake(this, ongoing(message));
        if (stableListeningRunnable != null) main.removeCallbacks(stableListeningRunnable);
        stableListeningRunnable = () -> {
            stableListeningRunnable = null;
            if (!destroyed && "listening".equals(status)) {
                recoveryAttempts = 0;
                automaticOffRestartAttempts = 0;
            }
        };
        main.postDelayed(stableListeningRunnable, 60_000L);
    }

    private void scheduleRecovery() {
        if (destroyed || !("listening".equals(status) || "preparing".equals(status) || "reconnecting".equals(status))) return;
        if (recoveryRunnable != null) return;
        if (stableListeningRunnable != null) { main.removeCallbacks(stableListeningRunnable); stableListeningRunnable = null; }
        if (!isEnabled(this) || !isSelected(this)) { fail("off"); return; }
        releaseDetector();
        if (!WakeRecoveryPolicy.shouldRetry(recoveryAttempts)) {
            fail("unavailable", "microphone_recovery_exhausted");
            return;
        }
        long delay = WakeRecoveryPolicy.delayMillis(++recoveryAttempts);
        status = "reconnecting";
        NovaNotificationCoordinator.updateWake(this, ongoing("Reconnecting offline wake listening…"));
        recoveryRunnable = () -> {
            recoveryRunnable = null;
            if (!destroyed && "reconnecting".equals(status) && model != null) startDetector(model);
        };
        main.postDelayed(recoveryRunnable, delay);
    }

    private void releaseDetector() {
        detectorGeneration++;
        if (listener != null) { listener.stop(); listener.shutdown(); listener = null; }
        if (recognizer != null) { recognizer.close(); recognizer = null; }
    }

    private File prepareModel() throws Exception {
        File parent = new File(getNoBackupFilesDir(), "assistant-wake-v1");
        File installed = new File(parent, MODEL_NAME);
        if (new File(installed, ".ready").isFile()) return installed;
        Files.createDirectories(parent.toPath());
        File archive = new File(parent, "model.download");
        HttpsURLConnection network = (HttpsURLConnection) new URL(
            "https://alphacephei.com/vosk/models/" + MODEL_NAME + ".zip").openConnection();
        network.setConnectTimeout(10000);
        network.setReadTimeout(15000);
        network.setInstanceFollowRedirects(false);
        var digest = MessageDigest.getInstance("SHA-256");
        try {
            if (network.getResponseCode() != 200) throw new IOException("Model unavailable");
            long copied = 0;
            try (var in = network.getInputStream(); var out = Files.newOutputStream(archive.toPath())) {
                byte[] buffer = new byte[16384];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    if (Thread.currentThread().isInterrupted() || (copied += count) > MODEL_BYTES) throw new IOException("Download stopped");
                    digest.update(buffer, 0, count);
                    out.write(buffer, 0, count);
                }
            }
            var hash = new StringBuilder();
            for (byte item : digest.digest()) hash.append(String.format(java.util.Locale.ROOT, "%02x", item & 0xff));
            if (copied != MODEL_BYTES || !MODEL_SHA256.contentEquals(hash)) throw new IOException("Model verification failed");
            try (var zip = new ZipInputStream(Files.newInputStream(archive.toPath()))) {
                java.util.zip.ZipEntry entry;
                while ((entry = zip.getNextEntry()) != null) {
                    if (Thread.currentThread().isInterrupted()) throw new IOException("Unpack stopped");
                    var path = parent.toPath().resolve(entry.getName()).normalize();
                    if (!path.startsWith(installed.toPath())) throw new IOException("Unexpected model path");
                    if (entry.isDirectory()) Files.createDirectories(path);
                    else {
                        Files.createDirectories(path.getParent());
                        Files.copy(zip, path, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                    }
                }
            }
            Files.createFile(new File(installed, ".ready").toPath());
            return installed;
        } finally {
            network.disconnect();
            Files.deleteIfExists(archive.toPath());
        }
    }

    @Override public void onResult(String result) {
        if (destroyed || !"listening".equals(status)) return;
        String command;
        Float confidence = null;
        try {
            String text = new JSONObject(result).optString("text");
            org.json.JSONArray words = new JSONObject(result).optJSONArray("result");
            if (words != null && words.length() > 0) {
                float total = 0f;
                int count = 0;
                for (int i = 0; i < words.length(); i++) {
                    org.json.JSONObject word = words.optJSONObject(i);
                    if (word != null && word.has("conf")) { total += (float) word.optDouble("conf", 0d); count++; }
                }
                if (count > 0) confidence = total / count;
            }
            command = WakeCommand.afterWakePhrase(text, wakeProfile);
            if (command == null) return;
        } catch (org.json.JSONException error) { return; }
        handleWake(command, confidence);
    }

    private void handleWake(String command, Float confidence) {
        if (destroyed || !"listening".equals(status) || !isEnabled(this) || !isSelected(this)) return;
        if (!KarmaAssistantNotification.privateSurfaceAllowed(this)) {
            trace("wake_rejected_device_locked");
            return;
        }
        String currentScope = getSharedPreferences("skar", MODE_PRIVATE).getString("wakeSessionScope", "");
        if (currentScope.isEmpty()) { trace("wake_scope_missing"); clearWake(); return; }
        trace("wake_detected");
        SkarInteractionService.pauseBackgroundSync();
        WakeHandoff.Payload wake = WakeHandoff.publish(command, confidence, currentScope, System.currentTimeMillis());
        if (wake == null) { status = "listening"; return; }
        status = "handoff";
        if (stableListeningRunnable != null) { main.removeCallbacks(stableListeningRunnable); stableListeningRunnable = null; }
        if (!KarmaAssistantNotification.deliverWake(this, wake)) {
            trace("wake_delivery_failed");
            clearWake();
            status = "listening";
            return;
        }
        pauseRecorder();
    }

    @Override public void onPartialResult(String result) {}
    @Override public void onFinalResult(String result) {}
    @Override public void onError(Exception error) { main.post(this::scheduleRecovery); }
    @Override public void onTimeout() { main.post(this::scheduleRecovery); }
    private void fail(String nextStatus) {
        fail(nextStatus, "");
    }
    private void fail(String nextStatus, String diagnosticCode) {
        status = nextStatus;
        failureReason = diagnosticCode;
        trace("service_failure_" + diagnosticCode);
        if (recoveryRunnable != null) { main.removeCallbacks(recoveryRunnable); recoveryRunnable = null; }
        if (stableListeningRunnable != null) { main.removeCallbacks(stableListeningRunnable); stableListeningRunnable = null; }
        stopSelf();
    }
    @Override public void onTaskRemoved(Intent rootIntent) {
        trace("app_task_removed");
        super.onTaskRemoved(rootIntent);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        if (screenObserverRegistered) {
            try { unregisterReceiver(screenObserver); } catch (RuntimeException ignored) {}
            screenObserverRegistered = false;
        }
        destroyed = true;
        stopControl.clear();
        if (running == this) {
            running = null;
            backgroundRearmPending = false;
            SkarInteractionService.cancelBackgroundTurn();
        }
        // Also clear ownership if startForeground succeeded but initialization failed.
        if (NovaNotificationCoordinator.stopWake(this)) KarmaAssistantNotification.wakeServiceStopped();
        trace("foreground_service_destroyed");
        if (recoveryRunnable != null) { main.removeCallbacks(recoveryRunnable); recoveryRunnable = null; }
        if (stableListeningRunnable != null) { main.removeCallbacks(stableListeningRunnable); stableListeningRunnable = null; }
        worker.shutdownNow();
        try {
            releaseDetector();
            if (model != null) model.close();
        } catch (RuntimeException error) {
            status = "unavailable";
            failureReason = "microphone_release_failed";
            trace("recorder_teardown_failed");
            super.onDestroy();
            return;
        }
        if (activeSherpa != null && activeSherpa != sherpa) {
            super.onDestroy();
            return;
        }
        if (WakeRecoveryPolicy.shouldMarkUnexpectedServiceStop(status)) {
            status = "off";
            failureReason = "service_stopped_unexpectedly";
        }
        if (sherpa != null) {
            sherpa.requestStop(); // onSherpaStopped acknowledges release asynchronously.
        } else {
            confirmMicrophoneRelease();
        }
        super.onDestroy();
    }

    static void finishBackgroundWake(Context context, WakeHandoff.Payload wake, boolean rearm) {
        // No launch Intent was created for this wake. Consume only its exact ticket.
        WakeHandoff.acknowledge(wake.correlationId, wake.ownerScope, System.currentTimeMillis());
        if (!rearm || running == null || !isEnabled(context) || !isSelected(context) || !"handoff".equals(status)) return;
        if (MIC_HANDOFF.isReleaseConfirmed() && !MIC_HANDOFF.isWaitingForRelease()) resumeIfEnabled(context);
        else backgroundRearmPending = true;
    }

    private static void confirmMicrophoneRelease() {
        trace("recorder_release_confirmed");
        Runnable microphoneReleased = MIC_HANDOFF.confirmRelease();
        if (microphoneReleased != null) microphoneReleased.run();
        KarmaAssistantNotification.microphoneReleased();
        if (backgroundRearmPending) {
            backgroundRearmPending = false;
            if (running != null) resumeIfEnabled(running);
        }
    }
}
