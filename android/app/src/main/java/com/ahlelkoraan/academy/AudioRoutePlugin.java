package com.ahlelkoraan.academy;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;

/**
 * Speaker / earpiece routing for in-app calls, like any calling app.
 * JS calls setCallActive({active, speaker}) at call start/end and
 * setSpeaker({on}) when the speaker button is tapped.
 */
@CapacitorPlugin(name = "AudioRoute")
public class AudioRoutePlugin extends Plugin {

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    private void applySpeaker(boolean on) {
        AudioManager am = audioManager();
        if (am == null) return;
        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
            AudioDeviceInfo target = null;
            for (AudioDeviceInfo d : devices) {
                if (on && d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) target = d;
                if (!on && d.getType() == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) target = d;
            }
            if (target != null) {
                am.setCommunicationDevice(target);
                return;
            }
        }
        am.setSpeakerphoneOn(on);
    }

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        applySpeaker(on);
        JSObject ret = new JSObject();
        ret.put("speaker", on);
        call.resolve(ret);
    }

    @PluginMethod
    public void setCallActive(PluginCall call) {
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        boolean speaker = Boolean.TRUE.equals(call.getBoolean("speaker", false));
        AudioManager am = audioManager();
        if (am != null) {
            if (active) {
                applySpeaker(speaker);
            } else {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    am.clearCommunicationDevice();
                }
                am.setSpeakerphoneOn(false);
                am.setMode(AudioManager.MODE_NORMAL);
            }
        }
        JSObject ret = new JSObject();
        ret.put("active", active);
        call.resolve(ret);
    }
}
