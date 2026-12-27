package com.dsdoctor.ledger;

import android.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONObject;

/** app_process test entry point. Only in-memory SQLite databases; no app files or network. */
public final class DeltaQueueProbe {
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    private static JSONObject entry(String id, int cents) throws Exception {
        return new JSONObject().put("id", id).put("book", "p").put("kind", "out")
            .put("category", "food").put("subcategory", "").put("date", "2026-12-18")
            .put("note", "早餐🍊").put("cents", cents).put("created", 1L).put("updated", 1L)
            .put("paymentId", "PRIVATE");
    }

    private static JSONObject category(String id, String book, String kind) throws Exception {
        return new JSONObject().put("id", id).put("book", book).put("kind", kind)
            .put("name", id).put("icon", "PRIVATE").put("pinned", false);
    }

    private static JSONObject initial() throws Exception {
        return new JSONObject().put("schema", 1).put("categories", new JSONArray()
            .put(category("food", "p", "out")).put(category("salary", "p", "in"))
            .put(category("purchase", "c", "out")).put(category("sales", "c", "in")))
            .put("entries", new JSONArray().put(entry("first", 100)));
    }

    private static SQLiteDatabase fresh() {
        SQLiteDatabase db = SQLiteDatabase.create(null);
        db.setForeignKeyConstraintsEnabled(true);
        DeltaQueue.create(db);
        return db;
    }

    private static void retry() throws Exception {
        try (SQLiteDatabase db = fresh()) {
            JSONObject data = initial();
            String base = data.toString();
            DeltaQueue.record(db, "", base, null);
            String p = DeltaQueue.next(db, "p");
            String c = DeltaQueue.next(db, "c");
            check(!p.contains("PRIVATE") && !p.contains("subcategory") && !c.contains("first"));
            check(new JSONObject(c).getJSONArray("categories").length() == 2);
            DeltaQueue.finish(db, "c", DeltaQueue.digest(c), 1, true);
            check(DeltaQueue.next(db, "c") == null);
            data.getJSONArray("entries").getJSONObject(0).put("cents", 200);
            data.getJSONArray("entries").put(entry("second", 300));
            String edited = data.toString();
            DeltaQueue.record(db, base, edited, null);
            check(p.equals(DeltaQueue.next(db, "p")));
            String digest = DeltaQueue.digest(p);
            JSONObject remote = DeltaQueue.heads(db, false).put("p", digest);
            DeltaQueue.pair(db, false, "host", "gateway", "cert", "token", remote);
            check(digest.equals(DeltaQueue.heads(db, true).get("p")));
            try {
                DeltaQueue.finish(db, "p", DeltaQueue.digest(c), 2, true);
                throw new AssertionError("wrong acknowledgement accepted");
            } catch (IllegalStateException expected) {}
            DeltaQueue.finish(db, "p", digest, 2, true);
            JSONObject changed = new JSONObject(DeltaQueue.next(db, "p"));
            check(changed.getString("previous").equals(digest));
            check(changed.getJSONArray("categories").length() == 0);
            check(changed.getJSONArray("entries").length() == 2);
            String batch = DeltaQueue.next(db, "p");
            DeltaQueue.record(db, edited, base, null);
            DeltaQueue.finish(db, "p", DeltaQueue.digest(batch), 3, true);
            String reverted = DeltaQueue.next(db, "p");
            JSONObject reversal = new JSONObject(reverted);
            check(reversal.getJSONArray("entries").getJSONObject(0).getInt("cents") == 100);
            check("second".equals(reversal.getJSONObject("delete").getJSONArray("entries").get(0)));
            DeltaQueue.finish(db, "p", DeltaQueue.digest(reverted), 4, true);
            DeltaQueue.record(db, base, edited, null);
            DeltaQueue.record(db, edited, base, null);
            DeltaQueue.record(db, base, base.replace("PRIVATE", "LOCAL"), null);
            check(DeltaQueue.next(db, "p") == null);
            try {
                DeltaQueue.pair(db, false, "host", "gateway", "cert", "token", remote);
                throw new AssertionError("stale head accepted");
            } catch (IllegalStateException expected) {}
        }
    }

    private static void restoreAndReject() throws Exception {
        try (SQLiteDatabase db = fresh()) {
            JSONObject heads = DeltaQueue.heads(db, false).put("p", DeltaQueue.digest("committed"));
            DeltaQueue.pair(db, true, "host", "gateway", "cert", "token", heads);
            JSONObject data = initial();
            String base = data.toString();
            check(!DeltaQueue.restore(db, base, DeltaQueue.heads(db, false), 5));
            check(DeltaQueue.restore(db, base, heads, 5));
            check(DeltaQueue.next(db, "p") == null);
            check(new JSONObject(DeltaQueue.next(db, "c")).getJSONArray("entries").length() == 0);
            JSONObject refund = new JSONObject().put("id", "refund").put("date", "2026-12-19")
                .put("cents", 100).put("created", 2).put("channel", "wechat");
            data.getJSONArray("entries").getJSONObject(0).put("refunds", new JSONArray().put(refund));
            String edited = data.toString();
            DeltaQueue.record(db, base, edited, null);
            String sent = DeltaQueue.next(db, "p");
            JSONObject body = new JSONObject(sent);
            check(body.getJSONArray("entries").length() == 0);
            check("first".equals(body.getJSONArray("refunds").getJSONObject(0).getString("entry")));
            DeltaQueue.finish(db, "p", DeltaQueue.digest(sent), 0, false);
            check(DeltaQueue.rejected(db, "p"));
            try {
                DeltaQueue.next(db, "p");
                throw new AssertionError("rejected data resubmitted");
            } catch (IllegalStateException expected) {}
            refund.put("cents", 50);
            String corrected = data.toString();
            DeltaQueue.record(db, edited, corrected, null);
            check(!DeltaQueue.rejected(db, "p"));
            String retry = DeltaQueue.next(db, "p");
            check(!sent.equals(retry));
            DeltaQueue.record(db, corrected, base, null);
            DeltaQueue.finish(db, "p", DeltaQueue.digest(retry), 0, false);
            check(DeltaQueue.next(db, "p") == null);
        }
    }

    private static long oldest(SQLiteDatabase db) {
        try (android.database.sqlite.SQLiteStatement query = db.compileStatement(
                "SELECT COALESCE(MIN(queued_at),0) FROM delta_changes")) {
            return query.simpleQueryForLong();
        }
    }

    private static void pendingAge() throws Exception {
        try (SQLiteDatabase db = fresh()) {
            JSONObject data = initial();
            String base = data.toString();
            DeltaQueue.record(db, "", base, null);
            check(oldest(db) > 0);
            for (String book : new String[]{"p","c"}) {
                DeltaQueue.finish(db, book, DeltaQueue.digest(DeltaQueue.next(db, book)), 1, true);
            }
            check(oldest(db) == 0);
            data.getJSONArray("entries").getJSONObject(0).put("cents", 200);
            String edited = data.toString();
            DeltaQueue.record(db, base, edited, null);
            db.execSQL("UPDATE delta_changes SET queued_at=123");
            data.getJSONArray("entries").getJSONObject(0).put("cents", 300);
            String updated = data.toString();
            DeltaQueue.record(db, edited, updated, null);
            check(oldest(db) == 123); // edits of a queued row keep its first enqueue time
            String batch = DeltaQueue.next(db, "p");
            long beforeEdit = System.currentTimeMillis();
            DeltaQueue.record(db, updated, edited, null);
            check(oldest(db) == 123 && DeltaQueue.next(db, "p").equals(batch));
            DeltaQueue.finish(db, "p", DeltaQueue.digest(batch), 2, true);
            check(oldest(db) >= beforeEdit); // only the later edit remains
            DeltaQueue.record(db, edited, updated, null);
            check(oldest(db) == 0); // undone changes leave no warning
        }
        try (SQLiteDatabase db = SQLiteDatabase.create(null)) {
            db.execSQL("CREATE TABLE delta_changes (book TEXT, type INTEGER, id TEXT, base TEXT," +
                "payload TEXT, latest TEXT, sent TEXT, PRIMARY KEY(book,type,id)) WITHOUT ROWID");
            db.execSQL("INSERT INTO delta_changes VALUES('p',1,'first','','new','new','old')");
            long start = System.currentTimeMillis();
            DeltaQueue.addQueueTimes(db);
            check(oldest(db) >= start);
            try (android.database.sqlite.SQLiteStatement query = db.compileStatement(
                    "SELECT count(*) FROM delta_changes WHERE payload='new' AND sent='old' AND edited_at=queued_at")) {
                check(query.simpleQueryForLong() == 1);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        retry();
        restoreAndReject();
        pendingAge();
        System.out.println("OK · 账本隔离、重复请求、修改重排、删除抵消、拒绝后修正、部分恢复、排队计时及升级");
    }
}
