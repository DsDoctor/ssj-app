package com.dsdoctor.ledger;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Parcelable;
import android.os.Process;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONException;
import org.json.JSONArray;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Keep the original component name so an upgrade preserves the user's notification grant. */
public final class AlipayListener extends NotificationListenerService {
    private static final long ALERT_LOOKBACK = 2 * 60 * 60 * 1000L;
    private static final String CHANNEL = "alipay_review";
    private static final String REVIEW = "com.dsdoctor.ledger.REVIEW_PAYMENT";
    private static final ExecutorService writer = Executors.newSingleThreadExecutor();
    static volatile Runnable changed;
    private static volatile AlipayListener active;
    private static long nextRebind;
    private long nextScan;

    static boolean connected() { return active != null; }

    static void resume(Context app) {
        AlipayListener listener = active;
        if (listener == null) reconnect(app);
        else if (SystemClock.elapsedRealtime() >= listener.nextScan) listener.scanVisible();
    }

    // Use the normal Android binding path only when the user already allowed access.
    static synchronized void reconnect(Context app) {
        if (connected() || SystemClock.elapsedRealtime() < nextRebind) return;
        try {
            if (!hasAccess(app)) return;
            nextRebind = SystemClock.elapsedRealtime() + 15000;
            requestRebind(new ComponentName(app, AlipayListener.class));
        } catch (RuntimeException unavailable) { /* Still disconnected in the status UI. */ }
    }

    static boolean hasAccess(Context app) {
        ComponentName component = new ComponentName(app, AlipayListener.class);
        if (Build.VERSION.SDK_INT >= 27) {
            return app.getSystemService(NotificationManager.class)
                .isNotificationListenerAccessGranted(component);
        }
        String list = Settings.Secure.getString(app.getContentResolver(), "enabled_notification_listeners");
        if (list != null) for (String entry : list.split(":")) {
            if (component.equals(ComponentName.unflattenFromString(entry))) return true;
        }
        return false;
    }

    private static boolean canAlert(NotificationManager manager) {
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() &&
            (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
    }

    static JSONObject status(Context app) throws JSONException {
        return new JSONObject().put("allowed", hasAccess(app)).put("connected", connected())
            .put("monitor", PaymentMonitor.enabled(app)).put("running", PaymentMonitor.running())
            .put("alerts", canAlert(app.getSystemService(NotificationManager.class)));
    }

    static void refresh() {
        Runnable update = changed;
        if (update != null) update.run();
    }

    @Override public void onListenerConnected() {
        active = this;
        PaymentMonitor.connectionChanged();
        refresh();
        scanVisible();
    }

    // Only look at notifications still visible to the listener. A process can
    // resume from suspension without receiving an onListenerConnected callback.
    private void scanVisible() {
        nextScan = SystemClock.elapsedRealtime() + 15000;
        try {
            StatusBarNotification[] visible = getActiveNotifications();
            if (visible != null) for (StatusBarNotification sbn : visible) receive(sbn, true);
        } catch (RuntimeException unavailable) {
            // Access can be revoked while the system is delivering the callback.
        }
    }

    @Override public void onListenerDisconnected() {
        if (active != null && active != this) return;
        active = null;
        PaymentMonitor.connectionChanged();
        refresh();
        reconnect(getApplicationContext());
    }

    private static PaymentNotice parse(String pkg, Notification notification) {
        Bundle extras = notification.extras;
        CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence text = extras.getCharSequence(Notification.EXTRA_TEXT);
        CharSequence expanded = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        Parcelable[] messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
        CharSequence last = null;
        if (messages != null && messages.length > 0 && messages[messages.length - 1] instanceof Bundle)
            last = ((Bundle) messages[messages.length - 1]).getCharSequence("text");
        CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        CharSequence line = lines != null && lines.length > 0 ? lines[lines.length - 1] : null;
        return PaymentNotice.read(pkg, ("mipush|" + pkg + "|100060").equals(notification.getChannelId()),
            title, text, expanded, last, messages == null ? 0 : messages.length,
            line, lines == null ? 0 : lines.length, notification.tickerText);
    }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        receive(sbn, false);
    }

    private void receive(StatusBarNotification sbn, boolean replayed) {
        if (sbn == null || !PaymentParser.accepts(sbn.getPackageName())
                || !Process.myUserHandle().equals(sbn.getUser())) return;
        long receivedAt = System.currentTimeMillis();
        try {
            Notification n = sbn.getNotification();
            if (n == null || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0 || n.extras == null) return;
            long posted = sbn.getPostTime();
            // Keep the event ID and purchase date stable. Measure delivery from the
            // system post time, not the optional timestamp chosen by the payment app.
            long time = PaymentWindow.eventTime(n.when, posted, receivedAt);
            if (time == 0) return;
            PaymentNotice notice = parse(sbn.getPackageName(), n);
            if (notice == null) return;
            PaymentParser.Result result = notice.result;
            // The same notification may be delivered again after reconnection. Two purchases
            // for the same amount with different keys or times must stay independent.
            // Preserve the 1.7 Alipay expense key. A refund is a distinct event.
            String source = sbn.getKey() + "|" + time + "|" + result.cents
                + ("refund".equals(result.kind) ? "|refund" : "")
                + (result.cents == 0 ? "|" + result.summary : "");
            String id = UUID.nameUUIDFromBytes(source.getBytes(StandardCharsets.UTF_8)).toString();
            Context app = getApplicationContext();
            writer.execute(() -> {
                try (LedgerStore store = new LedgerStore(app)) {
                    if (!hasAccess(app) || !store.offerPayment(id, time, result.cents, result.channel,
                            result.kind, result.summary, posted, receivedAt, replayed, result.reason,
                            notice.original)) return;
                    try {
                        if (result.cents > 0) {
                            if (PaymentWindow.shouldAlert(posted, receivedAt, replayed))
                                sendAlert(store, app, id, time, result.cents, result.channel, result.kind);
                            else store.markPaymentAlert(id, "quiet", System.currentTimeMillis());
                        }
                    }
                    finally { refresh(); }
                } catch (RuntimeException unavailable) {
                    // No sensitive notification details in logs or external fallback.
                }
            });
        } catch (RuntimeException malformed) {
            // An invalid extras bundle must not crash the listener.
        }
    }

    // Initial listener access often precedes POST_NOTIFICATIONS. Offer just the latest
    // recent pending item when the user enables alerts, never on a normal app launch.
    static void alertsEnabled(Context app) {
        writer.execute(() -> {
            try (LedgerStore store = new LedgerStore(app)) {
                if (!hasAccess(app)) return;
                JSONArray items = store.payments();
                if (items.length() == 0) return;
                JSONObject item = items.getJSONObject(0);
                long time = item.getLong("time");
                if (time >= System.currentTimeMillis() - ALERT_LOOKBACK) {
                    sendAlert(store, app, item.getString("id"), time, item.getLong("cents"),
                        item.getString("channel"), item.getString("kind"));
                    refresh();
                }
            } catch (RuntimeException | JSONException unavailable) {
                // The item remains available in the app.
            }
        });
    }

    private static PendingIntent open(Context app, String id, String mode) {
        Uri route = new Uri.Builder().scheme("ledger-review").authority(app.getPackageName())
            .appendPath(mode).appendPath(id).build();
        Intent intent = new Intent(app, MainActivity.class).setAction(REVIEW).setData(route)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    // Accept only an identifier that the local page must look up. No external amounts or notes.
    static String route(Context app, Intent intent) {
        if (intent == null || !REVIEW.equals(intent.getAction())
                || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        Uri data = intent.getData();
        if (data == null || !"ledger-review".equals(data.getScheme())
                || !app.getPackageName().equals(data.getAuthority())) return null;
        String path = data.getPath();
        return path != null && path.matches("/(meal|review)/[a-f0-9-]{36}") ? path.substring(1) : null;
    }

    private static void sendAlert(LedgerStore store, Context app, String id, long time, long cents,
                                  String source, String kind) {
        String status;
        try {
            NotificationManager manager = app.getSystemService(NotificationManager.class);
            if (canAlert(manager)) {
                notifyPayment(manager, app, id, time, cents, source, kind);
                status = "sent"; // notify() returned. Android alone decides whether to show a banner.
            } else status = "disabled";
        } catch (RuntimeException unavailable) {
            status = "failed";
        }
        store.markPaymentAlert(id, status, System.currentTimeMillis());
    }

    private static void notifyPayment(NotificationManager manager, Context app, String id, long time,
                                      long cents, String source, String kind) {
        boolean refund = "refund".equals(kind);
        String label = "wechat".equals(source) ? "微信支付" : "支付宝";
        NotificationChannel channel = new NotificationChannel(CHANNEL, "支付与退款待确认",
            NotificationManager.IMPORTANCE_HIGH);
        channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        manager.createNotificationChannel(channel);
        Notification.Builder builder = new Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.glyph_wallet).setColor(app.getColor(R.color.teal))
            .setContentTitle(label + (refund ? "退款" : "支出") + "　¥" + BigDecimal.valueOf(cents, 2).toPlainString())
            .setContentText(refund ? "选择原支出，核对后登记退款" : "选择分类，确认后记入个人账")
            .setVisibility(Notification.VISIBILITY_SECRET).setOnlyAlertOnce(true)
            .setWhen(time).setShowWhen(true).setTimeoutAfter(24 * 60 * 60 * 1000L)
            .setContentIntent(open(app, id, "review")).setAutoCancel(true);
        if (!refund) builder.addAction(new Notification.Action.Builder(null, "正餐", open(app, id, "meal")).build());
        builder.addAction(new Notification.Action.Builder(null, refund ? "选原支出" : "选分类", open(app, id, "review")).build());
        manager.notify(id, 1, builder.build());
    }

    static void cancel(Context app, String id) {
        try { app.getSystemService(NotificationManager.class).cancel(id, 1); }
        catch (RuntimeException ignored) { /* A committed entry must still report success. */ }
    }
}
