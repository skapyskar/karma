package com.karma.app;

import android.graphics.Color;
import android.os.Build;
import android.view.View;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "KarmaTheme")
public class KarmaTheme extends Plugin {
    @PluginMethod
    public void setSystemBars(PluginCall call) {
        String background = call.getString("background", "#101820");
        Boolean light = call.getBoolean("light", false);
        final int color;
        try {
            color = Color.parseColor(background);
        } catch (IllegalArgumentException error) {
            call.reject("Invalid theme color");
            return;
        }
        getActivity().runOnUiThread(() -> {
            var window = getActivity().getWindow();
            window.setStatusBarColor(color);
            window.setNavigationBarColor(color);
            if (Build.VERSION.SDK_INT >= 29) {
                window.setStatusBarContrastEnforced(false);
                window.setNavigationBarContrastEnforced(false);
            }
            View decor = window.getDecorView();
            decor.setBackgroundColor(color);
            if (getBridge() != null && getBridge().getWebView() != null) {
                View webView = getBridge().getWebView();
                webView.setBackgroundColor(color);
                if (webView.getParent() instanceof View parent) parent.setBackgroundColor(color);
            }
            WindowInsetsControllerCompat bars = new WindowInsetsControllerCompat(window, decor);
            bars.setAppearanceLightStatusBars(Boolean.TRUE.equals(light));
            bars.setAppearanceLightNavigationBars(Boolean.TRUE.equals(light));
            call.resolve();
        });
    }
}
