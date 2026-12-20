package com.ahlelkoraan.academy;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** True while the academy itself is on screen (JS rings in-app then). */
    public static volatile boolean isForeground = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioRoutePlugin.class);
        registerPlugin(CertificateDownloadPlugin.class);
        registerPlugin(CallAlertPlugin.class);
        super.onCreate(savedInstanceState);
        CallAlert.ensureChannel(this);
        storeLaunchCall(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        storeLaunchCall(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        isForeground = true;
    }

    @Override
    protected void onPause() {
        isForeground = false;
        super.onPause();
    }

    private void storeLaunchCall(Intent intent) {
        if (intent == null) return;
        String callId = intent.getStringExtra("academyCallId");
        if (callId == null || callId.isEmpty()) return;
        CallAlert.prefs(this).edit()
                .putString("pending_call_id", callId)
                .putString("pending_call_action",
                        intent.getStringExtra("academyCallAction") == null
                                ? "answer" : intent.getStringExtra("academyCallAction"))
                .putString("pending_caller",
                        intent.getStringExtra("academyCaller") == null
                                ? "" : intent.getStringExtra("academyCaller"))
                .putLong("pending_at", System.currentTimeMillis())
                .apply();
    }
}
