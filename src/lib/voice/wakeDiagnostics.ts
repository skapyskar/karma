const WAKE_FAILURE_MESSAGES: Record<string, string> = {
  assistant_role_not_selected: "Choose Karma as your Android digital assistant, then try again.",
  foreground_service_start_rejected: "Android could not start the background microphone service. Open Karma while the phone is unlocked, confirm microphone and notification access, then retry. Android background restrictions may still limit listening.",
  microphone_release_failed: "Android did not confirm that the wake microphone was released. Try the microphone again; if this keeps happening, restart hands-free listening from Settings.",
  notifications_disabled: "Enable Karma’s background listening and wake phrase notifications in Android settings.",
  offline_model_load_failed: "Could not prepare the offline wake model. Connect to the internet and try again.",
  microphone_recovery_exhausted: "Android repeatedly interrupted the wake microphone. Nova stopped retrying to avoid a restart loop. Tap Retry while Karma is open and check Android background or battery restrictions if it repeats.",
  automatic_restart_limit_reached: "Android stopped background listening several times. Nova paused automatic restarts to avoid a loop. Open Settings, verify microphone and assistant access, then tap Retry.",
  service_stopped_unexpectedly: "Android stopped background listening. Nova will try to restart when the app is available.",
};

/** The native service sends only stable diagnostic codes, never exception text or personal data. */
export function wakeFailureMessage(status: string, reason?: string | null, explicitError?: string): string | null {
  if (explicitError?.trim()) return explicitError.trim();
  if (reason && WAKE_FAILURE_MESSAGES[reason]) return WAKE_FAILURE_MESSAGES[reason];
  if (status === "model_error") return WAKE_FAILURE_MESSAGES.offline_model_load_failed;
  if (status === "notifications_off") return WAKE_FAILURE_MESSAGES.notifications_disabled;
  if (status === "unavailable") {
    return "Background microphone listening is unavailable. Open Karma while unlocked, then retry; check Android assistant, microphone, notification and background-access settings if it continues.";
  }
  return null;
}

/** Only an enabled, inactive service is eligible for automatic rearm; native guards still own the mic/payload checks. */
export function shouldRearmWake(status: string, enabled: boolean): boolean {
  return enabled && (status === "off" || status === "handoff");
}
