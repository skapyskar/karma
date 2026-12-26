package com.karma.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "KarmaShare")
public class KarmaShare extends Plugin {
    @PluginMethod
    public void writeClipboard(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.length() > 150_000) {
            call.reject("Invalid clipboard text.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            clipboard.setPrimaryClip(ClipData.newPlainText("Karma", text));
            call.resolve();
        });
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            ClipData clip = clipboard.getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            JSObject result = new JSObject();
            result.put("text", text == null ? "" : text.toString());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void shareChat(PluginCall call) {
        String markdown = call.getString("markdown");
        String filename = call.getString("filename");
        if (markdown == null || markdown.length() > 2_000_000 || filename == null ||
                !filename.matches("karma-chat-[0-9-]+\\.md")) {
            call.reject("Invalid chat export.");
            return;
        }
        File folder = new File(getContext().getCacheDir(), "chat-exports");
        if (!folder.isDirectory() && !folder.mkdirs()) {
            call.reject("Could not create the chat export.");
            return;
        }
        File[] exports = folder.listFiles();
        if (exports != null) {
            long cutoff = System.currentTimeMillis() - 86_400_000;
            for (File file : exports) {
                if (file.lastModified() < cutoff) file.delete();
            }
        }
        File file = new File(folder, filename);
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(markdown.getBytes(StandardCharsets.UTF_8));
        } catch (IOException error) {
            call.reject("Could not write the chat export.");
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
        Intent share = new Intent(Intent.ACTION_SEND)
            .setType("text/markdown")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        share.setClipData(ClipData.newRawUri(filename, uri));
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(Intent.createChooser(share, "Share Karma chat"));
                call.resolve();
            } catch (android.content.ActivityNotFoundException error) {
                call.reject("No app can share this Markdown file.");
            }
        });
    }
}
