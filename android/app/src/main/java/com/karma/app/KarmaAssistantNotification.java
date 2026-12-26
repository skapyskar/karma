package com.karma.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;

/** Notification surface only. All interpretation and execution stay in the shared JS runtime. */
@CapacitorPlugin(name = "KarmaAssistantNotification")
public final class KarmaAssistantNotification extends Plugin {
    private static final String CHANNEL = NovaNotificationCoordinator.CHANNEL;
    private static final int ID = NovaNotificationCoordinator.ID;
    private static final String REPLY = "reply";
    private static WeakReference<KarmaAssistantNotification> current = new WeakReference<>(null);
    private final Handler main = new Handler(Looper.getMainLooper());
    private String scope;
    private String generation = "";
    private final NotificationActionGate gate = new NotificationActionGate();
    private String revision = "";
    private String pendingRevision = "";
    private String claimedAction = "";
    private String claimedRevision = "";
    private boolean active;
    // This preference is independent of the two-minute conversation presentation.
    private boolean conversationEnabled = true;
    private static android.content.SharedPreferences conversationPreferences(Context context) {
        return context.getSharedPreferences("nova_conversation_preference_v1", Context.MODE_PRIVATE);
    }
    static boolean conversationPreferenceEnabled(Context context, String scope) {
        if (scope == null || scope.isEmpty()) return false;
        var prefs = conversationPreferences(context);
        return !scope.equals(prefs.getString("owner", "")) || prefs.getBoolean("enabled", true);
    }
    static boolean followUpPreferenceEnabled(Context context, String scope) {
        if (scope == null || scope.isEmpty()) return false;
        var prefs = conversationPreferences(context);
        return !scope.equals(prefs.getString("owner", "")) || prefs.getBoolean("followUp", true);
    }
    static boolean alwaysReciteEnabled(Context context, String scope) {
        if (scope == null || scope.isEmpty()) return false;
        var prefs = conversationPreferences(context);
        return scope.equals(prefs.getString("owner", "")) && prefs.getBoolean("alwaysRecite", false);
    }
    private void loadConversationPreference() {
        var prefs = conversationPreferences(getContext());
        conversationEnabled = !scope.equals(prefs.getString("owner", "")) || prefs.getBoolean("enabled", true);
        if (!scope.equals(prefs.getString("owner", ""))) prefs.edit().clear().putString("owner", scope).putBoolean("enabled", conversationEnabled).apply();
    }

    private boolean publishedActive;
    private String state = "idle";
    private boolean approve;
    private String[] lines = new String[0];
    private String activityRevision = "";
    private long lastActivity;
    private final Runnable expireConversation = () -> {
        if (!active || ConversationNoticePolicy.busy(state, gate.isPending() || !claimedAction.isEmpty())) return;
        long remaining = ConversationNoticePolicy.remaining(lastActivity, android.os.SystemClock.elapsedRealtime());
        if (remaining == 0L) hide();
        else scheduleExpiry();
    };

    private void touchConversation() {
        lastActivity = android.os.SystemClock.elapsedRealtime();
    }

    private void scheduleExpiry() {
        main.removeCallbacks(expireConversation);
        if (!active || ConversationNoticePolicy.busy(state, gate.isPending() || !claimedAction.isEmpty())) return;
        main.postDelayed(expireConversation, ConversationNoticePolicy.remaining(lastActivity, android.os.SystemClock.elapsedRealtime()));
    }

    @PluginMethod public void configure(PluginCall call) {
        main.post(() -> {
            String next = WakeSessionScope.create(call.getString("accountId"), call.getString("sessionNonce"));
            if (next == null) { call.reject("Sign in before using the assistant notification."); return; }
            KarmaAssistantNotification previous = current.get();
            if (previous != null && previous != this) previous.clear();
            if (!next.equals(scope)) clear();
            scope = next;
            loadConversationPreference();
            var preferences = conversationPreferences(getContext());
            if (!preferences.contains("followUp") && !preferences.edit().putBoolean("followUp", Boolean.TRUE.equals(call.getBoolean("followUpEnabled", true))).commit()) {
                call.reject("Could not save voice preference."); return;
            }
            NovaDiagnosticJournal.configure(getContext(), scope, Boolean.TRUE.equals(call.getBoolean("diagnosticsEnabled", false)));
            current = new WeakReference<>(this);
            android.util.Log.i("NovaWake", "assistant_runtime_configured");
            NovaDiagnosticJournal.record("assistant_runtime_configured");
            JSObject result = new JSObject(); result.put("scope", scope); result.put("visible", active && publishedActive); result.put("conversationEnabled", conversationEnabled);
            result.put("followUpEnabled", followUpPreferenceEnabled(getContext(), scope));
            result.put("alwaysRecite", alwaysReciteEnabled(getContext(), scope)); call.resolve(result);
        });
    }
    @PluginMethod public void diagnostics(PluginCall call) {
        main.post(() -> {
            if (!owns(call)) { call.reject("Assistant account changed."); return; }
            String operation = call.getString("operation", "read");
            if ("consent".equals(operation)) NovaDiagnosticJournal.configure(getContext(), scope, Boolean.TRUE.equals(call.getBoolean("enabled", false)));
            else if ("clear".equals(operation)) NovaDiagnosticJournal.clear(scope);
            else if (!"read".equals(operation)) { call.reject("Unknown diagnostics operation."); return; }
            JSObject result = new JSObject();
            try {
                org.json.JSONObject journal = NovaDiagnosticJournal.snapshot(scope);
                result.put("events", journal == null ? new org.json.JSONArray() : journal.getJSONArray("events"));
                if (journal != null) journal.remove("events");
                result.put("journal", journal == null ? org.json.JSONObject.NULL : journal);
            } catch (Exception error) { call.reject("Native diagnostic journal unavailable."); return; }
            JSObject status = new JSObject();
            status.put("runtimeAttached", current.get() == this && hasListeners("action"));
            status.put("wakeServiceActive", NovaNotificationCoordinator.hasWake());
            status.put("wakeEnabled", KarmaWakeService.isEnabled(getContext()));
            status.put("assistantRoleSelected", KarmaWakeService.isSelected(getContext()));
            status.put("deviceLocked", getContext().getSystemService(android.app.KeyguardManager.class).isDeviceLocked());
            boolean allowed = availableManager(getContext()) != null;
            status.put("notificationsAllowed", allowed);
            status.put("conversationVisible", allowed && active && publishedActive);
            status.put("conversationEnabled", conversationEnabled);
            status.put("followUpEnabled", followUpPreferenceEnabled(getContext(), scope));
            status.put("alwaysRecite", alwaysReciteEnabled(getContext(), scope));
            status.put("backgroundReadActive", SkarInteractionService.backgroundTurnActive());
            status.put("speechServiceAttached", NovaSpeechRuntime.serviceAttached());
            status.put("speechOwner", NovaSpeechRuntime.ownerKind());
            status.put("speechBusy", NovaSpeechRuntime.busy());
            result.put("status", status);
            call.resolve(result);
        });
    }
    @PluginMethod public void setConversationPreference(PluginCall call) {
        main.post(() -> {
            if (!owns(call)) { call.reject("Assistant account changed."); return; }
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            if (!enabled && ConversationNoticePolicy.busy(state, gate.isPending() || !claimedAction.isEmpty())) {
                call.reject("Finish the current assistant action first."); return;
            }
            if (!conversationPreferences(getContext()).edit().putString("owner", scope).putBoolean("enabled", enabled).commit()) {
                call.reject("Could not save conversation preference."); return;
            }
            conversationEnabled = enabled;
            NovaDiagnosticJournal.record(enabled ? "conversation_preference_enabled" : "conversation_preference_disabled");
            if (!enabled) hide();
            else { active = true; touchConversation(); show(); }
            JSObject result = new JSObject(); result.put("enabled", conversationEnabled); result.put("visible", active && publishedActive); call.resolve(result);
        });
    }
    @PluginMethod public void setVoicePreference(PluginCall call) {
        main.post(() -> {
            if (!owns(call) || KarmaRequestRuntime.sessionEpoch() < 0) { call.reject("Assistant account changed."); return; }
            String name = call.getString("name", "");
            if (!"followUp".equals(name) && !"alwaysRecite".equals(name)) { call.reject("Unknown voice preference."); return; }
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            if (!conversationPreferences(getContext()).edit().putString("owner", scope).putBoolean(name, enabled).commit()) {
                call.reject("Could not save voice preference."); return;
            }
            JSObject result = new JSObject(); result.put("enabled", enabled); call.resolve(result);
        });
    }
    @PluginMethod public void hideConversation(PluginCall call) {
        main.post(() -> {
            if (!owns(call)) { call.reject("Assistant account changed."); return; }
            if (ConversationNoticePolicy.busy(state, gate.isPending() || !claimedAction.isEmpty())) {
                call.reject("Finish the current assistant action first."); return;
            }
            hide(); call.resolve();
        });
    }
    private void publishVisibility(boolean visible) {
        if (publishedActive == visible) return;
        publishedActive = visible;
        NovaDiagnosticJournal.record(visible ? "notification_visible" : "notification_hidden");
        if (scope != null && hasListeners("action")) {
            JSObject event = new JSObject(); event.put("kind", "visibility"); event.put("scope", scope); event.put("visible", visible);
            notifyListeners("action", event);
        }
    }
    @PluginMethod public void update(PluginCall call) {
        main.post(() -> {
            if (!owns(call)) { call.reject("Assistant account changed."); return; }
            var values = call.getArray("messages");
            int count = values == null ? 0 : Math.min(2, values.length());
            lines = new String[count];
            for (int i = 0; i < count; i++) lines[i] = values.optString(values.length() - count + i, "").substring(0,
                Math.min(1200, values.optString(values.length() - count + i, "").length()));
            state = call.getString("state", "idle");
            String nextActivity = call.getString("activityRevision", "");
            if (active && !nextActivity.equals(activityRevision)) touchConversation();
            activityRevision = nextActivity;
            approve = Boolean.TRUE.equals(call.getBoolean("canApprove", false));
            revision = call.getString("revision", "");
            if (active) show();
            call.resolve();
        });
    }
    @PluginMethod public void open(PluginCall call) {
        main.post(() -> {
            if (!owns(call)) { call.reject("Assistant account changed."); return; }
            if (!conversationEnabled) { call.reject("Conversation notifications are disabled."); return; }
            if (!privateSurfaceAllowed(getContext())) { call.reject("Unlock to use the assistant."); return; }
            active = true;
            touchConversation();
            if (!show()) { active = false; call.reject("Enable Karma notifications and the Nova assistant category in Android settings."); return; }
            call.resolve();
        });
    }
    @PluginMethod public void claimAction(PluginCall call) {
        main.post(() -> {
            String ticket = call.getString("actionId", "");
            String kind = call.getString("kind", "");
            boolean claimed = owns(call) && active && gate.claim(ticket, kind, android.os.SystemClock.elapsedRealtime());
            boolean accepted = claimed && Boolean.TRUE.equals(call.getBoolean("accept", false)) &&
                pendingRevision.equals(revision) && availableManager(getContext()) != null &&
                privateSurfaceAllowed(getContext());
            if (claimed) {
                pendingRevision = "";
                generation = "";
                if (accepted) {
                    claimedAction = ticket;
                    claimedRevision = revision;
                    showAdmission("Action accepted by Karma. Waiting for the assistant…");
                    main.postDelayed(() -> {
                        if (current.get() == this && ticket.equals(claimedAction)) {
                            hide();
                            NotificationManager manager = availableManager(getContext());
                            if (manager != null) NovaNotificationCoordinator.showRecovery(getContext(), base(getContext())
                                .setContentText("Outcome not confirmed here. Open Karma to check before retrying.").build());
                            android.util.Log.w("NovaWake", "notification_action_outcome_not_confirmed");
                            NovaDiagnosticJournal.record("notification_action_outcome_not_confirmed");
                        }
                    }, 15_000L);
                } else {
                    claimedAction = "";
                    show("Action not submitted. Try again.");
                }
                android.util.Log.i("NovaWake", accepted ? "notification_action_claimed" : "notification_action_rejected");
                NovaDiagnosticJournal.record(accepted ? "notification_action_claimed" : "notification_action_rejected");
            }
            JSObject result = new JSObject(); result.put("accepted", accepted); call.resolve(result);
        });
    }
    @PluginMethod public void rejectClaim(PluginCall call) {
        main.post(() -> {
            if (owns(call) && active && !claimedAction.isEmpty() && claimedAction.equals(call.getString("actionId"))) {
                claimedAction = "";
                show("Action not submitted. Try again.");
                android.util.Log.i("NovaWake", "notification_action_rejected_after_claim");
                NovaDiagnosticJournal.record("notification_action_rejected_after_claim");
            }
            call.resolve();
        });
    }
    @PluginMethod public void close(PluginCall call) {
        main.post(() -> { if (owns(call)) clear(); call.resolve(); });
    }
    private boolean owns(PluginCall call) {
        return current.get() == this && WakeSessionScope.matches(scope,
            WakeSessionScope.create(call.getString("accountId"), call.getString("sessionNonce")));
    }
    private boolean canDeliverWake(WakeHandoff.Payload wake) {
        // A weak reference and a registered listener can outlive Activity teardown.
        // Keep the full UI path while its Activity is alive (including ordinary backgrounding).
        android.app.Activity activity = getActivity();
        return activity != null && !activity.isFinishing() && !activity.isDestroyed() &&
            hasListeners("action") && WakeSessionScope.matches(scope, wake.ownerScope);
    }
    static boolean privateSurfaceAllowed(Context context) {
        android.app.KeyguardManager keyguard = context.getSystemService(android.app.KeyguardManager.class);
        return NovaLockScreenControl.privateSurfaceAllowed(keyguard != null,
            keyguard == null || keyguard.isDeviceLocked(), keyguard == null || keyguard.isKeyguardLocked());
    }
    static void closePrivateSurfaceForLock(Context context) {
        KarmaAssistantNotification plugin = current.get();
        if (plugin != null) plugin.hide();
        else NovaNotificationCoordinator.clearConversation(context);
    }
    static boolean deliverWake(Context context, WakeHandoff.Payload wake) {
        if (!privateSurfaceAllowed(context)) return false;
        KarmaAssistantNotification plugin = current.get();
        if (plugin == null || !plugin.canDeliverWake(wake)) {
            if (SkarInteractionService.tryBackgroundWake(wake)) {
                NovaDiagnosticJournal.record("wake_route_service");
                return true;
            }
            NovaDiagnosticJournal.record("background_read_admission_denied");
            android.util.Log.w("NovaWake", "wake_rejected_runtime_unavailable");
            NovaDiagnosticJournal.record("wake_rejected_runtime_unavailable");
            showUnavailable(context);
            return false;
        }
        // Voice delivery remains available with the conversation presentation disabled.
        // The foreground notification permission remains an independent prerequisite.
        if (availableManager(context) == null) { NovaDiagnosticJournal.record("notification_permission_denied"); return false; }
        if (plugin.conversationEnabled) {
            plugin.active = true;
            plugin.touchConversation();
            if (!plugin.show()) return false;
        }
        JSObject event = new JSObject();
        event.put("kind", "wake"); event.put("scope", plugin.scope);
        event.put("command", wake.command); event.put("correlationId", wake.correlationId);
        if (wake.confidence != null) event.put("confidence", wake.confidence);
        plugin.notifyListeners("action", event);
        NovaDiagnosticJournal.record("wake_route_ui");
        return true;
    }
    static void microphoneReleased() {
        KarmaAssistantNotification plugin = current.get();
        if (plugin == null || !plugin.hasListeners("action")) return;
        JSObject event = new JSObject(); event.put("kind", "wake-ready"); event.put("scope", plugin.scope);
        plugin.notifyListeners("action", event);
    }
    static void openConversation(Context context) {
        if (!privateSurfaceAllowed(context)) return;
        KarmaAssistantNotification plugin = current.get();
        if (plugin != null && plugin.hasListeners("action")) {
            if (!plugin.conversationEnabled) return;
            plugin.active = true;
            plugin.touchConversation();
            plugin.show();
        } else showUnavailable(context);
    }
    static void invalidateSession() {
        NovaDiagnosticJournal.invalidate();
        KarmaAssistantNotification plugin = current.get();
        if (plugin != null) { conversationPreferences(plugin.getContext()).edit().clear().apply(); plugin.clear(); plugin.scope = null; current.clear(); }
    }
    static void showUnavailable(Context context) {
        NotificationManager manager = availableManager(context);
        if (manager == null) return;
        NovaNotificationCoordinator.showRecovery(context, base(context).setContentText("Open Karma to reconnect. This request was not submitted.").build());
    }
    static String backgroundResultMessage(String status, String text) {
        return switch (status) {
            case "voice_failed" -> (text == null ? "Cloud voice failed." : text) + " Open Karma to retry or explicitly use native speech.";
            case "completed", "online_status", "clarification" -> text == null ? "No saved reply." : text;
            case "recite_empty" -> "No readable saved assistant reply. Open Karma to select a conversation.";
            case "recite_failed" -> "Could not finish reciting the reply. Try Recite again.";
            case "online_context_empty" -> "No recent online AI exchange to follow up on. Start with Ask AI and a new question.";
            case "online_unavailable" -> "Background online AI is not available on this server yet. Open Karma for online questions.";
            case "online_denied" -> "Online AI requires an authorized account and enabled online AI setting. Open Karma to check settings.";
            case "online_failed" -> "Online AI could not provide a complete text answer. No Karma action was performed.";
            case "online_receipt_failed" -> "Could not save the online attempt identity. No online question was submitted.";
            case "online_uncertain" -> "Online reply was not confirmed. Say Check AI status to inspect the latest attempt. No automatic retry or Karma action was performed.";
            case "unsupported" -> "I could not route that command in background mode. For a task or habit, say Complete task or Complete habit followed by its exact title. For a general question, say Ask AI. Other actions require Karma open.";
            case "authorization_network" -> "Could not verify the account or device policy over the network. No change was made. Try again when connected.";
            case "authorization_session" -> "Account verification failed or the session changed. Open Karma and check sign-in. No change was made.";
            case "authorization_policy" -> "The server device policy did not permit this background change. No change was made.";
            case "authorization_denied" -> "Task changes need a verified online account and allowed device policy. No change was admitted.";
            case "receipt_full" -> "Background mutation receipt storage is full. Open Karma to change tasks.";
            case "journal_full" -> "Background chat inbox is full. Open Karma to import saved conversations.";
            case "journal_invalid" -> "Could not commit the background turn. Open Karma and check tasks and sync status.";
            case "command_failed" -> text != null && !text.isBlank() ? text : "Could not safely complete the background command. Check tasks and chat before retrying.";
            case "reply_too_large" -> "This reply is too long to save. Open Karma to view the tasks.";
            case "duplicate" -> "This command was already saved. Open Karma to see its conversation.";
            case "recognition_failed" -> "Could not recognize your command. Try Hey Nova again.";
            case "timeout" -> "Background command timed out. Check tasks and chat before retrying.";
            default -> "Background command unavailable. Check tasks and chat before retrying.";
        };
    }
    static Notification showBackgroundReadResult(Context context, String status, String text) {
        if (!privateSurfaceAllowed(context) || availableManager(context) == null) return null;
        String message = backgroundResultMessage(status, text);
        if (message.length() > 1200) message = message.substring(0, 1199) + "…";
        // Never place private background answers on a secure lock screen.
        Notification notice = base(context).setVisibility(Notification.VISIBILITY_SECRET)
            .setSubText(("completed".equals(status) || "clarification".equals(status)) ? "Background turn · saved on device" : "Background turn").setContentText(message)
            .setStyle(new Notification.BigTextStyle().bigText(message)).build();
        NovaNotificationCoordinator.showRecovery(context, notice);
        NovaDiagnosticJournal.record("background_read_notification");
        return notice;
    }
    private static NotificationManager availableManager(Context context) {
        return NovaNotificationCoordinator.availableManager(context);
    }
    static void wakeServiceStopped() {
        KarmaAssistantNotification plugin = current.get();
        if (plugin != null) plugin.hide();
    }
    private static Notification.Builder base(Context context) {
        Intent open = new Intent(context, MainActivity.class).setAction("karma.open").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent launch = PendingIntent.getActivity(context, ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder notice = new Notification.Builder(context, CHANNEL).setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Nova · Karma").setVisibility(Notification.VISIBILITY_SECRET)
            .setOngoing(NovaNotificationCoordinator.hasWake())
            .setOnlyAlertOnce(true).setContentIntent(launch)
            .addAction(new Notification.Action.Builder(null, "Open Karma", launch).build());
        return notice;
    }
    private PendingIntent action(String kind, boolean mutable) {
        Intent intent = new Intent(getContext(), ActionReceiver.class).setAction("karma.notification." + kind)
            .setData(android.net.Uri.parse("karma-notification://" + generation + "/" + kind))
            .putExtra("generation", generation).putExtra("kind", kind);
        return PendingIntent.getBroadcast(getContext(), ID, intent, PendingIntent.FLAG_UPDATE_CURRENT |
            (mutable ? PendingIntent.FLAG_MUTABLE : PendingIntent.FLAG_IMMUTABLE));
    }
    private static Notification.Action unlocked(Notification.Action.Builder builder) {
        if (android.os.Build.VERSION.SDK_INT >= 31) builder.setAuthenticationRequired(true);
        return builder.build();
    }
    private void showAdmission(String message) {
        if (!privateSurfaceAllowed(getContext())) { hide(); return; }
        NotificationManager manager = availableManager(getContext());
        if (manager == null) { hide(); return; }
        // No execution buttons while the prior one-shot ticket is awaiting admission.
        Notification.Builder notice = base(getContext()).setSubText(message).setContentText(message);
        if (lines.length > 0) notice.setStyle(conversationStyle());
        if (gate.isPending() && !generation.isEmpty()) notice.setDeleteIntent(action("dismiss", false));
        NovaNotificationCoordinator.showConversation(getContext(), notice.build());
        publishVisibility(true);
        scheduleExpiry();
    }
    private boolean show() { return show(null); }
    private boolean show(String reason) {
        if (!conversationEnabled || !privateSurfaceAllowed(getContext())) { hide(); return false; }
        NotificationManager manager = availableManager(getContext());
        if (manager == null) { NovaDiagnosticJournal.record("notification_permission_denied"); hide(); return false; }
        if (gate.isPending()) { showAdmission("Checking whether Karma can accept the action…"); return true; }
        if (!claimedAction.isEmpty() && claimedRevision.equals(revision)) {
            showAdmission("Action accepted by Karma. Waiting for the assistant…"); return true;
        }
        claimedAction = "";
        claimedRevision = "";
        generation = gate.rotate("thinking".equals(state), approve, android.os.SystemClock.elapsedRealtime());
        Notification.Builder notice = base(getContext()).setSubText(reason == null ? state : reason).setDeleteIntent(action("dismiss", false));
        notice.setStyle(conversationStyle()).setContentText(lines.length == 0 ? "Reply here to talk to Skar." : lines[lines.length - 1]);
        if ("thinking".equals(state)) notice.addAction(new Notification.Action.Builder(null, "Cancel request", action("cancel", false)).build());
        else {
            RemoteInput reply = new RemoteInput.Builder(REPLY).setLabel("Ask Skar").build();
            notice.addAction(unlocked(new Notification.Action.Builder(null, "Reply", action("reply", true)).addRemoteInput(reply)));
            if (approve) notice.addAction(unlocked(new Notification.Action.Builder(null, "Approve", action("approve", false))));
        }
        NovaNotificationCoordinator.showConversation(getContext(), notice.build());
        publishVisibility(true);
        scheduleExpiry();
        return true;
    }
    @SuppressWarnings("deprecation")
    private Notification.MessagingStyle conversationStyle() {
        Notification.MessagingStyle style;
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            style = new Notification.MessagingStyle(new android.app.Person.Builder().setName("You").build()).setGroupConversation(false);
        } else style = new Notification.MessagingStyle((CharSequence) "You");
        long now = System.currentTimeMillis();
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            boolean mine = line.startsWith("You: ");
            String text = line.substring(mine ? 5 : line.startsWith("Skar: ") ? 6 : 0);
            if (android.os.Build.VERSION.SDK_INT >= 28) {
                android.app.Person sender = mine ? null : new android.app.Person.Builder().setName("Skar").build();
                style.addMessage(new Notification.MessagingStyle.Message(text, now + i, sender));
            } else style.addMessage(text, now + i, mine ? null : (CharSequence) "Skar");
        }
        return style;
    }
    private void hide() {
        main.removeCallbacks(expireConversation);
        NovaNotificationCoordinator.clearConversation(getContext());
        active = false; publishVisibility(false); gate.clear(); generation = ""; pendingRevision = ""; claimedAction = ""; claimedRevision = "";
    }
    private void clear() {
        hide();
        revision = ""; activityRevision = ""; lines = new String[0]; approve = false;
    }
    @Override protected void handleOnDestroy() {
        if (current.get() == this) {
            android.util.Log.i("NovaWake", "assistant_runtime_destroyed");
            NovaDiagnosticJournal.record("assistant_runtime_destroyed");
            clear(); current.clear();
        }
        super.handleOnDestroy();
    }
    public static final class ActionReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            NovaDiagnosticJournal.initialize(context);
            if (!privateSurfaceAllowed(context)) { NovaDiagnosticJournal.record("notification_locked_rejected"); return; }
            KarmaAssistantNotification plugin = current.get();
            if (plugin == null || !plugin.active || !plugin.hasListeners("action")) { NovaDiagnosticJournal.record("notification_runtime_unavailable"); showUnavailable(context); return; }
            String kind = intent.getStringExtra("kind");
            if ("dismiss".equals(kind)) {
                if (plugin.generation.equals(intent.getStringExtra("generation"))) plugin.hide();
                return;
            }
            if (!("reply".equals(kind) || "cancel".equals(kind) || "approve".equals(kind))) return;
            if ("approve".equals(kind) && !plugin.approve) return;
            if (!ConversationNoticePolicy.busy(plugin.state, plugin.gate.isPending() || !plugin.claimedAction.isEmpty()) &&
                ConversationNoticePolicy.remaining(plugin.lastActivity, android.os.SystemClock.elapsedRealtime()) == 0L) {
                plugin.hide(); return;
            }
            Bundle input = RemoteInput.getResultsFromIntent(intent);
            String text = input == null || input.getCharSequence(REPLY) == null ? "" : input.getCharSequence(REPLY).toString().trim();
            if ("reply".equals(kind) && (text.isEmpty() || text.length() > 3000)) return;
            long now = android.os.SystemClock.elapsedRealtime();
            if (plugin.gate.expiredCurrent(intent.getStringExtra("generation"), now)) {
                plugin.hide(); showUnavailable(context); return;
            }
            String ticket = intent.getStringExtra("generation");
            if (!plugin.gate.consume(ticket, kind, now)) return;
            plugin.touchConversation();
            plugin.pendingRevision = plugin.revision;
            plugin.showAdmission("Checking whether Karma can accept the action…");
            JSObject event = new JSObject();
            event.put("kind", kind); event.put("text", text); event.put("scope", plugin.scope); event.put("revision", plugin.revision);
            event.put("actionId", ticket);
            event.put("expiresAt", System.currentTimeMillis() + NotificationActionGate.CLAIM_TTL);
            plugin.main.postDelayed(() -> {
                if (current.get() == plugin && plugin.gate.abandonExpired(ticket, android.os.SystemClock.elapsedRealtime())) {
                    plugin.hide(); showUnavailable(context);
                    android.util.Log.w("NovaWake", "notification_action_claim_timeout");
                    NovaDiagnosticJournal.record("notification_action_claim_timeout");
                }
            }, NotificationActionGate.CLAIM_TTL + 1L);
            plugin.notifyListeners("action", event);
        }
    }
}
