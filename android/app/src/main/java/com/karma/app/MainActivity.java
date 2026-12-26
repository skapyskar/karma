package com.karma.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.view.ViewGroup;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.hasExtra(KarmaWakeService.WAKE_TOKEN)) setIntent(intent);
    }

    @Override public void onDestroy() {
        android.util.Log.i("NovaWake", "activity_destroyed finishing=" + isFinishing()
            + " configurationChange=" + isChangingConfigurations());
        NovaDiagnosticJournal.record(isChangingConfigurations() ? "activity_destroyed_configuration" : isFinishing() ? "activity_destroyed_finishing" : "activity_destroyed");
        super.onDestroy();
    }

    private PermissionRequest pendingWebPermissionRequest;

    private static final String VOICE_SETUP_SEEN = "voice_setup_v1_seen";
    private boolean voiceSetupShowing;
    private boolean voiceSetupRequestActive;
    private final ActivityResultLauncher<String[]> voiceSetupLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), result -> {
            voiceSetupRequestActive = false;
        });

    boolean voiceSetupInProgress() { return voiceSetupShowing || voiceSetupRequestActive; }

    @Override
    protected void onPostResume() {
        super.onPostResume();
        if (isFinishing() || isDestroyed() || voiceSetupInProgress() || pendingWebPermissionRequest != null) return;
        var prefs = getPreferences(MODE_PRIVATE);
        if (prefs.getBoolean(VOICE_SETUP_SEEN, false)) return;
        var missing = new java.util.ArrayList<String>();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            missing.add(Manifest.permission.RECORD_AUDIO);
        if (android.os.Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            missing.add(Manifest.permission.POST_NOTIFICATIONS);
        if (missing.isEmpty()) {
            prefs.edit().putBoolean(VOICE_SETUP_SEEN, true).apply();
            return;
        }
        voiceSetupShowing = true;
        new android.app.AlertDialog.Builder(this)
            .setTitle("Set up Karma")
            .setMessage("Microphone access enables voice commands and offline wake-word calibration. Notifications enable reminders and timer alerts. Both are optional. Granting access does not start hands-free listening.")
            .setPositiveButton("Continue", (dialog, which) -> {
                prefs.edit().putBoolean(VOICE_SETUP_SEEN, true).apply();
                voiceSetupRequestActive = true;
                voiceSetupLauncher.launch(missing.toArray(new String[0]));
            })
            .setNegativeButton("Not now", (dialog, which) -> prefs.edit().putBoolean(VOICE_SETUP_SEEN, true).apply())
            .setOnCancelListener(dialog -> prefs.edit().putBoolean(VOICE_SETUP_SEEN, true).apply())
            .setOnDismissListener(dialog -> voiceSetupShowing = false)
            .show();
    }


    private final ActivityResultLauncher<String> micPermissionLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            if (pendingWebPermissionRequest != null) {
                if (granted) {
                    pendingWebPermissionRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    pendingWebPermissionRequest.deny();
                }
                pendingWebPermissionRequest = null;
            }
        });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        NovaDiagnosticJournal.initialize(this);
        registerPlugin(KarmaApi.class);
        registerPlugin(KarmaTheme.class);
        registerPlugin(KarmaSpeech.class);
        registerPlugin(KarmaAssistantNotification.class);
        registerPlugin(KarmaOcr.class);
        registerPlugin(KarmaPlayback.class);
        registerPlugin(KarmaShare.class);
        super.onCreate(savedInstanceState);
        // Keep white system icons over the same surface as the native launch screen.
        int windowColor = ContextCompat.getColor(this, R.color.karma_window);
        EdgeToEdge.enable(this, SystemBarStyle.dark(windowColor), SystemBarStyle.dark(windowColor));
        getWindow().getDecorView().setBackgroundColor(windowColor);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);

        if (getBridge() != null && getBridge().getWebView() != null) {
            var webView = getBridge().getWebView();
            webView.setBackgroundColor(windowColor);
            if (webView.getParent() instanceof android.view.View parent) parent.setBackgroundColor(windowColor);
            ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
                var area = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
                var params = (ViewGroup.MarginLayoutParams) view.getLayoutParams();
                if (params.leftMargin != area.left || params.topMargin != area.top ||
                    params.rightMargin != area.right || params.bottomMargin != area.bottom) {
                    params.setMargins(area.left, area.top, area.right, area.bottom);
                    view.setLayoutParams(params);
                }
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(webView);
            webView.setWebChromeClient(new com.getcapacitor.BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> {
                        if (!"https://localhost".equals(request.getOrigin().toString().replaceAll("/$", ""))) {
                            request.deny();
                            return;
                        }
                        for (String res : request.getResources()) {
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                                        == PackageManager.PERMISSION_GRANTED) {
                                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                                } else {
                                    if (voiceSetupInProgress() || pendingWebPermissionRequest != null) { request.deny(); return; }
                                    pendingWebPermissionRequest = request;
                                    micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
                                }
                                return;
                            }
                        }
                        request.deny();
                    });
                }
            });
        }
    }
}
