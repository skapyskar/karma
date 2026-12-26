package com.karma.app;

import android.content.Intent;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;
import android.os.RemoteException;

// Required by Android's assistant metadata. Skar captures its own voice turns
// and does not expose a general dictation provider to other apps.
public final class SkarRecognitionService extends RecognitionService {
    @Override protected void onStartListening(Intent intent, Callback callback) {
        try { callback.error(SpeechRecognizer.ERROR_CLIENT); } catch (RemoteException ignored) {}
    }
    @Override protected void onStopListening(Callback callback) {}
    @Override protected void onCancel(Callback callback) {}
}
