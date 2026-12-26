package com.karma.app;

import android.content.Intent;
import android.net.Uri;
import android.content.pm.ApplicationInfo;
import android.content.MutableContextWrapper;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.util.UUID;
import java.util.Map;

@CapacitorPlugin(name = "KarmaApi")
public class KarmaApi extends Plugin {
    @PluginMethod
    public void openGoogleSignIn(PluginCall call) {
        String challenge = call.getString("challenge", "");
        URI origin = URI.create(getConfig().getString("origin", ""));
        if (!challenge.matches("[A-Za-z0-9_-]{43}") || !"https".equals(origin.getScheme()) || origin.getHost() == null) {
            call.reject("Invalid sign-in request");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                Uri url = Uri.parse(origin.resolve("/mobile-auth?challenge=" + challenge).toString());
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("Could not open a browser for Google sign-in");
            }
        });
    }

    // Explicit native sign-in button. Browser fallback remains a separate user action.
    @PluginMethod
    public void nativeGoogleSignIn(PluginCall call) {
        String clientId = call.getString("serverClientId", "");
        String nonce = call.getString("nonce", "");
        if (!clientId.matches("[0-9]+-[A-Za-z0-9_-]+\\.apps\\.googleusercontent\\.com") ||
            !nonce.matches("[A-Za-z0-9_-]{43}")) {
            call.reject("Invalid Google sign-in configuration");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(clientId)
                    .setNonce(nonce).build();
                GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
                CredentialManager.create(getActivity()).getCredentialAsync(
                    new MutableContextWrapper(getActivity()), request, null, getActivity()::runOnUiThread,
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override public void onResult(GetCredentialResponse result) {
                            try {
                                Credential credential = result.getCredential();
                                if (!(credential instanceof CustomCredential) ||
                                    !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                                    call.reject("Google did not return an identity credential");
                                    return;
                                }
                                GoogleIdTokenCredential google = GoogleIdTokenCredential.createFrom(credential.getData());
                                JSObject response = new JSObject();
                                response.put("idToken", google.getIdToken());
                                call.resolve(response);
                            } catch (Exception error) { call.reject("Google identity credential could not be read"); }
                        }
                        @Override public void onError(GetCredentialException error) {
                            call.reject(error instanceof GetCredentialCancellationException ? "Google sign-in cancelled" :
                                "Native Google sign-in unavailable. Retry or use the browser fallback.");
                        }
                    });
            } catch (Exception error) { call.reject("Native Google sign-in unavailable"); }
        });
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        KarmaRequestRuntime.clearSession(getContext().getApplicationContext(), new KarmaRequestRuntime.CleanupReply() {
            @Override public void resolve() { call.resolve(); }
            @Override public void reject(String message) { call.reject(message); }
        });
    }

    /** Scoped Focus alarm port. No generic native alarm access. */
    @PluginMethod
    public void focusAlarm(PluginCall call) {
        String account=call.getString("account",""), nonce=call.getString("nonce","");
        String scope=WakeSessionScope.create(account,nonce);
        String operation=call.getString("operation",""), token=call.getString("token","");
        Long deadline=call.getLong("deadline",0L);
        long epoch=KarmaRequestRuntime.sessionEpoch();
        if ("bind".equals(operation)) {
            // The packaged foreground app already owns this session binding.
            // Establish it even when wake recognition is disabled. The worker
            // has no access to this operation.
            getActivity().runOnUiThread(() -> {
                boolean bound=scope!=null && epoch>=0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch) &&
                    scope.equals(KarmaWakeService.setWakeSession(getContext(),account,nonce)) && KarmaRequestRuntime.isSessionEpochCurrent(epoch);
                JSObject response=new JSObject();response.put("result",bound?"BOUND":"STALE");call.resolve(response);
            });
            return;
        }
        String result=KarmaFocusAlarm.bridge(getContext(),scope,operation,token,deadline==null?-1:deadline,
            ()->epoch>=0 && KarmaRequestRuntime.isSessionEpochCurrent(epoch));
        JSObject response=new JSObject();response.put("result",result);call.resolve(response);
    }

    @PluginMethod
    public void cancelQueuedRequest(PluginCall call) {
        KarmaRequestRuntime.cancelQueuedRequest(call.getString("requestId", ""));
        call.resolve();
    }

    private static JSObject timingObject(Map<String, Long> timing) {
        JSObject result = new JSObject();
        timing.forEach((key, value) -> result.put(key, value.longValue()));
        return result;
    }

    @PluginMethod
    public void request(PluginCall call) {
        KarmaRequestRuntime.Input input = new KarmaRequestRuntime.Input(
            getConfig().getString("origin", ""),
            (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0,
            call.getString("path", ""), call.getString("method", "GET"),
            call.getString("requestId", UUID.randomUUID().toString()), call.getString("account"),
            call.getString("deviceKey"), call.getString("leaseId"), call.getString("body"),
            Boolean.TRUE.equals(call.getBoolean("approval", false)), Boolean.TRUE.equals(call.getBoolean("traceTiming", false)));
        KarmaRequestRuntime.request(input, new KarmaRequestRuntime.Reply() {
            @Override public void resolve(int status, String body, Map<String, Long> timing) {
                JSObject result = timingObject(timing);
                result.put("status", status);
                result.put("body", body);
                call.resolve(result);
            }
            @Override public void reject(String message, Map<String, Long> timing) {
                if (timing == null) call.reject(message);
                else call.reject(message, timingObject(timing));
            }
        });
    }
}
