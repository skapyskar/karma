package com.karma.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import java.util.function.BooleanSupplier;

/** Private native scheduler. Foreground cutover must cancel legacy alarms
 * before publishing the first durable alarm intent. */
public final class KarmaFocusAlarm {
    private static final boolean ACTIVE = true;
    private static final Object LOCK = new Object();
    private static final String PREFS = "karma_focus_alarm_v1";
    private static final String ACTION = "com.karma.app.FOCUS_ALARM_V1";
    private static final String CHANNEL = "karma_focus_completion_v1";
    private static final String NOTICE_TAG = "karma-focus-completion-v1";
    private static final int NOTICE_ID = 1;
    private static final int REQUEST = 49017;
    private KarmaFocusAlarm() {}

    static FocusAlarmCoordinator coordinator(Context context) {
        Context app=context.getApplicationContext();
        SharedPreferences prefs=app.getSharedPreferences(PREFS,Context.MODE_PRIVATE);
        return new FocusAlarmCoordinator(new FocusAlarmCoordinator.Store() {
            @Override public FocusAlarmCoordinator.Entry read() {
                if (prefs.getAll().isEmpty()) return null;
                // Do not treat partial/corrupt state as absence.
                return new FocusAlarmCoordinator.Entry(prefs.getString("scope",null),prefs.getString("token",null),
                    FocusAlarmCoordinator.Phase.valueOf(prefs.getString("phase","")),prefs.getLong("deadline",-1),prefs.getString("reservationOwner",null));
            }
            @Override public boolean write(FocusAlarmCoordinator.Entry entry) {
                SharedPreferences.Editor edit=prefs.edit().putString("scope",entry.scope).putString("token",entry.token)
                    .putString("phase",entry.phase.name()).putLong("deadline",entry.deadline);
                if (entry.reservationOwner==null) edit.remove("reservationOwner");
                else edit.putString("reservationOwner",entry.reservationOwner);
                return edit.commit();
            }
        },new FocusAlarmCoordinator.Alarm() {
            @Override public void schedule(String token,long deadline) {
                if (!ACTIVE) throw new IllegalStateException("Focus alarm integration inactive");
                AlarmManager manager=app.getSystemService(AlarmManager.class);
                if (manager==null) throw new IllegalStateException("Alarm service unavailable");
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,deadline,pending(app,token,PendingIntent.FLAG_UPDATE_CURRENT));
            }
            @Override public void cancel(String token) {
                PendingIntent existing=pending(app,token,PendingIntent.FLAG_NO_CREATE);
                if (existing==null) return;
                AlarmManager manager=app.getSystemService(AlarmManager.class);
                if (manager!=null) manager.cancel(existing);
                existing.cancel();
            }
            @Override public void clearNotice() {
                NotificationManager manager=app.getSystemService(NotificationManager.class);
                if (manager!=null) manager.cancel(NOTICE_TAG,NOTICE_ID);
            }
            @Override public boolean deliver() {
                NotificationManager manager=app.getSystemService(NotificationManager.class);
                if (manager==null || (Build.VERSION.SDK_INT>=24 && !manager.areNotificationsEnabled()) ||
                    (Build.VERSION.SDK_INT>=33 && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)) return false;
                if (Build.VERSION.SDK_INT>=26) {
                    manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Focus completion",NotificationManager.IMPORTANCE_DEFAULT));
                    NotificationChannel channel=manager.getNotificationChannel(CHANNEL);
                    if (channel==null || channel.getImportance()==NotificationManager.IMPORTANCE_NONE) return false;
                }
                Notification.Builder builder=Build.VERSION.SDK_INT>=26 ? new Notification.Builder(app,CHANNEL) : new Notification.Builder(app);
                // No task title, account identifier or user content in the cue.
                manager.notify(NOTICE_TAG,NOTICE_ID,builder.setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("Focus session complete").setContentText("Take a short break before your next session.")
                    .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).build());
                return true;
            }
        },()->KarmaRequestRuntime.sessionEpoch()<0 ? "" : app.getSharedPreferences("skar",Context.MODE_PRIVATE).getString("wakeSessionScope",""),LOCK);
    }
    /** No bridge operation may bypass the current native binding. */
    static String bridge(Context context,String scope,String operation,String token,long deadline,BooleanSupplier authorized) {
        synchronized (LOCK) {
            if (!ACTIVE || !authorized.getAsBoolean() || !FocusAlarmCoordinator.validScope(scope)) return "STALE";
            FocusAlarmCoordinator core=coordinator(context);
            switch (operation) {
                case "reserve": {String next=core.reserve(scope);return next==null?"STALE":next;}
                case "recover": {String next=core.recoverOrphan(scope);return next==null?"STALE":next;}
                case "finish": return core.finish(scope,token,deadline,System.currentTimeMillis()).name();
                case "repair": return core.repair(scope,token,deadline,System.currentTimeMillis()).name();
                default: return "STALE";
            }
        }
    }
    /** Scope replacement and delivery use the same lock. Never revive an old
     * alarm on a later login. The legacy wake behavior is retained while dormant. */
    static boolean replaceWakeScope(Context context,String scope) {
        synchronized (LOCK) {
            SharedPreferences prefs=context.getSharedPreferences("skar",Context.MODE_PRIVATE);
            if (!ACTIVE) {
                if (scope==null) prefs.edit().remove("wakeSessionScope").apply();
                else prefs.edit().putString("wakeSessionScope",scope).apply();
                return true;
            }
            // No scope can be rebound while native session cleanup/change is active.
            if (scope!=null && KarmaRequestRuntime.sessionEpoch()<0) return false;
            // Revoke first: a failed scope write must not leave an armed cue.
            if (!coordinator(context).revoke()) return false;
            SharedPreferences.Editor edit=prefs.edit();
            if (scope==null) edit.remove("wakeSessionScope"); else edit.putString("wakeSessionScope",scope);
            return edit.commit();
        }
    }
    static boolean revokeForSessionCleanup(Context context) {
        synchronized (LOCK) {return !ACTIVE || replaceWakeScope(context,null);}
    }
    private static PendingIntent pending(Context app,String token,int flag) {
        // Identity is the immutable data URI, not mutable extras. A replaced
        // alarm cannot inherit the new alarm's token via FLAG_UPDATE_CURRENT.
        Intent intent=new Intent(app,Receiver.class).setAction(ACTION)
            .setData(new Uri.Builder().scheme("karma-focus-alarm").authority("completion").appendPath(token).build());
        return PendingIntent.getBroadcast(app,REQUEST,intent,flag|PendingIntent.FLAG_IMMUTABLE);
    }
    public static final class Receiver extends BroadcastReceiver {
        @Override public void onReceive(Context context,Intent intent) {
            if (!ACTIVE || intent==null || !ACTION.equals(intent.getAction())) return;
            Uri data=intent.getData();
            if (data==null || !"karma-focus-alarm".equals(data.getScheme()) || !"completion".equals(data.getAuthority()) || data.getPathSegments().size()!=1) return;
            coordinator(context).fire(data.getLastPathSegment(),System.currentTimeMillis());
        }
    }
}
