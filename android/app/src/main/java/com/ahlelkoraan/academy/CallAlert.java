package com.ahlelkoraan.academy;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;

/** Shared incoming-call alert state: channel, notification, prefs. */
public final class CallAlert {
    public static final String PREFS = "academy_call_alert";
    public static final String CHANNEL_ID = "incoming_calls_v16";
    public static final int NOTIFICATION_ID = 16016;
    public static final String ACTION_STOP = "com.ahlelkoraan.academy.STOP_INCOMING";

    private CallAlert() {}

    public static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static Uri ringtoneUri(Context c) {
        String saved = prefs(c).getString("ringtone_uri", null);
        if (saved != null && !saved.isEmpty()) {
            try { return Uri.parse(saved); } catch (Exception ignored) {}
        }
        Uri def = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        if (def == null) def = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        return def;
    }

    public static boolean silent(Context c) {
        return prefs(c).getBoolean("ringtone_silent", false);
    }

    public static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        // A fresh channel id: Android freezes a channel's sound/importance
        // after creation, and the old channel could be muted by the system.
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, "مكالمات واردة — أكاديمية أهل القرآن",
                NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("رنين مكالمات الحصص الواردة بشاشة كاملة");
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 600, 250, 600, 250, 600});
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setBypassDnd(false);
        if (!silent(c)) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            ch.setSound(ringtoneUri(c), attrs);
        } else {
            ch.setSound(null, null);
        }
        nm.createNotificationChannel(ch);
    }

    public static Intent incomingIntent(Context c, String callId, String caller, String mode, String action) {
        Intent i = new Intent(c, IncomingCallActivity.class);
        i.putExtra("callId", callId);
        i.putExtra("callerName", caller);
        i.putExtra("mode", mode);
        if (action != null) i.putExtra("action", action);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return i;
    }

    private static PendingIntent pending(Context c, Intent i, int code) {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(c, code, i, flags);
    }

    public static void showIncoming(Context c, String callId, String caller, String mode) {
        ensureChannel(c);
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        PendingIntent full = pending(c, incomingIntent(c, callId, caller, mode, null), 1601);
        PendingIntent answer = pending(c, incomingIntent(c, callId, caller, mode, "answer"), 1602);
        PendingIntent reject = pending(c, incomingIntent(c, callId, caller, mode, "reject"), 1603);
        String body = (caller == null || caller.isEmpty() ? "مكالمة" : caller)
                + ("video".equals(mode) ? " — مكالمة صوت وصورة واردة" : " — مكالمة صوت واردة");
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("مكالمة واردة — أكاديمية أهل القرآن")
                .setContentText(body)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(60000)
                .setContentIntent(full)
                .setFullScreenIntent(full, true)
                .addAction(0, "رد", answer)
                .addAction(0, "رفض", reject);
        if (!silent(c)) {
            b.setSound(ringtoneUri(c));
            b.setDefaults(NotificationCompat.DEFAULT_VIBRATE);
        } else {
            b.setVibrate(new long[]{0, 600, 250, 600, 250, 600});
        }
        try { nm.notify(NOTIFICATION_ID, b.build()); } catch (Exception ignored) {}
    }

    public static void cancel(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID);
        try {
            Intent stop = new Intent(ACTION_STOP);
            stop.setPackage(c.getPackageName());
            c.sendBroadcast(stop);
        } catch (Exception ignored) {}
    }
}
