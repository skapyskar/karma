package com.karma.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

/** One notification ID and one main-thread publisher. A conversation temporarily replaces, not cancels, the foreground notice. */
final class NovaNotificationCoordinator {
    static final int ID = 5101;
    static final String CHANNEL = "karma-wake-listening";
    private static final int LEGACY_CONVERSATION_ID = 7249;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Service owner;
    private static Notification wakeNotice;
    private static Notification conversationNotice;
    private static Runnable recoveryExpiry;

    private NovaNotificationCoordinator() {}

    static NotificationManager availableManager(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return null;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Nova assistant", NotificationManager.IMPORTANCE_LOW));
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE ? manager : null;
    }

    static boolean hasWake() { return owner != null; }

    static void startWake(Service service, Notification notice) {
        Notification displayed = conversationNotice != null ? conversationNotice : notice;
        displayed.flags |= Notification.FLAG_ONGOING_EVENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) service.startForeground(ID, displayed, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        else service.startForeground(ID, displayed);
        owner = service;
        wakeNotice = notice;
        service.getSystemService(NotificationManager.class).cancel(LEGACY_CONVERSATION_ID);
    }

    static void updateWake(Service service, Notification notice) {
        if (owner != service) return;
        wakeNotice = notice;
        if (conversationNotice == null) publish(service, wakeNotice);
    }

    static void showConversation(Context context, Notification notice) {
        cancelRecoveryExpiry();
        conversationNotice = notice;
        publish(context, notice);
    }

    static void showRecovery(Context context, Notification notice) {
        Context app = context.getApplicationContext();
        showConversation(app, notice);
        recoveryExpiry = () -> {
            recoveryExpiry = null;
            if (conversationNotice == notice) clearConversation(app);
        };
        MAIN.postDelayed(recoveryExpiry, ConversationNoticePolicy.IDLE_MS);
    }

    static void clearIfCurrent(Context context, Notification notice) {
        if (notice != null && conversationNotice == notice) clearConversation(context);
    }

    static void clearConversation(Context context) {
        cancelRecoveryExpiry();
        conversationNotice = null;
        if (owner != null && wakeNotice != null) publish(context, wakeNotice);
        else context.getSystemService(NotificationManager.class).cancel(ID);
        context.getSystemService(NotificationManager.class).cancel(LEGACY_CONVERSATION_ID);
    }

    static boolean stopWake(Service service) {
        if (owner != service) return false;
        owner = null;
        wakeNotice = null;
        conversationNotice = null;
        cancelRecoveryExpiry();
        service.stopForeground(Service.STOP_FOREGROUND_REMOVE);
        service.getSystemService(NotificationManager.class).cancel(ID);
        return true;
    }

    private static void publish(Context context, Notification notice) {
        NotificationManager manager = availableManager(context);
        if (manager == null) return;
        if (owner != null) notice.flags |= Notification.FLAG_ONGOING_EVENT;
        manager.notify(ID, notice);
    }

    private static void cancelRecoveryExpiry() {
        if (recoveryExpiry != null) MAIN.removeCallbacks(recoveryExpiry);
        recoveryExpiry = null;
    }
}
