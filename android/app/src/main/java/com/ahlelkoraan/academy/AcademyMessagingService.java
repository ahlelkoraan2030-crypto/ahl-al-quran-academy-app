package com.ahlelkoraan.academy;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import android.content.SharedPreferences;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * Data-only high-priority FCM handler. Unlike a notification payload
 * (which Android parks in the tray when the app is closed), a data
 * message wakes this service so the call can ring full-screen.
 */
public class AcademyMessagingService extends FirebaseMessagingService {

    @Override
    public void onNewToken(String token) {
        super.onNewToken(token);
        // The web layer re-registers the token with the server on every
        // sign-in/open; keep the freshest copy here as well.
        CallAlert.prefs(this).edit().putString("fcm_token", token).apply();
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        super.onMessageReceived(message);
        Map<String, String> data = message.getData();
        if (data == null) return;
        if ("direct_message".equals(data.get("type"))) {
            showMessageNotification(data.get("senderName"), data.get("preview"));
            return;
        }
        if (!"incoming_call".equals(data.get("type"))) return;
        String callId = data.get("callId");
        if (callId == null || callId.isEmpty()) return;
        long sentAt = 0;
        try { sentAt = Long.parseLong(String.valueOf(data.get("sentAt"))); } catch (Exception ignored) {}
        // Never ring for a stale call delivered late by FCM.
        if (sentAt > 0 && System.currentTimeMillis() - sentAt > 70000) return;

        SharedPreferences prefs = CallAlert.prefs(this);
        if (callId.equals(prefs.getString("last_alert_call", ""))) return; // duplicate push
        if (callId.equals(prefs.getString("handled_call", ""))) return;
        prefs.edit().putString("last_alert_call", callId).apply();

        String caller = data.get("callerName");
        String mode = data.get("mode");
        // Always post the full-screen notification first: it is the only
        // route Android allows from the background/killed state.
        CallAlert.showIncoming(this, callId, caller, mode);
        // If the app itself is not in front, also try to bring the call
        // screen up directly (works when overlay/full-screen is allowed).
        if (!MainActivity.isForeground) {
            try {
                Intent i = CallAlert.incomingIntent(this, callId, caller, mode, null);
                startActivity(i);
            } catch (Exception ignored) {
                // Full-screen intent notification above still rings.
            }
        }
    }

    private void showMessageNotification(String sender, String preview) {
        if (MainActivity.isForeground) return; // thread updates live in-app
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String channelId = "direct_messages_v16";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(channelId,
                    "رسائل المحادثة", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("رسائل جديدة بين الطالب والمدرس");
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 16020, open, flags);
        Notification n = new NotificationCompat.Builder(this, channelId)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(sender == null || sender.isEmpty() ? "رسالة جديدة" : sender)
                .setContentText(preview == null ? "" : preview)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        try { nm.notify(16020, n); } catch (Exception ignored) {}
    }
}
