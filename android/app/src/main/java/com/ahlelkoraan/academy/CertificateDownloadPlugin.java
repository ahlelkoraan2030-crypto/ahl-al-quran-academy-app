package com.ahlelkoraan.academy;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Saves a certificate image, at its original quality, into the phone's
 * Downloads folder under a clear Arabic file name. The image is streamed
 * straight from the authenticated academy server to storage, so it is never
 * recompressed and never needs a public link.
 */
@CapacitorPlugin(
        name = "CertificateDownload",
        permissions = {
                @Permission(alias = "storage", strings = {Manifest.permission.WRITE_EXTERNAL_STORAGE})
        }
)
public class CertificateDownloadPlugin extends Plugin {

    private static final String FOLDER = "أكاديمية أهل القرآن/شهادات التقدير";

    @PluginMethod
    public void saveCertificate(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback");
            return;
        }
        saveInBackground(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            saveInBackground(call);
        } else {
            call.reject("Storage permission denied");
        }
    }

    private void saveInBackground(PluginCall call) {
        new Thread(() -> {
            HttpURLConnection connection = null;
            Uri pendingUri = null;
            try {
                String url = call.getString("url");
                String authorization = call.getString("authorization");
                String fileName = call.getString("fileName", "شهادة تقدير.jpg");
                String mimeType = call.getString("mimeType", "image/jpeg");
                if (url == null || authorization == null) {
                    call.reject("Missing certificate download details");
                    return;
                }

                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setRequestProperty("Authorization", authorization);
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(60000);
                int status = connection.getResponseCode();
                if (status < 200 || status >= 300) {
                    call.reject("Certificate download failed with status " + status);
                    return;
                }

                long total = 0;
                String savedUri;
                String location;
                try (InputStream input = connection.getInputStream()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentResolver resolver = getContext().getContentResolver();
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                        values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                        values.put(MediaStore.Downloads.RELATIVE_PATH,
                                Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
                        values.put(MediaStore.Downloads.IS_PENDING, 1);
                        pendingUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (pendingUri == null) throw new IllegalStateException("Could not create download file");
                        try (OutputStream output = resolver.openOutputStream(pendingUri)) {
                            if (output == null) throw new IllegalStateException("Could not open download file");
                            total = copy(input, output);
                        }
                        ContentValues done = new ContentValues();
                        done.put(MediaStore.Downloads.IS_PENDING, 0);
                        resolver.update(pendingUri, done, null, null);
                        savedUri = pendingUri.toString();
                        pendingUri = null;
                        location = "التنزيلات/" + FOLDER;
                    } else {
                        File dir = new File(
                                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                                FOLDER);
                        if (!dir.exists() && !dir.mkdirs()) {
                            throw new IllegalStateException("Could not create download folder");
                        }
                        File file = uniqueFile(dir, fileName);
                        try (OutputStream output = new FileOutputStream(file)) {
                            total = copy(input, output);
                        }
                        MediaScannerConnection.scanFile(
                                getContext(), new String[]{file.getAbsolutePath()},
                                new String[]{mimeType}, null);
                        savedUri = Uri.fromFile(file).toString();
                        location = "التنزيلات/" + FOLDER;
                    }
                }
                if (total <= 0) throw new IllegalStateException("Downloaded certificate is empty");

                JSObject ret = new JSObject();
                ret.put("uri", savedUri);
                ret.put("fileName", fileName);
                ret.put("sizeBytes", total);
                ret.put("location", location);
                call.resolve(ret);
            } catch (Exception e) {
                if (pendingUri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        getContext().getContentResolver().delete(pendingUri, null, null);
                    } catch (Exception ignored) {
                    }
                }
                call.reject("Certificate save failed: " + e.getMessage(), e);
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    private long copy(InputStream input, OutputStream output) throws Exception {
        byte[] buffer = new byte[8192];
        long total = 0;
        int read;
        while ((read = input.read(buffer)) != -1) {
            output.write(buffer, 0, read);
            total += read;
        }
        output.flush();
        return total;
    }

    private File uniqueFile(File dir, String fileName) {
        File file = new File(dir, fileName);
        if (!file.exists()) return file;
        int dot = fileName.lastIndexOf('.');
        String base = dot > 0 ? fileName.substring(0, dot) : fileName;
        String ext = dot > 0 ? fileName.substring(dot) : "";
        for (int i = 2; i < 1000; i++) {
            File candidate = new File(dir, base + " (" + i + ")" + ext);
            if (!candidate.exists()) return candidate;
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }
}
