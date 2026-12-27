package com.dsdoctor.ledger.fixture;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.os.Bundle;

/** Posts or clears only this fixture's synthetic notifications. */
public final class PostActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent intent = getIntent();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (intent.getBooleanExtra("clear", false)) {
            manager.cancelAll();
            finish();
            return;
        }
        String title = intent.getStringExtra("title");
        if (title == null) title = "交易提醒";
        String text = intent.getStringExtra("text");
        if (text == null) text = "你有一笔26.80元的支出，点击领5元流量红包。";
        String expanded = intent.getStringExtra("expanded");
        String message = intent.getStringExtra("message");
        manager.createNotificationChannel(new NotificationChannel(
            "fixture", "测试通知", NotificationManager.IMPORTANCE_LOW));
        Notification.Builder notification = new Notification.Builder(this, "fixture")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setTicker(intent.getStringExtra("ticker"))
            .setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(expanded == null ? text : expanded))
            .setWhen(intent.getLongExtra("when", System.currentTimeMillis()));
        boolean summary = intent.getBooleanExtra("summary", false);
        if (summary || intent.hasExtra("group")) {
            String group = intent.getStringExtra("group");
            notification.setGroup(group == null ? "fixture" : group).setGroupSummary(summary);
        }
        Notification posted = notification.build();
        if (message != null) {
            Bundle latest = new Bundle();
            latest.putCharSequence("text", message);
            posted.extras.putParcelableArray(Notification.EXTRA_MESSAGES, new Bundle[]{latest});
        }
        manager.notify(intent.getIntExtra("id", summary ? 2 : 1), posted);
        finish();
    }
}
