package com.ahlelkoraan.academy;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Full-screen incoming-call screen: pops over other apps and the lock
 * screen, rings loudly with the chosen phone ringtone (or vibrates only
 * when silent is chosen) until answer, reject or the ring window ends.
 */
public class IncomingCallActivity extends Activity {
    private String callId, callerName, mode;
    private Ringtone ringtone;
    private Vibrator vibrator;
    private PowerManager.WakeLock wakeLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean finished = false;

    private final BroadcastReceiver stopReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { finishAlert(); }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) km.requestDismissKeyguard(this, null);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                        | PowerManager.ACQUIRE_CAUSES_WAKEUP, "academy:incoming");
                wakeLock.acquire(65000);
            }
        } catch (Exception ignored) {}

        readIntent(getIntent());
        String action = getIntent() != null ? getIntent().getStringExtra("action") : null;
        if ("reject".equals(action)) { reject(); return; }
        if ("answer".equals(action)) { answer(); return; }

        buildUi();
        startRinging();
        handler.postDelayed(this::finishAlert, 60000);
        try {
            IntentFilter f = new IntentFilter(CallAlert.ACTION_STOP);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(stopReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(stopReceiver, f);
        } catch (Exception ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readIntent(intent);
        String action = intent.getStringExtra("action");
        if ("reject".equals(action)) reject();
        else if ("answer".equals(action)) answer();
    }

    private void readIntent(Intent i) {
        if (i == null) return;
        callId = i.getStringExtra("callId");
        callerName = i.getStringExtra("callerName");
        mode = i.getStringExtra("mode");
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(48, 48, 48, 48);
        root.setBackgroundColor(Color.parseColor("#0B5D2E"));
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        TextView title = new TextView(this);
        title.setText("أكاديمية أهل القرآن");
        title.setTextColor(Color.parseColor("#F3D27A"));
        title.setTextSize(20);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView name = new TextView(this);
        name.setText(callerName == null || callerName.isEmpty() ? "مكالمة واردة" : callerName);
        name.setTextColor(Color.WHITE);
        name.setTextSize(34);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setGravity(Gravity.CENTER);
        name.setPadding(0, 60, 0, 10);
        root.addView(name);

        TextView kind = new TextView(this);
        kind.setText("video".equals(mode) ? "📹 مكالمة صوت وصورة واردة…" : "☎️ مكالمة صوت واردة…");
        kind.setTextColor(Color.parseColor("#DFF3E4"));
        kind.setTextSize(19);
        kind.setGravity(Gravity.CENTER);
        kind.setPadding(0, 0, 0, 90);
        root.addView(kind);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);

        Button answerBtn = new Button(this);
        answerBtn.setText("رد");
        answerBtn.setTextSize(22);
        answerBtn.setTextColor(Color.WHITE);
        answerBtn.setBackgroundColor(Color.parseColor("#1E9E4A"));
        answerBtn.setPadding(70, 36, 70, 36);
        answerBtn.setOnClickListener(v -> answer());

        Button rejectBtn = new Button(this);
        rejectBtn.setText("رفض");
        rejectBtn.setTextSize(22);
        rejectBtn.setTextColor(Color.WHITE);
        rejectBtn.setBackgroundColor(Color.parseColor("#C62828"));
        rejectBtn.setPadding(70, 36, 70, 36);
        rejectBtn.setOnClickListener(v -> reject());

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(24, 0, 24, 0);
        row.addView(answerBtn, lp);
        row.addView(rejectBtn, lp);
        root.addView(row);
        setContentView(root);
    }

    private void startRinging() {
        // Vibration always (also the only alert when silent is chosen).
        try {
            vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null) {
                long[] pattern = {0, 700, 300, 700, 300, 700, 900};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {}
        if (CallAlert.silent(this)) return;
        try {
            Uri uri = CallAlert.ringtoneUri(this);
            ringtone = RingtoneManager.getRingtone(this, uri);
            if (ringtone != null) {
                ringtone.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) ringtone.setLooping(true);
                ringtone.play();
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
                    // Restart manually so it rings to the very end.
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (finished) return;
                            try { if (ringtone != null && !ringtone.isPlaying()) ringtone.play(); }
                            catch (Exception ignored) {}
                            handler.postDelayed(this, 3000);
                        }
                    }, 3000);
                }
            }
        } catch (Exception ignored) {}
    }

    private void stopRinging() {
        try { if (ringtone != null) ringtone.stop(); } catch (Exception ignored) {}
        try { if (vibrator != null) vibrator.cancel(); } catch (Exception ignored) {}
    }

    private void markHandled() {
        if (callId != null) {
            CallAlert.prefs(this).edit().putString("handled_call", callId).apply();
        }
    }

    private void answer() {
        if (finished) return;
        finished = true;
        stopRinging();
        markHandled();
        SharedPreferences prefs = CallAlert.prefs(this);
        prefs.edit().putString("pending_call_id", callId == null ? "" : callId)
                .putString("pending_call_action", "answer")
                .putString("pending_caller", callerName == null ? "" : callerName)
                .putLong("pending_at", System.currentTimeMillis()).apply();
        CallAlert.cancel(this);
        Intent main = new Intent(this, MainActivity.class);
        main.putExtra("academyCallId", callId);
        main.putExtra("academyCallAction", "answer");
        main.putExtra("academyCaller", callerName);
        main.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(main);
        finish();
    }

    private void reject() {
        if (finished) return;
        finished = true;
        stopRinging();
        markHandled();
        CallAlert.cancel(this);
        // Tell the server right away so the caller stops ringing, even
        // though the app itself never opened.
        final String id = callId;
        new Thread(() -> rejectOnServer(id)).start();
        finish();
    }

    private void rejectOnServer(String id) {
        if (id == null || id.isEmpty()) return;
        SharedPreferences prefs = CallAlert.prefs(this);
        String token = prefs.getString("session_token", "");
        String api = prefs.getString("api_base", "");
        if (token.isEmpty() || api.isEmpty()) return;
        try {
            post(api + "/api/calls/" + id + "/signal", token,
                    new JSONObject().put("type", "reject").put("payload", new JSONObject()).toString());
            post(api + "/api/calls/" + id + "/end", token, "{}");
        } catch (Exception ignored) {}
    }

    private void post(String url, String token, String body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(8000);
        conn.setRequestProperty("content-type", "application/json");
        conn.setRequestProperty("authorization", "Bearer " + token);
        conn.setDoOutput(true);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(body.getBytes(StandardCharsets.UTF_8));
        }
        conn.getResponseCode();
        conn.disconnect();
    }

    private void finishAlert() {
        if (finished) return;
        finished = true;
        stopRinging();
        CallAlert.cancel(this);
        finish();
    }

    @Override
    protected void onDestroy() {
        stopRinging();
        handler.removeCallbacksAndMessages(null);
        try { unregisterReceiver(stopReceiver); } catch (Exception ignored) {}
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        super.onDestroy();
    }
}
