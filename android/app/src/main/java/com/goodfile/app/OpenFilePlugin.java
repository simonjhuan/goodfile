package com.goodfile.app;

import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Opens a received file of any type: first with an app for that exact type, then (for text
 * formats) any text viewer, and finally a chooser listing everything that can take a file.
 */
@CapacitorPlugin(name = "OpenFile")
public class OpenFilePlugin extends Plugin {
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    protected void handleOnDestroy() {
        pool.shutdown();
    }

    /** {path, name} → {how: "app" | "chooser" | "downloads", mimeType} */
    @PluginMethod
    public void open(PluginCall call) {
        String path = call.getString("path", "");
        String name = call.getString("name", "");
        if (path == null || path.isEmpty()) { call.reject("Missing file path", "NO_PATH"); return; }
        pool.execute(() -> {
            try {
                // Plain paths never go through Uri.parse: "#", "?" and "%" are legal in file names.
                File file = null;
                Uri uri;
                if (path.startsWith("content://")) {
                    uri = Uri.parse(path);
                } else {
                    file = new File(path.startsWith("file://") ? Uri.parse(path).getPath() : path);
                    if (!file.isFile()) throw new FileNotFoundException(file.getName());
                    uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                }
                String label = name == null || name.isEmpty() ? (file != null ? file.getName() : "") : name;
                String mime = resolveMime(label, uri);

                // Android only lets apps holding the "install packages" permission launch the
                // installer, so put the APK in Downloads, where the user can tap it.
                if (FileTypes.APK.equals(mime)) {
                    if (file != null) DownloaderPlugin.saveToDownloads(getContext(), label, file);
                    main.post(() -> showDownloads(call));
                    return;
                }
                main.post(() -> launch(call, uri, mime));
            } catch (FileNotFoundException e) {
                call.reject("File not found", "NOT_FOUND");
            } catch (Exception e) {
                call.reject("Open failed: " + e.getMessage(), "FAILED");
            }
        });
    }

    private String resolveMime(String name, Uri uri) throws Exception {
        String mime = FileTypes.mimeForName(name);
        if (!FileTypes.UNKNOWN.equals(mime)) return mime;
        ContentResolver resolver = getContext().getContentResolver();
        byte[] head = new byte[4096];
        int len = 0;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new FileNotFoundException(name);
            int n;
            while (len < head.length && (n = in.read(head, len, head.length - len)) != -1) len += n;
        }
        String sniffed = FileTypes.sniff(head, len);
        return sniffed == null ? FileTypes.UNKNOWN : sniffed;
    }

    private void launch(PluginCall call, Uri uri, String mime) {
        if (!FileTypes.UNKNOWN.equals(mime)) {
            if (tryView(uri, mime)) { done(call, "app", mime); return; }
            if (FileTypes.isTextLike(mime) && !"text/plain".equals(mime) && tryView(uri, "text/plain")) {
                done(call, "app", "text/plain");
                return;
            }
        }
        try {
            getActivity().startActivity(Intent.createChooser(viewIntent(uri, "*/*"), null));
            done(call, "chooser", mime);
        } catch (Exception e) {
            call.reject("No app can open this file", "NO_APP");
        }
    }

    private boolean tryView(Uri uri, String mime) {
        try {
            getActivity().startActivity(viewIntent(uri, mime));
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    private Intent viewIntent(Uri uri, String mime) {
        return new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    private void showDownloads(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS));
        } catch (Exception ignored) {
            // The file is saved either way; the message tells the user where.
        }
        done(call, "downloads", FileTypes.APK);
    }

    private void done(PluginCall call, String how, String mime) {
        JSObject ret = new JSObject();
        ret.put("how", how);
        ret.put("mimeType", mime);
        call.resolve(ret);
    }
}
