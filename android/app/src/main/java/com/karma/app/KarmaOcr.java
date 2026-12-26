package com.karma.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Local, bundled English OCR for user-selected timetable images and rendered PDF pages. */
@CapacitorPlugin(name = "KarmaOcr")
public class KarmaOcr extends Plugin {
    private static final int MAX_ENCODED_LENGTH = 12_000_000;
    private static final long MAX_IMAGE_PIXELS = 16_000_000L;
    private static final int MAX_TEXT_LENGTH = 40_000;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void recognizeText(PluginCall call) {
        String dataUrl = call.getString("dataUrl");
        if (dataUrl == null || dataUrl.length() > MAX_ENCODED_LENGTH || !dataUrl.startsWith("data:image/")) {
            call.reject("Image is missing or too large for local text recognition.");
            return;
        }
        int comma = dataUrl.indexOf(',');
        if (comma < 0) {
            call.reject("Image data is invalid.");
            return;
        }
        byte[] encoded;
        try {
            encoded = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Image data is invalid.");
            return;
        }
        if (encoded.length > 9_000_000) {
            call.reject("Image is too large for local text recognition.");
            return;
        }

        EXECUTOR.execute(() -> {
            Bitmap bitmap = null;
            var recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            try {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(encoded, 0, encoded.length, bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0 ||
                    (long) bounds.outWidth * bounds.outHeight > MAX_IMAGE_PIXELS * 8L) {
                    call.reject("Image dimensions are not supported.");
                    recognizer.close();
                    return;
                }
                int sample = 1;
                while ((long) (bounds.outWidth / sample) * (bounds.outHeight / sample) > MAX_IMAGE_PIXELS) sample *= 2;
                BitmapFactory.Options decode = new BitmapFactory.Options();
                decode.inSampleSize = sample;
                bitmap = BitmapFactory.decodeByteArray(encoded, 0, encoded.length, decode);
                if (bitmap == null) {
                    call.reject("Image could not be decoded.");
                    recognizer.close();
                    return;
                }
                Bitmap inputBitmap = bitmap;
                recognizer.process(InputImage.fromBitmap(inputBitmap, 0))
                    .addOnSuccessListener(EXECUTOR, result -> {
                        String text = result.getText();
                        if (text.length() > MAX_TEXT_LENGTH) {
                            call.reject("This timetable contains more than 40,000 characters. Split it into smaller files before importing.");
                            return;
                        }
                        JSObject response = new JSObject();
                        response.put("text", text);
                        call.resolve(response);
                    })
                    .addOnFailureListener(EXECUTOR, error -> call.reject("Local text recognition failed."))
                    .addOnCompleteListener(EXECUTOR, task -> {
                        inputBitmap.recycle();
                        recognizer.close();
                    });
                bitmap = null;
            } catch (RuntimeException error) {
                if (bitmap != null) bitmap.recycle();
                recognizer.close();
                call.reject("Local text recognition is unavailable on this device.");
            }
        });
    }
}
