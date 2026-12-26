package com.karma.app;

import android.Manifest;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaDataSource;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import java.io.File;
import java.io.RandomAccessFile;
import java.util.function.BooleanSupplier;

/** Explicit foreground cloud audio only. No network access or stored credentials. All state is main-looper owned. */
final class NovaCloudAudio {
    interface Reply { void complete(String audio, String error); }
    private static final int MAX_RECORDING_BYTES = 192_000;
    private static final int MAX_PLAYBACK_BASE64 = 500_000;
    private static volatile boolean active;
    static boolean isActive() { return active; }
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Turn turn;
    private static final class Turn {
        final String id;
        final long epoch;
        final BooleanSupplier foreground;
        Reply pending;
        long deadline;
        MediaRecorder recorder;
        RandomAccessFile file;
        boolean recording;
        MediaPlayer player;
        AudioManager manager;
        AudioManager.OnAudioFocusChangeListener focus;
        Runnable watchdog;
        Turn(String id, long epoch, BooleanSupplier foreground, Reply pending) {
            this.id = id; this.epoch = epoch; this.foreground = foreground; this.pending = pending;
        }
    }
    NovaCloudAudio(Context context) { this.context = context.getApplicationContext(); }
    boolean busy() { return turn != null; }
    private boolean eligible(Turn t) {
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        return turn == t && KarmaRequestRuntime.isSessionEpochCurrent(t.epoch) && t.foreground.getAsBoolean()
            && lock != null && !lock.isDeviceLocked() && SystemClock.elapsedRealtime() < t.deadline;
    }
    private Turn begin(String id, BooleanSupplier foreground, boolean serviceOwned, Reply reply) {
        long epoch = KarmaRequestRuntime.sessionEpoch();
        if (active || turn != null || epoch < 0 || id == null || !id.matches("[0-9a-f-]{36}") || !foreground.getAsBoolean()
            || NovaBargeIn.microphoneBlocked() || KarmaWakeService.calibrationActive()
            || (!serviceOwned && (SkarInteractionService.backgroundTurnActive() || WakeHandoff.isPending(System.currentTimeMillis())))) {
            reply.complete(null, "Finish the current voice turn and open Karma before using cloud speech."); return null;
        }
        Turn t = new Turn(id, epoch, foreground, reply);
        turn = t; active = true; t.deadline = SystemClock.elapsedRealtime() + 3_500L;
        if (!eligible(t)) { complete(t, null, "Unlock Karma before using cloud speech."); return null; }
        t.watchdog = new Runnable() {
            @Override public void run() {
                if (turn != t) return;
                if (!eligible(t)) complete(t, null, "Cloud speech stopped or expired.");
                else main.postDelayed(this, 200L);
            }
        };
        main.post(t.watchdog);
        return t;
    }
    private void afterHandoff(Turn t, Runnable action) {
        if (!KarmaWakeService.pauseForCommand(context, () -> {
            if (!eligible(t)) {
                if (turn == t) complete(t, null, "Microphone handoff expired.");
                else rearm(t.epoch);
                return;
            }
            try { action.run(); }
            catch (Exception error) { complete(t, null, "Android cloud audio unavailable. Use the existing offline controls."); }
        })) complete(t, null, "The wake microphone is still releasing. Try again.");
    }
    void start(String id, BooleanSupplier foreground, Reply reply) { start(id, foreground, false, reply); }
    void start(String id, BooleanSupplier foreground, boolean serviceOwned, Reply reply) {
        if (Build.VERSION.SDK_INT < 29) { reply.complete(null, "Cloud recording requires Android 10 or newer. Use the existing mic."); return; }
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            reply.complete(null, "Grant Karma microphone permission in voice settings first."); return;
        }
        Turn t = begin(id, foreground, serviceOwned, reply); if (t == null) return;
        afterHandoff(t, () -> {
            try {
                // Anonymous temporary descriptor: unlink before capturing any private audio.
                File path = File.createTempFile("karma-cloud-", ".ogg", context.getCacheDir());
                try { t.file = new RandomAccessFile(path, "rw"); }
                finally { if (!path.delete()) throw new java.io.IOException("Could not unlink recording"); }
                MediaRecorder r = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(context) : new MediaRecorder();
                t.recorder = r;
                r.setAudioSource(MediaRecorder.AudioSource.MIC);
                r.setOutputFormat(MediaRecorder.OutputFormat.OGG);
                r.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS);
                r.setAudioChannels(1);
                r.setAudioSamplingRate(16000);
                r.setAudioEncodingBitRate(24000);
                r.setMaxFileSize(MAX_RECORDING_BYTES);
                r.setMaxDuration(13_000);
                r.setOutputFile(t.file.getFD());
                r.setOnErrorListener((recorder, what, extra) -> main.post(() -> complete(t, null, "Recording failed.")));
                r.setOnInfoListener((recorder, what, extra) -> {
                    if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED || what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED)
                        main.post(() -> complete(t, null, "Recording limit reached. Try a shorter recording."));
                });
                r.prepare();
                if (!eligible(t)) { complete(t, null, "Recording cancelled."); return; }
                r.start(); t.recording = true;
                t.deadline = SystemClock.elapsedRealtime() + 13_000L;
                Reply started = t.pending; t.pending = null;
                started.complete(null, null);
            } catch (Exception error) { complete(t, null, "Opus recording unavailable on this device. Use the existing mic."); }
        });
    }
    void finish(String id, Reply reply) {
        Turn t = turn;
        if (t == null || !t.id.equals(id) || !t.recording || !eligible(t)) {
            reply.complete(null, "Recording expired or cancelled."); return;
        }
        t.pending = reply;
        try {
            t.recording = false;
            t.recorder.stop(); t.recorder.release(); t.recorder = null;
            long size = t.file.length();
            if (size < 32 || size > MAX_RECORDING_BYTES || !eligible(t)) throw new java.io.IOException("Invalid recording");
            byte[] data = new byte[(int) size]; t.file.seek(0); t.file.readFully(data);
            if (data[0] != 'O' || data[1] != 'g' || data[2] != 'g' || data[3] != 'S') throw new java.io.IOException("Invalid container");
            String audio = Base64.encodeToString(data, Base64.NO_WRAP);
            java.util.Arrays.fill(data, (byte) 0);
            complete(t, audio, null);
        } catch (Exception error) { complete(t, null, "Could not finish recording. Use the existing mic or try again."); }
    }
    void play(String id, String audio, BooleanSupplier foreground, Reply reply) { play(id, audio, foreground, false, reply); }
    void play(String id, String audio, BooleanSupplier foreground, boolean serviceOwned, Reply reply) {
        if (audio == null || audio.length() == 0 || audio.length() > MAX_PLAYBACK_BASE64 || audio.length() % 4 != 0 || !audio.matches("[A-Za-z0-9+/]+={0,2}")) {
            reply.complete(null, "Invalid cloud speech audio."); return;
        }
        final byte[] data;
        try { data = Base64.decode(audio, Base64.NO_WRAP); }
        catch (IllegalArgumentException error) { reply.complete(null, "Invalid cloud speech audio."); return; }
        Turn t = begin(id, foreground, serviceOwned, reply); if (t == null) { java.util.Arrays.fill(data, (byte) 0); return; }
        afterHandoff(t, () -> {
            t.manager = context.getSystemService(AudioManager.class);
            t.focus = change -> { if (change < AudioManager.AUDIOFOCUS_GAIN) main.post(() -> complete(t, null, "Audio focus lost.")); };
            if (t.manager == null || t.manager.requestAudioFocus(t.focus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                complete(t, null, "Audio focus unavailable. Pause other audio first."); return;
            }
            try {
                MediaPlayer p = new MediaPlayer(); t.player = p;
                p.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                p.setDataSource(new MediaDataSource() {
                    @Override public synchronized int readAt(long position, byte[] buffer, int offset, int count) {
                        if (position < 0 || position >= data.length) return -1;
                        int n = Math.min(count, data.length - (int) position);
                        System.arraycopy(data, (int) position, buffer, offset, n); return n;
                    }
                    @Override public long getSize() { return data.length; }
                    @Override public synchronized void close() { java.util.Arrays.fill(data, (byte) 0); }
                });
                t.deadline = SystemClock.elapsedRealtime() + 15_000L;
                p.setOnPreparedListener(player -> {
                    if (!eligible(t)) { complete(t, null, "Playback cancelled."); return; }
                    t.deadline = SystemClock.elapsedRealtime() + Math.min(120_000L, Math.max(15_000L, (long) player.getDuration() + 3_000L));
                    try { player.start(); } catch (RuntimeException error) { complete(t, null, "Playback failed."); }
                });
                p.setOnCompletionListener(player -> complete(t, null, eligible(t) ? null : "Playback cancelled."));
                p.setOnErrorListener((player, what, extra) -> { complete(t, null, "Playback failed."); return true; });
                p.prepareAsync();
            } catch (Exception error) { complete(t, null, "Cloud playback unavailable. Use the existing recite control."); }
        });
    }
    void cancel(String id) { Turn t = turn; if (t != null && (id == null || t.id.equals(id))) complete(t, null, "Cloud speech cancelled."); }
    private void rearm(long epoch) {
        main.post(() -> {
            if (!active && KarmaRequestRuntime.isSessionEpochCurrent(epoch) && !NovaSpeechRuntime.busy()) KarmaWakeService.resumeIfEnabled(context);
        });
    }
    private void complete(Turn t, String audio, String error) {
        if (turn != t) return;
        if (error == null && !eligible(t)) { audio = null; error = "Cloud speech cancelled."; }
        turn = null;
        if (t.watchdog != null) main.removeCallbacks(t.watchdog);
        if (t.recorder != null) {
            try { if (t.recording) t.recorder.stop(); } catch (RuntimeException ignored) { }
            try { t.recorder.release(); } catch (RuntimeException ignored) { }
            t.recorder = null;
        }
        if (t.file != null) { try { t.file.close(); } catch (java.io.IOException ignored) { } t.file = null; }
        if (t.player != null) { try { t.player.release(); } catch (RuntimeException ignored) { } t.player = null; }
        if (t.manager != null && t.focus != null) t.manager.abandonAudioFocus(t.focus);
        active = false;
        Reply pending = t.pending; t.pending = null;
        if (pending != null) pending.complete(audio, error);
        rearm(t.epoch);
    }
}
