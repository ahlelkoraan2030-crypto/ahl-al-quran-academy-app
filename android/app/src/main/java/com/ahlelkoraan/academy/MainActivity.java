package com.ahlelkoraan.academy;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioRoutePlugin.class);
        registerPlugin(CertificateDownloadPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
