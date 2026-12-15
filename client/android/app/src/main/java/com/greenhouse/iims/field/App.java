package com.greenhouse.iims.field;

import android.app.Application;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.greenhouse.iims.field.core.ApiClient;
import com.greenhouse.iims.field.core.ApiException;
import com.greenhouse.iims.field.core.OutboxOp;
import com.greenhouse.iims.field.core.SyncEngine;

import java.io.IOException;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Holds the local store, the API client and the sync engine; runs syncs one at a time off the UI thread. */
public final class App extends Application {
    static App self;
    SharedPreferences prefs;
    SqliteStore store;
    ApiClient api;
    SyncEngine engine;
    final ExecutorService worker = Executors.newSingleThreadExecutor();
    final Handler ui = new Handler(Looper.getMainLooper());
    volatile boolean syncing;
    volatile String lastError;
    volatile boolean needsSignIn, revoked;

    interface Listener { void onSyncChanged(); }
    private final java.util.List<Listener> listeners = new java.util.concurrent.CopyOnWriteArrayList<>();

    @Override public void onCreate() {
        super.onCreate();
        self = this;
        prefs = getSharedPreferences("ghn", MODE_PRIVATE);
        if (prefs.getString("device_uid", null) == null) prefs.edit().putString("device_uid", "android-" + UUID.randomUUID().toString()).apply();
        store = new SqliteStore(this);
        try { rebuildClient(); } catch (Exception e) { api = null; }
    }

    static boolean zh() { return Locale.getDefault().getLanguage().startsWith("zh"); }
    /** English / Chinese text, like L() in the web interface. */
    static String L(String en, String zhText) { return zh() ? zhText : en; }

    String deviceUid() { return prefs.getString("device_uid", ""); }
    String deviceName() { return Build.MANUFACTURER + " " + Build.MODEL; }
    String appVersion() { try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; } }
    boolean signedIn() { return api != null && prefs.getString("token", null) != null; }

    void rebuildClient() throws Exception {
        String url = prefs.getString("server", null);
        if (url == null) { api = null; engine = null; return; }
        api = new ApiClient(url, prefs.getString("ca_pem", null));
        api.setToken(prefs.getString("token", null));
        api.setDeviceId(deviceUid());
        engine = new SyncEngine(store, api);
    }

    void addListener(Listener l) { listeners.add(l); }
    void removeListener(Listener l) { listeners.remove(l); }
    void notifyChanged() { ui.post(() -> { for (Listener l : listeners) l.onSyncChanged(); }); }

    /** Starts a sync unless one is running. Network errors only mark the app offline; nothing is lost. */
    void syncNow() {
        if (engine == null || syncing || !signedIn()) return;
        syncing = true; notifyChanged();
        worker.execute(() -> {
            try {
                engine.sync();
                lastError = null; needsSignIn = false; revoked = false;
            } catch (ApiException e) {
                lastError = e.getMessage();
                if (e.needsSignIn()) needsSignIn = true;
                if (e.revoked()) revoked = true;
            } catch (IOException e) {
                lastError = L("Offline: ", "离线：") + e.getMessage();
            } catch (RuntimeException e) {
                lastError = e.toString();
            } finally {
                syncing = false; notifyChanged();
            }
        });
    }

    int pending() { int n = 0; for (OutboxOp o : store.ops()) if (OutboxOp.PENDING.equals(o.status)) n++; return n; }
}
