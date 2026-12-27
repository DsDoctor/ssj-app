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
                .put("cents", 25).put("created", 2).put("channel", "wechat");
            data.getJSONArray("entries").getJSONObject(0).put("refunds", new JSONArray().put(refund));
            String edited = data.toString();
            DeltaQueue.record(db, base, edited, null);
            String sent = DeltaQueue.next(db, "p");
            JSONObject body = new JSONObject(sent);
            check(!body.has("refunds") && !body.getJSONObject("delete").has("refunds"));
            check(body.getJSONArray("entries").getJSONObject(0).getInt("cents") == 75);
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

    private static void legacyChannels() throws Exception {
        try (SQLiteDatabase db = fresh()) {
            JSONObject data = initial();
            JSONObject entry = data.getJSONArray("entries").getJSONObject(0);
            JSONObject refund = new JSONObject().put("id", "back").put("date", "2026-12-19")
                .put("cents", 20).put("created", 2).put("channel", "wechat");
            entry.put("channel", "alipay").put("refunds", new JSONArray().put(refund));
            String legacy = data.toString();
            entry.remove("channel");
            refund.remove("channel");
            String clean = data.toString();
            DeltaQueue.record(db, legacy, clean, null);
            check(DeltaQueue.next(db, "p") == null); // local cleanup alone queues nothing

            DeltaQueue.record(db, "", legacy, null);
            String fresh = DeltaQueue.next(db, "p");
            check(!fresh.contains("channel"));
            // Simulate a request frozen by the previous app and its per-row hashes.
            JSONObject batch = new JSONObject(fresh);
            JSONObject row = batch.getJSONArray("entries").getJSONObject(0);
            check(row.getInt("cents") == 80);
            String old = row.put("channel", "alipay").toString();
            String hash = DeltaQueue.digest(old);
            db.execSQL("UPDATE delta_changes SET payload=?,latest=?,sent=? WHERE id=?",
                new Object[]{old, hash, hash, row.getString("id")});
            String frozen = batch.toString();
            String digest = DeltaQueue.digest(frozen);
            db.execSQL("UPDATE delta_books SET body=?,batch=? WHERE book='p'", new Object[]{frozen,digest});
            check(frozen.equals(DeltaQueue.next(db, "p")));
            check(digest.equals(DeltaQueue.heads(db, true).getString("p")));

            // With no batch frozen, these same rows represent unsent offline edits.
            db.execSQL("UPDATE delta_books SET body=NULL,batch=NULL,rejected=1 WHERE book='p'");
            db.execSQL("UPDATE delta_changes SET sent=NULL,queued_at=123 WHERE book='p'");
            entry.put("cents", 80).remove("refunds");
            DeltaQueue.markLegacy(db, data.toString());
            check(!DeltaQueue.rejected(db, "p"));
            check(fresh.equals(DeltaQueue.next(db, "p")));
            check(oldest(db) == 123);
            try (android.database.Cursor c = db.rawQuery(
                    "SELECT payload,latest,sent FROM delta_changes WHERE type IN (1,2)", null)) {
                check(c.getCount() == 1);
                while (c.moveToNext()) {
                    check(!c.getString(0).contains("channel"));
                    check(DeltaQueue.digest(c.getString(0)).equals(c.getString(1)));
                    check(c.getString(1).equals(c.getString(2)));
                }
            }
            DeltaQueue.finish(db, "p", DeltaQueue.digest(fresh), 5, true);
            check(DeltaQueue.next(db, "p") == null);
        }
    }

    private static JSONObject baseline(String head, int cents) throws Exception {
        JSONArray categories = new JSONArray(), entries = new JSONArray();
        if (head != null) {
            categories.put(category("food", "p", "out")).put(category("salary", "p", "in"));
            if (cents > 0) entries.put(entry("first", cents));
        }
        JSONObject p = new JSONObject().put("book", "p").put("categories", categories).put("entries", entries);
        JSONObject c = new JSONObject().put("book", "c").put("categories", new JSONArray()).put("entries", new JSONArray());
        return new JSONObject().put("books", new JSONArray().put(p).put(c)).put("syncedAt", head == null ? 0 : 456)
            .put("heads", new JSONObject().put("p", head == null ? JSONObject.NULL : head).put("c", JSONObject.NULL));
    }

    private static String oldSnapshot(int returned) throws Exception {
        JSONObject data = initial();
        JSONArray entries = data.getJSONArray("entries");
        if (returned < 0) entries.remove(0); // deleted the original after a full refund
        if (returned > 0) entries.getJSONObject(0).put("refunds", new JSONArray()
            .put(new JSONObject().put("id", "back").put("cents", returned)
                .put("date", "2026-12-19").put("created", 2)));
        return data.toString();
    }

    private static void rejectMalformedLegacy() throws Exception {
        for (int i = 0; i < 13; i++) try (SQLiteDatabase db = fresh()) {
            JSONObject data = new JSONObject(oldSnapshot(100));
            JSONObject e = data.getJSONArray("entries").getJSONObject(0);
            JSONObject r = e.getJSONArray("refunds").getJSONObject(0);
            switch (i) {
                case 0: e.put("book", "c"); break;
                case 1: e.put("kind", "in"); break;
                case 2: e.put("date", "2026-02-29"); break;
                case 3: r.put("date", "2026-12-17"); break;
                case 4: r.put("date", "2026-02-29"); break;
                case 5: r.put("id", "first"); break;
                case 6: data.getJSONArray("entries").put(entry("back", 50)); break;
                case 7: r.put("cents", 50); e.getJSONArray("refunds").put(r); break;
                case 8: r.put("created", -1); break;
                case 9: r.put("cents", 100.5); break;
                case 10: r.put("cents", 101); break;
                case 11: e.put("category", "salary"); break;
                case 12: e.put("subcategory", "missing"); break;
            }
            String head = DeltaQueue.digest("known");
            db.execSQL("UPDATE delta_books SET head=?,rebase_at=123 WHERE book='p'", new Object[]{head});
            try {
                DeltaQueue.reconcile(db, data.toString(), baseline(head, 100));
                throw new AssertionError("invalid legacy refund accepted: " + i);
            } catch (org.json.JSONException expected) {}
            check(DeltaQueue.heads(db, false).getString("p").equals(head));
            try {
                DeltaQueue.next(db, "p");
                throw new AssertionError("invalid migration did not protect queue");
            } catch (IllegalStateException expected) {}
        }
    }

    private static void queuedRefund(int remote, int returned, int expected) throws Exception {
        try (SQLiteDatabase db = fresh()) {
            String head = DeltaQueue.digest("previous");
            String snapshot = oldSnapshot(returned);
            db.execSQL("UPDATE delta_books SET head=? WHERE book='p'", new Object[]{head});
            db.execSQL("INSERT INTO delta_changes(book,type,id,base,payload,latest,queued_at) " +
                "VALUES('p',2,'back','old',?,'new',123)", new Object[]{returned > 0 ? "refund" : ""});
            DeltaQueue.markLegacy(db, snapshot);
            check(!DeltaQueue.reconcile(db, snapshot, baseline(DeltaQueue.digest("conflict"), 50)));
            check(oldest(db) == 123);
            try {
                DeltaQueue.next(db, "p");
                throw new AssertionError("unverified legacy queue was sent");
            } catch (IllegalStateException expectedFailure) {}
            check(DeltaQueue.reconcile(db, snapshot, baseline(head, remote)));
            String sent = DeltaQueue.next(db, "p");
            if (expected < 0) { check(sent == null); return; }
            JSONObject batch = new JSONObject(sent);
            check(head.equals(batch.getString("previous")) && oldest(db) == 123);
            check(!sent.contains("refunds") && batch.getJSONArray("categories").length() == 0);
            JSONArray updates = batch.getJSONArray("entries"), deletes = batch.getJSONObject("delete").getJSONArray("entries");
            if (expected == 0) check(updates.length() == 0 && "first".equals(deletes.getString(0)));
            else check(updates.length() == 1 && deletes.length() == 0 && updates.getJSONObject(0).getInt("cents") == expected);
            DeltaQueue.finish(db, "p", DeltaQueue.digest(sent), 789, true);
            check(DeltaQueue.next(db, "p") == null);
        }
    }

    private static void netUpgrade() throws Exception {
        queuedRefund(100, 30, 70);  // new partial refund
        queuedRefund(100, 100, 0); // new full refund
        queuedRefund(70, 0, 100);  // undo partial refund
        queuedRefund(0, 0, 100);   // undo full refund, recreate original
        queuedRefund(0, 40, 60);   // undo one of multiple refunds
        queuedRefund(0, -1, -1);   // server already removed the original
        String snapshot = oldSnapshot(30);
        String old = "{\"book\":\"p\",\"refunds\":[{}]}";
        String sent = DeltaQueue.digest(old);
        for (int i = 0; i < 3; i++) try (SQLiteDatabase db = fresh()) {
            db.execSQL("UPDATE delta_books SET body=?,batch=? WHERE book='p'", new Object[]{old,sent});
            DeltaQueue.markLegacy(db, snapshot);
            String latest = i == 2 ? oldSnapshot(60) : snapshot;
            check(DeltaQueue.reconcile(db, latest, baseline(i == 0 ? null : sent, 70)));
            String batch = DeltaQueue.next(db, "p");
            if (i == 1) { check(batch == null); continue; } // lost acknowledgement
            JSONObject body = new JSONObject(batch);
            check(body.getJSONArray("entries").getJSONObject(0).getInt("cents") == (i == 0 ? 70 : 40));
            check(i == 0 ? body.isNull("previous") : sent.equals(body.getString("previous")));
            check(body.getJSONArray("categories").length() == (i == 0 ? 2 : 0));
        }
        for (boolean paired : new boolean[]{true,false}) try (SQLiteDatabase db = fresh()) {
            String head = DeltaQueue.digest("old");
            if (paired) db.execSQL("UPDATE delta_books SET head=? WHERE book='p'", new Object[]{head});
            db.execSQL("INSERT INTO delta_changes(book,type,id,base,payload,latest,queued_at) " +
                "VALUES('p',1,'first','old','gross','new',123)");
            JSONObject changed = new JSONObject(snapshot);
            changed.getJSONArray("entries").getJSONObject(0).put("note", "new note");
            String local = changed.toString();
            DeltaQueue.markLegacy(db, local);
            if (paired) check(DeltaQueue.reconcile(db, local, baseline(head, 70)));
            JSONObject batch = new JSONObject(DeltaQueue.next(db, "p"));
            JSONObject row = batch.getJSONArray("entries").getJSONObject(0);
            check(row.getInt("cents") == 70 && row.getString("note").equals("new note"));
            check(batch.getJSONArray("categories").length() == (paired ? 0 : 2));
        }
        try (SQLiteDatabase db = fresh()) {
            JSONObject clean = initial();
            clean.getJSONArray("entries").getJSONObject(0).put("cents", 70);
            DeltaQueue.record(db, snapshot, clean.toString(), null);
            DeltaQueue.record(db, oldSnapshot(100), oldSnapshot(-1), null);
            check(DeltaQueue.next(db, "p") == null); // frontend upgrade alone queues nothing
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
        legacyChannels();
        netUpgrade();
        rejectMalformedLegacy();
        pendingAge();
        System.out.println("OK · 账本隔离、重复请求、修改重排、删除抵消、拒绝后修正、部分恢复、渠道清理、净额升级、排队计时");
    }
}
