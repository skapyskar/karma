package com.karma.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Set;

/** Opt-in, session-scoped native lifecycle journal; never accepts free-form payloads. */
final class NovaDiagnosticJournal {
    private static final int LIMIT = 200;
    private static final long RETENTION = 7L * 24 * 60 * 60 * 1000;
    private static Context app;
    private static final String PROCESS = java.util.UUID.randomUUID().toString();
    private static final Set<String> EVENTS = new java.util.HashSet<>(java.util.Arrays.asList(
        "foreground_start_rejected", "recorder_pause_requested", "recorder_rearm_same_service",
        "foreground_service_started", "recorder_listening", "wake_rejected_device_locked",
        "service_failure_microphone_release_failed", "service_failure_notifications_disabled",
        "service_failure_offline_model_load_failed", "service_failure_microphone_recovery_exhausted", "service_failure_",
        "app_task_removed", "foreground_service_destroyed", "recorder_teardown_failed", "recorder_release_confirmed",
        "activity_destroyed", "activity_destroyed_finishing", "activity_destroyed_configuration", "assistant_runtime_destroyed", "assistant_runtime_configured",
        "wake_rejected_runtime_unavailable", "notification_action_outcome_not_confirmed", "notification_action_claimed",
        "notification_action_rejected", "notification_action_rejected_after_claim", "notification_action_claim_timeout",
        "notification_runtime_unavailable", "notification_visible", "notification_hidden", "notification_permission_denied", "notification_locked_rejected",
        "native_recognition_watchdog", "native_recognition_ready", "native_recognition_started",
        "native_recognition_completed", "native_recognition_failed", "native_recognition_handoff_timeout",
        "native_recognition_permission_denied", "native_speech_engine_closed", "native_tts_watchdog", "sherpa_recorder_release_failed",
        "sherpa_failed_using_vosk", "audio_cue_unavailable", "listening_cue_started", "answer_cue_started",
        "barge_in_listening", "barge_in_detected", "barge_in_released", "barge_in_unavailable", "barge_in_release_failed", "barge_in_release_timeout", "tts_interrupted_by_sorry", "barge_in_stop_detected", "tts_interrupted_by_stop",
        "tts_requested", "tts_locked", "tts_audio_focus_denied", "tts_engine_initializing", "tts_engine_init_failed",
        "tts_offline_voice_unavailable", "tts_voice_ready", "tts_started", "tts_completed", "tts_failed", "tts_cancelled",
        "tts_engine_error_output", "tts_engine_error_not_installed", "tts_engine_error_service", "tts_engine_error_synthesis", "tts_engine_error_other", "tts_enqueue_failed", "tts_audio_focus_lost", "wake_detected", "wake_delivery_failed", "wake_scope_missing",
        "screen_off", "screen_on", "device_unlocked", "wake_service_start_command", "wake_service_sticky_restart",
        "assistant_role_ready", "assistant_role_shutdown", "wake_service_disabled", "wake_service_role_missing",
        "conversation_preference_enabled", "conversation_preference_disabled",
        "speech_service_attached", "speech_service_detached", "speech_ui_lease_acquired",
        "speech_service_lease_acquired", "speech_lease_conflict", "speech_lease_released", "speech_session_invalidated",
        "speech_idle_ui_yielded", "wake_route_service", "wake_route_ui",
        "worker_readiness_started", "worker_readiness_ready", "worker_readiness_timeout", "worker_readiness_locked",
        "worker_readiness_binding_missing", "worker_readiness_binding_mismatch", "worker_readiness_profile_missing",
        "worker_readiness_storage_failed", "worker_readiness_page_failed", "worker_readiness_renderer_gone",
        "worker_readiness_host_failed", "worker_readiness_invalid_reply", "worker_readiness_busy",
        "worker_read_started", "worker_read_binding_missing", "worker_read_binding_mismatch",
        "worker_read_profile_missing", "worker_read_storage_failed", "worker_read_locked",
        "worker_read_busy", "worker_read_timeout", "worker_read_page_failed",
        "worker_read_renderer_gone", "worker_read_host_failed", "worker_read_invalid_reply",
        "worker_read_read_complete", "worker_read_unsupported", "worker_read_command_failed",
        "worker_read_reply_too_large", "worker_read_journal_full", "worker_read_journal_invalid", "worker_read_duplicate", "background_chat_saved", "worker_bind_started", "worker_bind_binding_missing",
        "worker_read_recite_complete", "worker_read_recite_empty", "background_recitation_started", "background_read_recited", "background_read_recite_failed", "background_read_recite_empty",
        "background_text_online_context_empty", "background_read_online_context_empty", "worker_bind_text_context_started", "worker_bind_text_context_bound", "worker_bind_text_context_binding_mismatch", "worker_bind_text_context_binding_missing", "worker_bind_text_context_profile_missing", "worker_bind_text_context_storage_failed", "worker_bind_text_context_invalid_reply", "worker_bind_text_context_busy", "worker_bind_text_context_timeout", "worker_bind_text_context_locked", "worker_bind_text_context_renderer_gone", "worker_bind_text_context_page_failed", "worker_bind_text_context_host_failed", "background_text_started", "background_text_answer_received", "background_text_online_unavailable", "background_text_online_denied", "background_text_online_failed", "background_text_online_uncertain", "background_text_binding_mismatch",
        "background_text_receipt_saved", "background_text_online_receipt_failed", "background_text_status_started", "background_text_status_result", "background_read_online_status", "background_read_online_receipt_failed",
        "background_read_online_unavailable", "background_read_online_denied", "background_read_online_failed", "background_read_online_uncertain",
        "worker_text_save_started", "worker_text_save_read_complete", "worker_text_save_binding_mismatch", "worker_text_save_binding_missing", "worker_text_save_profile_missing", "worker_text_save_storage_failed", "worker_text_save_journal_full", "worker_text_save_journal_invalid", "worker_text_save_duplicate", "worker_text_save_reply_too_large", "worker_text_save_timeout", "worker_text_save_locked", "worker_text_save_busy", "worker_text_save_renderer_gone", "worker_text_save_page_failed", "worker_text_save_host_failed", "worker_text_save_invalid_reply",
        "worker_sync_outbox_started", "worker_sync_outbox_sync_complete", "worker_sync_outbox_sync_pending", "worker_sync_outbox_sync_no_work", "worker_sync_outbox_sync_conflict", "worker_sync_outbox_sync_denied", "worker_sync_outbox_sync_failed", "worker_sync_outbox_sync_deferred", "worker_sync_outbox_binding_mismatch", "worker_sync_outbox_timeout", "worker_sync_outbox_invalid_reply", "worker_sync_outbox_host_failed", "worker_sync_outbox_page_failed", "worker_sync_outbox_renderer_gone", "worker_sync_outbox_locked",
        "completion_proposal_prepared", "completion_proposal_confirmed", "completion_proposal_missing", "completion_provider_timeout", "completion_provider_invalid_plan", "completion_provider_incomplete", "completion_provider_rate_limited", "worker_read_create_candidate", "worker_create_authorized_authorization_denied", "worker_create_probe_receipt_full",
        "worker_create_authorized_started", "worker_create_authorized_create_complete", "worker_create_authorized_duplicate", "worker_create_authorized_journal_full", "worker_create_authorized_journal_invalid", "worker_create_authorized_unsupported", "worker_create_authorized_command_failed", "worker_create_authorized_reply_too_large", "worker_create_authorized_binding_missing", "worker_create_authorized_binding_mismatch", "worker_create_authorized_profile_missing", "worker_create_authorized_storage_failed", "worker_create_authorized_locked", "worker_create_authorized_busy", "worker_create_authorized_timeout", "worker_create_authorized_page_failed", "worker_create_authorized_renderer_gone", "worker_create_authorized_host_failed", "worker_create_authorized_invalid_reply", "worker_create_authorized_receipt_full",
        "worker_create_offline_started", "worker_create_offline_create_complete", "worker_create_offline_duplicate", "worker_create_offline_journal_full", "worker_create_offline_journal_invalid", "worker_create_offline_unsupported", "worker_create_offline_command_failed", "worker_create_offline_reply_too_large", "worker_create_offline_binding_missing", "worker_create_offline_binding_mismatch", "worker_create_offline_profile_missing", "worker_create_offline_storage_failed", "worker_create_offline_locked", "worker_create_offline_busy", "worker_create_offline_timeout", "worker_create_offline_page_failed", "worker_create_offline_renderer_gone", "worker_create_offline_host_failed", "worker_create_offline_invalid_reply", "worker_create_offline_receipt_full",
        "worker_create_offline_authorization_denied",
        "worker_create_probe_started", "worker_create_probe_create_complete", "worker_create_probe_duplicate",
        "worker_create_probe_journal_full", "worker_create_probe_journal_invalid", "worker_create_probe_unsupported",
        "worker_create_probe_command_failed", "worker_create_probe_reply_too_large", "worker_create_probe_binding_missing",
        "worker_create_probe_binding_mismatch", "worker_create_probe_profile_missing", "worker_create_probe_storage_failed",
        "worker_create_probe_locked", "worker_create_probe_busy", "worker_create_probe_timeout", "worker_create_probe_page_failed",
        "worker_create_probe_renderer_gone", "worker_create_probe_host_failed", "worker_create_probe_invalid_reply",
        "worker_bind_binding_mismatch", "worker_bind_profile_missing", "worker_bind_storage_failed",
        "worker_bind_locked", "worker_bind_busy", "worker_bind_timeout",
        "worker_bind_page_failed", "worker_bind_renderer_gone", "worker_bind_host_failed",
        "worker_bind_invalid_reply", "worker_bind_bound", "worker_auth_started",
        "worker_auth_binding_missing", "worker_auth_binding_mismatch", "worker_auth_profile_missing",
        "worker_auth_storage_failed", "worker_auth_locked", "worker_auth_busy",
        "worker_auth_timeout", "worker_auth_page_failed", "worker_auth_renderer_gone",
        "worker_auth_host_failed", "worker_auth_invalid_reply", "worker_auth_verified",
        "worker_auth_reauthenticate", "worker_auth_account_denied", "worker_auth_server_unavailable",
        "worker_auth_invalid_profile", "worker_auth_transport_failed", "worker_auth_session_changed",
        "mutation_auth_started", "mutation_auth_granted", "mutation_auth_denied", "mutation_auth_policy_enforced",
        "mutation_auth_policy_unavailable", "mutation_auth_policy_invalid", "mutation_auth_timeout",
        "mutation_auth_profile_unavailable", "mutation_auth_reauthenticate", "mutation_auth_account_denied", "background_read_authorization_network", "background_read_authorization_session", "background_read_authorization_policy", "background_read_command_failed",
        "mutation_auth_scope_changed", "mutation_auth_consumed", "mutation_auth_grant_rejected",
        "background_read_authorization_denied", "background_read_receipt_full", "background_read_admitted", "background_read_admission_denied", "background_read_listening",
        "background_read_executing", "background_read_completed", "background_read_clarification", "background_read_cancelled",
        "background_followup_listening", "background_followup_silence", "background_read_conversation_ended",
        "background_read_timeout", "background_read_unsupported", "background_read_recognition_failed",
        "background_read_read_failed", "background_read_journal_full", "background_read_journal_invalid", "background_read_reply_too_large", "background_read_duplicate", "background_read_notification", "background_read_notification_failed"));
    private NovaDiagnosticJournal() {}
    static synchronized void initialize(Context context) { app = context.getApplicationContext(); }
    private static SharedPreferences prefs() { return app.getSharedPreferences("nova_diagnostics_v1", Context.MODE_PRIVATE); }
    static synchronized void configure(Context context, String scope, boolean enabled) {
        initialize(context);
        if (scope == null || scope.isEmpty()) return;
        SharedPreferences p = prefs();
        SharedPreferences.Editor e = p.edit();
        if (!scope.equals(p.getString("owner", ""))) e.clear();
        e.putString("owner", scope).putBoolean("enabled", enabled).apply();
    }
    static synchronized void fenceScope(Context context, String scope) {
        initialize(context);
        String owner = prefs().getString("owner", "");
        if (!owner.isEmpty() && !owner.equals(scope)) prefs().edit().clear().apply();
    }
    static synchronized void invalidate() { if (app != null) prefs().edit().clear().apply(); }
    static synchronized void record(String event) {
        if (app == null || !EVENTS.contains(event)) return;
        try {
            SharedPreferences p = prefs();
            if (!p.getBoolean("enabled", false) || p.getString("owner", "").isEmpty()) return;
            long now = System.currentTimeMillis();
            ensureJournal(p);
            JSONArray old = retained(p, now);
            long sequence = p.getLong("through", 0L) + 1;
            JSONArray next = new JSONArray();
            for (int i = Math.max(0, old.length() - LIMIT + 1); i < old.length(); i++) next.put(old.optJSONObject(i));
            next.put(new JSONObject().put("at", now).put("event", event)
                .put("elapsedMs", android.os.SystemClock.elapsedRealtime()).put("processId", PROCESS).put("sequence", sequence));
            p.edit().putString("events", next.toString()).putLong("through", sequence).apply();
        } catch (Exception ignored) { /* Diagnostics cannot interrupt assistant behavior. */ }
    }
    /** Migrate existing retained events once, preserving insertion order and cursor identity. */
    private static void ensureJournal(SharedPreferences p) throws Exception {
        if (!p.getString("epoch", "").isEmpty()) return;
        JSONArray old = retained(p, System.currentTimeMillis());
        for (int i = 0; i < old.length(); i++) old.getJSONObject(i).put("sequence", i + 1L);
        if (!p.edit().putString("epoch", java.util.UUID.randomUUID().toString())
            .putLong("through", old.length()).putString("events", old.toString()).commit())
            throw new IllegalStateException("Diagnostic journal migration failed");
    }
    static synchronized JSONObject snapshot(String scope) throws Exception {
        if (app == null || scope == null || !scope.equals(prefs().getString("owner", "")) || !prefs().getBoolean("enabled", false)) return null;
        SharedPreferences p = prefs();
        ensureJournal(p);
        // A copied cursor must not be ahead of the last durable sequence after process death.
        if (!p.edit().putLong("through", p.getLong("through", 0L)).commit()) throw new IllegalStateException("Diagnostic journal checkpoint failed");
        return new JSONObject().put("epoch", p.getString("epoch", "")).put("through", p.getLong("through", 0L))
            .put("events", retained(p, System.currentTimeMillis()));
    }
    static synchronized void clear(String scope) {
        if (app != null && scope != null && scope.equals(prefs().getString("owner", ""))) prefs().edit().remove("events").remove("epoch").remove("through").apply();
    }
    private static JSONArray retained(SharedPreferences p, long now) {
        JSONArray result = new JSONArray();
        try {
            JSONArray stored = new JSONArray(p.getString("events", "[]"));
            for (int i = Math.max(0, stored.length() - LIMIT); i < stored.length(); i++) {
                JSONObject item = stored.optJSONObject(i);
                if (item == null) continue;
                long at = item.optLong("at", -1L);
                String event = item.optString("event", "");
                if (at >= now - RETENTION && at <= now && EVENTS.contains(event)) {
                    JSONObject safe = new JSONObject().put("at", at).put("event", event);
                    long elapsed = item.optLong("elapsedMs", -1);
                    String process = item.optString("processId", "");
                    long sequence = item.optLong("sequence", -1);
                    if (sequence > 0) safe.put("sequence", sequence);
                    if (elapsed >= 0) safe.put("elapsedMs", elapsed);
                    if (process.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) safe.put("processId", process);
                    result.put(safe);
                }
            }
        } catch (Exception ignored) { }
        return result;
    }
}
