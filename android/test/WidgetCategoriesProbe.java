package com.dsdoctor.ledger;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import org.json.JSONArray;
import org.json.JSONObject;

/** JVM adapter for widget.test.js. Only synthetic snapshots are passed over stdin. */
public final class WidgetCategoriesProbe {
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        JSONArray snapshots = new JSONArray(input.readLine());
        JSONArray results = new JSONArray();
        for (int i = 0; i < snapshots.length(); i++) {
            String raw = snapshots.isNull(i) ? null : snapshots.getString(i);
            JSONArray buttons = new JSONArray();
            for (WidgetCategories.Item c : WidgetCategories.top(raw)) {
                buttons.put(new JSONObject().put("id", c.id).put("name", c.name)
                    .put("parent", c.parent).put("kind", c.kind).put("icon", c.icon));
            }
            results.put(buttons);
        }
        System.out.println(results);
    }
}
