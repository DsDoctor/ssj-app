package com.dsdoctor.ledger;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

/**
 * Optional, user-visible connection monitoring in the listener's process.
 * Only Android binds the notification listener. No polling while connected.
 */
public final class PaymentMonitor extends Service {
    private static final String CHANNEL = "payment_monitor";
    private static final String STOP = "com.dsdoctor.ledger.STOP_MONITOR";
    private static final int ID = 2;
    private static volatile PaymentMonitor current;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private long retryDelay;
    private final Runnable retry = this::checkConnection;

    private static SharedPreferences prefs(Context app) {
        return app.getSharedPreferences(CHANNEL, MODE_PRIVATE);
    }

    static boolean enabled(Context app) {
        return prefs(app).getBoolean("enabled", false);
    }

    static boolean running() { return current != null; }

    static void setEnabled(Context app, boolean enable) {
        prefs(app).edit().putBoolean("enabled", enable).apply();
        if (enable) restore(app);
        else if (current != null) current.stopSelf();
        AlipayListener.refresh();
    }

    // Only explicit user interaction, a visible activity, or a system restore broadcast
    // may initiate a start. A rejected start can be retried on the next app resume.
    static void restore(Context app) {
        if (!enabled(app)) return;
        try {
            if (!AlipayListener.hasAccess(app)) setEnabled(app, false);
            else if (!running()) app.startForegroundService(new Intent(app, PaymentMonitor.class));
        } catch (RuntimeException unavailable) {
            AlipayListener.refresh();
        }
    }

    public static final class Restore extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())
                    || Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) {
                restore(context);
                LedgerSync.get(context).resume();
            }
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            setEnabled(this, false);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        try {
            // Fulfil the foreground-start contract even if access was revoked or
            // the switch was turned off while the start request was in flight.
            NotificationChannel channel = new NotificationChannel(CHANNEL, "后台常驻", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
            startForeground(ID, indicator());
            if (enabled(this) && AlipayListener.hasAccess(this)) {
                current = this;
                checkConnection();
                AlipayListener.refresh();
                return START_STICKY;
            }
            prefs(this).edit().putBoolean("enabled", false).apply();
        } catch (RuntimeException unavailable) {
            // Never disable normal receipt processing if the foreground start is denied.
        }
        stopSelf(startId);
        AlipayListener.refresh();
        return START_NOT_STICKY;
    }

    private Notification indicator() {
        PendingIntent stop = PendingIntent.getService(this, 0,
            new Intent(this, PaymentMonitor.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.glyph_wallet).setColor(getColor(R.color.teal))
            .setContentTitle(AlipayListener.connected() ? "支付提醒已连接" : "正在恢复支付提醒")
            .setContentText("微信、支付宝 · 点此补记一笔")
            .setContentIntent(EntryWidget.open(this, ""))
            .setVisibility(Notification.VISIBILITY_SECRET)
            .setOngoing(true).setShowWhen(false).setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null, "关闭常驻", stop).build())
            .build();
    }

    static void connectionChanged() {
        PaymentMonitor service = current;
        if (service == null) return;
        service.checkConnection();
        if (current == service && enabled(service)) {
            try { service.getSystemService(NotificationManager.class).notify(ID, service.indicator()); }
            catch (RuntimeException unavailable) { /* The listener continues independently. */ }
        }
    }

    private void checkConnection() {
        handler.removeCallbacks(retry);
        if (current != this || !enabled(this)) return;
        if (AlipayListener.connected()) {
            retryDelay = 0;
            return;
        }
        try {
            if (!AlipayListener.hasAccess(this)) {
                setEnabled(this, false);
                return;
            }
            AlipayListener.reconnect(this);
        } catch (RuntimeException unavailable) { /* Retry only while disconnected. */ }
        retryDelay = retryDelay == 0 ? 15000 : Math.min(300000, retryDelay * 2);
        handler.postDelayed(retry, retryDelay);
    }

    @Override public void onDestroy() {
        handler.removeCallbacks(retry);
        if (current == this) current = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        AlipayListener.refresh();
        super.onDestroy();
    }
}
