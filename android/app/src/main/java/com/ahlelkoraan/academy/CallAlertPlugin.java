package com.ahlelkoraan.academy;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Ringtone choice (any ringtone on the phone), silent choice, full-screen
 * permission helpers and the pending answered-call handoff to the web UI.
 */
@CapacitorPlugin(name = "CallAlert")
public class CallAlertPlugin extends Plugin {
    private static final int REQ_PICK_RINGTONE = 16016;
    private Ringtone testRingtone;

    private SharedPreferences prefs() { return CallAlert.prefs(getContext()); }

    @PluginMethod
    public void getSettings(PluginCall call) {
        Context c = getContext();
        JSObject ret = new JSObject();
        ret.put("silent", CallAlert.silent(c));
        Uri uri = CallAlert.ringtoneUri(c);
        ret.put("ringtoneUri", uri == null ? "" : uri.toString());
        String title = "";
        try {
            Ringtone r = uri == null ? null : RingtoneManager.getRingtone(c, uri);
            if (r != null) title = r.getTitle(c);
        } catch (Exception ignored) {}
        ret.put("ringtoneTitle", title);
        boolean canFull = true;
        if (Build.VERSION.SDK_INT >= 34) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) canFull = nm.canUseFullScreenIntent();
        }
        ret.put("canFullScreen", canFull);
        ret.put("canOverlay", Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                || Settings.canDrawOverlays(c));
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        ret.put("notificationsEnabled", nm == null || nm.areNotificationsEnabled());
        call.resolve(ret);
    }

    @PluginMethod
    public void setSilent(PluginCall call) {
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));
        prefs().edit().putBoolean("ringtone_silent", silent).apply();
        // Recreate channel so its sound matches the choice.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getContext()
                    .getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.deleteNotificationChannel(CallAlert.CHANNEL_ID);
        }
        CallAlert.ensureChannel(getContext());
        JSObject ret = new JSObject();
        ret.put("silent", silent);
        call.resolve(ret);
    }

    @PluginMethod
    public void pickRingtone(PluginCall call) {
        Intent intent = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_RINGTONE);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "اختر نغمة رنة الحصة");
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false);
        Uri current = CallAlert.ringtoneUri(getContext());
        if (current != null) intent.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, current);
        startActivityForResult(call, intent, "ringtonePicked");
    }

    @com.getcapacitor.annotation.ActivityCallback
    private void ringtonePicked(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        try {
            if (result.getResultCode() == android.app.Activity.RESULT_OK && result.getData() != null) {
                Uri uri = result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);
                if (uri != null) {
                    prefs().edit().putString("ringtone_uri", uri.toString()).apply();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        NotificationManager nm = (NotificationManager) getContext()
                                .getSystemService(Context.NOTIFICATION_SERVICE);
                        if (nm != null) nm.deleteNotificationChannel(CallAlert.CHANNEL_ID);
                    }
                    CallAlert.ensureChannel(getContext());
                    ret.put("picked", true);
                    ret.put("ringtoneUri", uri.toString());
                    Ringtone r = RingtoneManager.getRingtone(getContext(), uri);
                    ret.put("ringtoneTitle", r == null ? "" : r.getTitle(getContext()));
                    call.resolve(ret);
                    return;
                }
            }
        } catch (Exception ignored) {}
        ret.put("picked", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void testRingtone(PluginCall call) {
        stopTest();
        if (!CallAlert.silent(getContext())) {
            try {
                testRingtone = RingtoneManager.getRingtone(getContext(), CallAlert.ringtoneUri(getContext()));
                if (testRingtone != null) {
                    testRingtone.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
                    testRingtone.play();
                    new android.os.Handler(android.os.Looper.getMainLooper())
                            .postDelayed(this::stopTest, 6000);
                }
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void stopTestRingtone(PluginCall call) {
        stopTest();
        call.resolve();
    }

    private void stopTest() {
        try { if (testRingtone != null) testRingtone.stop(); } catch (Exception ignored) {}
        testRingtone = null;
    }

    @PluginMethod
    public void syncSession(PluginCall call) {
        // Lets the native reject button tell the server without opening
        // the app. Stored only in this app's private preferences.
        prefs().edit()
                .putString("session_token", call.getString("token", ""))
                .putString("api_base", call.getString("apiBase", ""))
                .apply();
        call.resolve();
    }

    @PluginMethod
    public void getPendingCall(PluginCall call) {
        SharedPreferences p = prefs();
        long at = p.getLong("pending_at", 0);
        JSObject ret = new JSObject();
        if (System.currentTimeMillis() - at < 70000) {
            ret.put("callId", p.getString("pending_call_id", ""));
            ret.put("action", p.getString("pending_call_action", ""));
            ret.put("callerName", p.getString("pending_caller", ""));
        }
        p.edit().remove("pending_call_id").remove("pending_call_action")
                .remove("pending_caller").remove("pending_at").apply();
        call.resolve(ret);
    }

    @PluginMethod
    public void stopIncomingAlert(PluginCall call) {
        CallAlert.cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                i.setData(Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            }
        } catch (Exception ignored) { openAppSettings(); }
        call.resolve();
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) { openAppSettings(); }
        call.resolve();
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) { openAppSettings(); }
        call.resolve();
    }

    private void openAppSettings() {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) {}
    }
}
