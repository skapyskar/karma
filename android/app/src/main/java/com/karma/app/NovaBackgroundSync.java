package com.karma.app;

import android.os.Handler;
import android.os.Looper;

/** One post-conversation pass, plus at most one bounded retry. Never keeps the microphone or Activity alive. */
final class NovaBackgroundSync {
    private final SkarInteractionService service;
    private final Handler main = new Handler(Looper.getMainLooper());
    private int generation;
    private Runnable scheduled;
    NovaBackgroundSync(SkarInteractionService service) { this.service = service; }
    void cancel() {
        generation++;
        if (scheduled != null) { main.removeCallbacks(scheduled); scheduled = null; }
        NovaWorkerHost.cancelBackgroundSync();
    }
    void request(String scope, long epoch) {
        cancel();
        schedule(scope, epoch, generation, 0, 500L);
    }
    private boolean eligible(String scope, long epoch, int expected) {
        return generation == expected && service.isReadyForTurns() && !SkarInteractionService.backgroundTurnActive() &&
            KarmaWakeService.isEnabled(service) && KarmaWakeService.isSelected(service) &&
            NovaWorkerHost.rejection(service, scope) == null && KarmaRequestRuntime.isSessionEpochCurrent(epoch);
    }
    private void schedule(String scope, long epoch, int expected, int attempt, long delay) {
        scheduled = () -> {
            scheduled = null;
            if (!eligible(scope, epoch, expected)) return;
            NovaWorkerHost.synchronizeOutbox(service, scope, epoch, () -> eligible(scope, epoch, expected), result -> {
                if (!eligible(scope, epoch, expected)) return;
                Runnable finishSync = () -> finishPass(scope,epoch,expected,attempt,result.status);
                if (result.text != null && ("sync_complete".equals(result.status) || "sync_no_work".equals(result.status) || "sync_pending".equals(result.status) || "sync_conflict".equals(result.status))) {
                    // Only the packaged read-only worker supplies this routing proof.
                    // Fresh online account and policy verification is mandatory.
                    String turnId=java.util.UUID.randomUUID().toString();
                    NovaMutationAuthorization.authorize(service,scope,turnId,(status,grant)->{
                        if (!eligible(scope,epoch,expected)) return;
                        if (!"granted".equals(status) || grant==null) { finishSync.run(); return; }
                        NovaWorkerHost.executeAutomaticFocus(service,scope,result.text,turnId,grant,
                            ()->eligible(scope,epoch,expected), ignored->finishSync.run());
                    });
                    return;
                }
                finishSync.run();
            });
        };
        main.postDelayed(scheduled, delay);
    }
    private void finishPass(String scope,long epoch,int expected,int attempt,String status) {
        if (!eligible(scope,epoch,expected)) return;
        switch (status) {
            case "sync_complete": case "sync_no_work": case "sync_conflict": case "sync_denied": return;
            case "sync_pending": case "sync_deferred": case "sync_failed": case "timeout":
                if (attempt == 0) schedule(scope, epoch, expected, 1, 4_000L);
                return;
            default: return;
        }
    }
}
