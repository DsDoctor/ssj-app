package com.dsdoctor.ledger;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/** Read-only projection of the local ledger for personal quick-entry buttons. */
final class WidgetCategories {
    private WidgetCategories() {}

    static final class Item {
        final String id, name, parent, kind, icon;

        private Item(String id, String name, String parent, String kind, String icon) {
            this.id = id;
            this.name = name;
            this.parent = parent;
            this.kind = kind;
            this.icon = icon;
        }
    }

    private static final int FIXED = 4;
    private static final String CHARGING = "p-out-bolt";
    private static final List<Item> DEFAULTS = Collections.unmodifiableList(Arrays.asList(
        new Item("p-out-bowl-chopsticks-meal", "正餐", "餐饮", "out", "bowl-chopsticks"),
        new Item("p-out-car-parking", "停车", "交通", "out", "parking"),
        new Item("p-out-ticket", "娱乐", "", "out", "ticket"),
        new Item(CHARGING, "充电", "交通", "out", "bolt"),
        new Item("p-out-car-taxi", "打车", "交通", "out", "car"),
        new Item("p-out-shopping-cart-daily", "日用品", "日用穿戴", "out", "spray")
    ));
    private static final List<String> FALLBACK = Arrays.asList(
        DEFAULTS.get(FIXED).id, DEFAULTS.get(FIXED + 1).id, "p-out-bowl-chopsticks-drink",
        "p-out-car-transit", "p-out-bowl-chopsticks-snack"
    );
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,80}");
    private static final Pattern ICON = Pattern.compile("[a-z][a-z0-9-]{0,63}");

    private static final class Category {
        final String id, name, parentId, kind, icon;
        final boolean obsolete;
        int count;
        long latest = Long.MIN_VALUE;

        Category(JSONObject row, boolean oldCatalog) throws JSONException {
            id = text(row, "id");
            name = text(row, "name");
            parentId = row.has("parent") ? text(row, "parent") : "";
            kind = text(row, "kind");
            Object history = oldCatalog ? row.opt("historical") : null;
            // Before the first save after the upgrade the private snapshot
            // still uses the mixed food labels, including renamed defaults.
            obsolete = Boolean.TRUE.equals(history) || (oldCatalog &&
                parentId.equals("p-out-bowl-chopsticks") &&
                Arrays.asList("零食饮料", "食品购物", "甜点饮料").contains(name.trim()));
            Object glyph = row.opt("icon");
            icon = glyph instanceof String && ICON.matcher((String) glyph).matches()
                ? (String) glyph : (kind.equals("in") ? "wallet" : "tag");
            if (!ID.matcher(id).matches() || name.trim().isEmpty() || name.length() > 24
                    || (!kind.equals("out") && !kind.equals("in"))
                    || (history != null && !(history instanceof Boolean))
                    || (obsolete && parentId.isEmpty())
                    || (row.has("parent") && parentId.isEmpty())) throw new JSONException("Invalid category");
        }

        int fallback() {
            if (parentId.isEmpty()) return FALLBACK.size() + 1;
            int index = FALLBACK.indexOf(id);
            return index >= 0 ? index : FALLBACK.size();
        }
    }

    private static String text(JSONObject row, String key) throws JSONException {
        Object value = row.get(key);
        if (!(value instanceof String)) throw new JSONException("Invalid " + key);
        return (String) value;
    }

    private static long number(JSONObject row, String key) throws JSONException {
        Object value = row.get(key);
        if (!(value instanceof Integer || value instanceof Long)) throw new JSONException("Invalid " + key);
        return ((Number) value).longValue();
    }

    private static boolean personal(JSONObject row) throws JSONException {
        String book = text(row, "book");
        if (!book.equals("p") && !book.equals("c")) throw new JSONException("Invalid book");
        return book.equals("p");
    }

    static List<Item> top(String raw) {
        if (raw == null || raw.length() > 8 * 1024 * 1024) return Collections.emptyList();
        // Only a brand-new install lacks a snapshot. Never recreate a deleted default.
        if (raw.isEmpty()) return DEFAULTS;
        try {
            JSONTokener tokener = new JSONTokener(raw);
            JSONObject db = new JSONObject(tokener);
            long version = db.has("categoryVersion") ? number(db, "categoryVersion") : 1;
            if (tokener.nextClean() != 0 || number(db, "schema") != 1 || version < 1 || version > 3)
                return Collections.emptyList();
            boolean oldCatalog = !db.has("catalogRevision") || number(db, "catalogRevision") < 3;
            return rank(db.getJSONArray("categories"), db.getJSONArray("entries"), oldCatalog);
        } catch (JSONException | RuntimeException | StackOverflowError invalid) {
            // JSONTokener recursively parses nested structures. Do not log private snapshots.
            return Collections.emptyList();
        }
    }

    private static List<Item> rank(JSONArray categories, JSONArray entries, boolean oldCatalog) throws JSONException {
        Map<String, Category> byId = new LinkedHashMap<>();
        for (int i = 0; i < categories.length(); i++) {
            JSONObject row = categories.getJSONObject(i);
            if (!personal(row)) continue;
            Category c = new Category(row, oldCatalog);
            if (byId.put(c.id, c) != null) throw new JSONException("Duplicate category");
        }
        for (Category c : byId.values()) {
            if (c.parentId.isEmpty()) continue;
            Category parent = byId.get(c.parentId);
            if (parent == null || !parent.parentId.isEmpty() || !parent.kind.equals(c.kind))
                throw new JSONException("Invalid parent");
        }
        for (int i = 0; i < entries.length(); i++) {
            JSONObject row = entries.getJSONObject(i);
            if (!personal(row)) continue;
            String root = text(row, "category");
            String child = row.has("subcategory") ? text(row, "subcategory") : "";
            Category c = byId.get(child.isEmpty() ? root : child);
            if (c == null || root.isEmpty() || !c.kind.equals(text(row, "kind"))
                    || !c.parentId.equals(child.isEmpty() ? "" : root))
                throw new JSONException("Invalid category reference");
            c.count++;
            c.latest = Math.max(c.latest, number(row, "created"));
        }

        // Before the first launch, do not offer shortcuts that the catalog upgrade removes.
        // Charging keeps its ID under Transport. A used or customized legacy group
        // stays at the top level, including after migration.
        List<Category> fixed = new ArrayList<>(FIXED);
        for (int i = 0; i < FIXED; i++) {
            Item preset = DEFAULTS.get(i);
            Category c = byId.get(preset.id);
            boolean matches = c != null && !c.obsolete && c.kind.equals(preset.kind)
                && (CHARGING.equals(c.id) ? c.parentId.isEmpty() || c.parentId.equals("p-out-car")
                    : c.parentId.isEmpty() == preset.parent.isEmpty());
            fixed.add(matches ? c : null);
        }
        List<Category> candidates = new ArrayList<>();
        for (Category c : byId.values()) {
            if (!c.obsolete && !fixed.contains(c) && (c.count > 0 || c.kind.equals("out"))) candidates.add(c);
        }
        // Stable sort preserves the ledger's category order on exact ties.
        candidates.sort((a, b) -> {
            if (a.count != b.count) return Integer.compare(b.count, a.count);
            if (a.count != 0) return Long.compare(b.latest, a.latest);
            return Integer.compare(a.fallback(), b.fallback());
        });
        List<Item> items = new ArrayList<>(DEFAULTS.size());
        int next = 0;
        for (int i = 0; i < DEFAULTS.size(); i++) {
            Category c = i < FIXED ? fixed.get(i) : null;
            if (c == null) {
                if (next == candidates.size()) continue;
                c = candidates.get(next++);
            }
            String parent = c.parentId.isEmpty() ? "" : byId.get(c.parentId).name;
            items.add(new Item(c.id, c.name, parent, c.kind, c.icon));
        }
        return items;
    }
}
