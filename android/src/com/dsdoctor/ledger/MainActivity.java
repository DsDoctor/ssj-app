package com.dsdoctor.ledger;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

public final class MainActivity extends Activity implements LedgerSync.Listener {
    private WebView web;
    private final AtomicReference<String> shortcut = new AtomicReference<>();
    private final AtomicReference<String> payment = new AtomicReference<>();
    private boolean enablingAlerts;
    private final Runnable paymentUpdate = () -> runOnUiThread(() -> {
        if (onLedgerPage()) web.evaluateJavascript("window.onPaymentsChanged && window.onPaymentsChanged()", null);
    });
    private LedgerSync sync;
    private volatile String candidate;
    private volatile CompletableFuture<String> validation;
    private boolean onLedgerPage() {
        return web != null && !isFinishing() && !isDestroyed() && LocalAssets.INDEX.equals(web.getUrl());
    }

    @Override public void changed(boolean restored) {
        runOnUiThread(() -> {
            if (!onLedgerPage()) return;
            if (restored) web.evaluateJavascript("window.onLedgerRestored && window.onLedgerRestored()", null);
            web.evaluateJavascript("window.onSyncChanged && window.onSyncChanged()", null);
        });
    }

    // Run the same schema, relationship and amount checks as local edits. No user data is
    // interpolated into JavaScript. The sync worker waits here, never the UI or bridge thread.
    @Override public String reconstruct(String data) {
        CompletableFuture<String> accepted = new CompletableFuture<>();
        validation = accepted;
        candidate = data;
        try {
            runOnUiThread(() -> {
                if (!onLedgerPage() || validation != accepted) { accepted.complete(null); return; }
                web.evaluateJavascript("(() => { try { const raw = Android.restoreCandidate(); "
                    + "const data = window.restoreDelta(JSON.parse(raw)); "
                    + "if (data && Ledger.validate(JSON.parse(data))) Android.acceptRestore(data); "
                    + "} catch(e) {} })()", result -> accepted.complete(null));
            });
            return accepted.get(20, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (TimeoutException | ExecutionException e) {
            return null;
        } finally { candidate = null; validation = null; }
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state == null) {
            shortcut.set(EntryWidget.category(this, getIntent()));
            payment.set(AlipayListener.route(this, getIntent()));
        }
        sync = LedgerSync.get(getApplicationContext());
        sync.setListener(this);
        FrameLayout frame = new FrameLayout(this);
        int paper = getColor(R.color.paper);
        frame.setBackgroundColor(paper);
        web = new WebView(this);
        web.setBackgroundColor(paper);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        WebSettings settings = web.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setJavaScriptEnabled(true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new LocalAssets(getAssets()));
        web.addJavascriptInterface(new Bridge(), "Android");
        frame.addView(web, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 30) applyInsets(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
        web.loadUrl(LocalAssets.INDEX);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String route = AlipayListener.route(this, intent);
        if (route != null) {
            shortcut.set(null);
            payment.set(route);
            paymentUpdate.run();
            return;
        }
        String id = EntryWidget.category(this, intent);
        if (id == null) return;
        payment.set(null);
        shortcut.set(id);
        // An in-flight page load pulls the same one-shot value after validation.
        if (onLedgerPage()) web.evaluateJavascript("window.onWidgetEntry && window.onWidgetEntry()", null);
    }

    private void applyInsets(FrameLayout frame) {
        Window window = getWindow();
        window.setDecorFitsSystemWindows(false);
        window.setNavigationBarContrastEnforced(false);
        window.setStatusBarContrastEnforced(false);
        int darkText = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                     | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        window.getInsetsController().setSystemBarsAppearance(darkText, darkText);
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsets.CONSUMED;
        });
        frame.requestApplyInsets();
    }

    private void handleBack() {
        if (!onLedgerPage()) { moveTaskToBack(true); return; }
        web.evaluateJavascript("typeof window.handleBack === 'function' && window.handleBack() === true",
            result -> { if (!"true".equals(result) && !isDestroyed()) moveTaskToBack(true); });
    }

    @Override public void onBackPressed() { handleBack(); }
    @Override protected void onResume() {
        super.onResume();
        AlipayListener.changed = paymentUpdate;
        AlipayListener.resume(getApplicationContext());
        PaymentMonitor.restore(this);
        if (enablingAlerts) {
            enablingAlerts = false;
            if (getSystemService(NotificationManager.class).areNotificationsEnabled())
                AlipayListener.alertsEnabled(getApplicationContext());
        }
        paymentUpdate.run();
        sync.resume();
    }
    @Override protected void onPause() {
        if (AlipayListener.changed == paymentUpdate) AlipayListener.changed = null;
        super.onPause();
    }

    private void paymentSettings(boolean alerts) {
        if (!onLedgerPage()) return;
        try {
            if (alerts && Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    && !getPreferences(MODE_PRIVATE).getBoolean("askedAlerts", false)) {
                getPreferences(MODE_PRIVATE).edit().putBoolean("askedAlerts", true).apply();
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 40);
                return;
            }
            if (alerts) {
                enablingAlerts = !getSystemService(NotificationManager.class).areNotificationsEnabled();
                startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
                return;
            }
            if (Build.VERSION.SDK_INT >= 30) {
                Intent detail = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        new ComponentName(this, AlipayListener.class).flattenToString());
                try { startActivity(detail); return; } catch (RuntimeException unsupported) { /* use list */ }
            }
            startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        } catch (RuntimeException unsupported) {
            try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", getPackageName(), null))); }
            catch (RuntimeException unavailable) { paymentUpdate.run(); }
        }
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code == 40) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
                AlipayListener.alertsEnabled(getApplicationContext());
            paymentUpdate.run();
        }
    }
    @Override protected void onDestroy() {
        sync.removeListener(this);
        CompletableFuture<String> pending = validation;
        if (pending != null) pending.complete(null);
        web.removeJavascriptInterface("Android");
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }

    private final class Bridge {
        @JavascriptInterface public String paymentStatus() { return sync.paymentStatus(); }
        @JavascriptInterface public void setPaymentMonitor(boolean enabled) {
            runOnUiThread(() -> {
                if (onLedgerPage() && AlipayListener.changed == paymentUpdate)
                    PaymentMonitor.setEnabled(MainActivity.this, enabled);
            });
        }
        @JavascriptInterface public String paymentLogs() { return sync.paymentLogs(); }
        @JavascriptInterface public String paymentNotice(String id) { return sync.paymentNotice(id); }
        @JavascriptInterface public boolean clearPaymentLogs() { return sync.clearPaymentLogs(); }
        @JavascriptInterface public String takePayment() { return payment.getAndSet(null); }
        @JavascriptInterface public void paymentSettings(boolean alerts) {
            runOnUiThread(() -> MainActivity.this.paymentSettings(alerts));
        }
        @JavascriptInterface public boolean reviewPayment(String id, String kind, long cents) {
            return sync.reviewPayment(id, kind, cents);
        }
        @JavascriptInterface public boolean dismissPayment(String id) { return sync.dismissPayment(id, false); }
        @JavascriptInterface public boolean markPaymentRecorded(String id) { return sync.dismissPayment(id, true); }
        @JavascriptInterface public boolean savePayment(String json, String id) {
            return id != null && sync.save(json, id);
        }
        @JavascriptInterface public String takeWidgetEntry() { return shortcut.getAndSet(null); }
        @JavascriptInterface public String restoreCandidate() { return candidate; }
        @JavascriptInterface public void acceptRestore(String data) {
            CompletableFuture<String> pending = validation;
            if (candidate != null && pending != null) pending.complete(data);
        }
        @JavascriptInterface public String load() { return sync.load(); }
        @JavascriptInterface public boolean save(String data) { return sync.save(data); }
        @JavascriptInterface public String syncStatus() { return sync.status(); }
        @JavascriptInterface public void pair(String host, String code) { sync.pair(host, code); }
        @JavascriptInterface public void syncNow() { sync.upload(); }
        @JavascriptInterface public void restore() { sync.restore(); }
    }
}
