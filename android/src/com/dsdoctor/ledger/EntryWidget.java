package com.dsdoctor.ledger;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** Personal entry shortcuts. The launcher only receives category labels and immutable actions. */
public class EntryWidget extends AppWidgetProvider {
    public static final class Frequent extends EntryWidget {}

    private static final String ACTION = "com.dsdoctor.ledger.OPEN_ENTRY";
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean queued = new AtomicBoolean();
    // Leave room for launchers with a tall single row.
    private static final int TWO_ROWS = 128;
    private static final int[] CELL = {R.id.widget_cell1, R.id.widget_cell2, R.id.widget_cell3,
        R.id.widget_cell4, R.id.widget_cell5, R.id.widget_cell6, R.id.widget_cell7};
    private static final int[] TITLE = {R.id.widget_name1, R.id.widget_name2, R.id.widget_name3,
        R.id.widget_name4, R.id.widget_name5, R.id.widget_name6, R.id.widget_name7};
    private static final int[] ICON = {R.id.widget_icon1, R.id.widget_icon2, R.id.widget_icon3,
        R.id.widget_icon4, R.id.widget_icon5, R.id.widget_icon6, R.id.widget_icon7};

    static PendingIntent open(Context context, String category) {
        // A stable identity per category keeps old tiles from opening a different category
        // if the ordering changes while the launcher still displays the old RemoteViews.
        Uri route = new Uri.Builder().scheme("ledger-entry").authority(context.getPackageName())
            .path("/add/" + category).build();
        Intent intent = new Intent(context, MainActivity.class).setAction(ACTION).setData(route)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    // null is a normal launch, "" is the general shortcut. Never accept transaction data.
    static String category(Context context, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())
                || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        Uri data = intent.getData();
        if (data == null || !"ledger-entry".equals(data.getScheme())
                || !context.getPackageName().equals(data.getAuthority())) return null;
        String path = data.getPath();
        return path != null && path.matches("/add/[A-Za-z0-9_-]{0,80}") ? path.substring(5) : null;
    }

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        if (this instanceof Frequent) {
            refreshFromHost(context);
        } else {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_quick);
            views.setOnClickPendingIntent(R.id.widget_add, open(context, ""));
            manager.updateAppWidget(ids, views);
        }
    }

    @Override public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager,
                                                    int id, Bundle options) {
        if (this instanceof Frequent) refreshFromHost(context);
    }

    private void refreshFromHost(Context context) {
        Context app = context.getApplicationContext();
        PendingResult result = goAsync();
        worker.execute(() -> {
            try { updateFrequent(app); }
            finally { result.finish(); }
        });
    }

    // Serialize updates and coalesce rapid saves. Never delay or roll back a local write.
    static void refresh(Context context) {
        if (queued.compareAndSet(false, true)) worker.execute(() -> {
            queued.set(false);
            updateFrequent(context);
        });
    }

    private static List<WidgetCategories.Item> loadItems(Context context) {
        // Reading via LedgerSync.load() would clear its restore guard.
        try (LedgerStore reader = new LedgerStore(context)) {
            return WidgetCategories.top(reader.load());
        } catch (RuntimeException unavailable) {
            return Collections.emptyList();
        }
    }

    private static String label(WidgetCategories.Item item) {
        return "in".equals(item.kind) ? "＋" + item.name : item.name;
    }

    private static String description(WidgetCategories.Item item) {
        return "个人账，" + ("in".equals(item.kind) ? "收入" : "支出") + "，"
            + (item.parent.isEmpty() ? "" : item.parent + "，") + item.name;
    }

    private static int glyph(Context context, WidgetCategories.Item item) {
        String name = "glyph_" + item.icon.replace('-', '_');
        int id = context.getResources().getIdentifier(name, "drawable", context.getPackageName());
        return id != 0 ? id : R.drawable.glyph_tag;
    }

    private static void updateFrequent(Context context) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, Frequent.class));
            if (ids.length == 0) return;
            List<WidgetCategories.Item> items = loadItems(context);
            RemoteViews strip = frequent(context, items, false);
            RemoteViews tall = frequent(context, items, true);
            if (Build.VERSION.SDK_INT >= 31) {
                Map<SizeF, RemoteViews> layouts = new LinkedHashMap<>();
                layouts.put(new SizeF(180, 32), strip);
                layouts.put(new SizeF(180, TWO_ROWS), tall);
                manager.updateAppWidget(ids, new RemoteViews(layouts));
            } else {
                for (int id : ids) {
                    Bundle options = manager.getAppWidgetOptions(id);
                    int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
                    manager.updateAppWidget(id, height >= TWO_ROWS ? tall : strip);
                }
            }
        } catch (RuntimeException hostUnavailable) {
            // A disappearing host must not affect the ledger. The next update retries.
        }
    }

    private static RemoteViews frequent(Context context, List<WidgetCategories.Item> items, boolean tall) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_frequent);
        views.setOnClickPendingIntent(R.id.widget_add, open(context, ""));
        views.setViewVisibility(R.id.widget_add_title, tall ? View.VISIBLE : View.GONE);
        views.setViewVisibility(R.id.widget_more, tall ? View.VISIBLE : View.GONE);
        views.setViewVisibility(R.id.widget_cell4, tall ? View.GONE : View.VISIBLE);
        for (int i = 0; i < (tall ? 6 : 4); i++) {
            int pos = tall && i >= 3 ? i + 1 : i;
            if (i >= items.size()) {
                views.setViewVisibility(CELL[pos], View.GONE);
                continue;
            }
            WidgetCategories.Item item = items.get(i);
            views.setViewVisibility(CELL[pos], View.VISIBLE);
            views.setTextViewText(TITLE[pos], label(item));
            views.setImageViewResource(ICON[pos], glyph(context, item));
            views.setContentDescription(CELL[pos], description(item));
            views.setOnClickPendingIntent(CELL[pos], open(context, item.id));
        }
        return views;
    }
}
