package com.dsdoctor.ledger;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/**
 * All changes run inside the same transaction as the snapshot or acknowledgement.
 * For each dirty row keep the acknowledged hash, the latest payload and, only
 * while a request is outstanding, the hash in that request. "" denotes absence
 * (a deletion), NULL sent means the row was not part of the outstanding batch.
 * A second edit can thus replace the payload without changing the retry bytes.
 */
final class DeltaQueue {
    private static final String[] BOOKS = {"p", "c"};
    private static final String[] TYPES = {"categories", "entries", "refunds"};

    private DeltaQueue() {}

    static void create(SQLiteDatabase db) {
        // v1 credentials, revision and confirmation number stay intact. A token
        // for the SQLite snapshot endpoint must never reach the delta endpoint.
        db.execSQL("CREATE TABLE delta_peer (id INTEGER PRIMARY KEY CHECK(id=1)," +
            "server TEXT, gateway TEXT, certificate TEXT, token TEXT, restore_heads TEXT)");
        db.execSQL("INSERT INTO delta_peer VALUES (1,'','','','',NULL)");
        db.execSQL("CREATE TABLE delta_books (book TEXT PRIMARY KEY CHECK(book IN ('p','c'))," +
            "head TEXT, synced INTEGER NOT NULL DEFAULT 0, body TEXT, batch TEXT," +
            "rejected INTEGER NOT NULL DEFAULT 0, CHECK ((batch IS NULL)=(body IS NULL)))");
        db.execSQL("INSERT INTO delta_books(book) VALUES('p'),('c')");
        db.execSQL("CREATE TABLE delta_changes (book TEXT NOT NULL REFERENCES delta_books(book)," +
            "type INTEGER NOT NULL, id TEXT NOT NULL, base TEXT NOT NULL, payload TEXT NOT NULL," +
            "latest TEXT NOT NULL, sent TEXT, PRIMARY KEY(book,type,id)) WITHOUT ROWID");
        addQueueTimes(db);
    }

    // v2 had no enqueue time. Start aging outstanding work at migration, never
    // from an entry's date, edit time, or the last successful household sync.
    static void addQueueTimes(SQLiteDatabase db) {
        db.execSQL("ALTER TABLE delta_changes ADD COLUMN queued_at INTEGER NOT NULL DEFAULT 0");
        db.execSQL("ALTER TABLE delta_changes ADD COLUMN edited_at INTEGER");
        long now = System.currentTimeMillis();
        db.execSQL("UPDATE delta_changes SET queued_at=?,edited_at=CASE WHEN sent<>latest THEN ? END",
            new Object[]{now, now});
    }

    static String digest(String text) {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(64);
            for (byte b : bytes) hex.append(Character.forDigit((b >>> 4) & 15, 16))
                                    .append(Character.forDigit(b & 15, 16));
            return hex.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private static String rowHash(String row) { return row.isEmpty() ? "" : digest(row); }

    // Canonical field order makes comparison independent of local JSON ordering.
    // Never forward visual settings, notification IDs, logs or arbitrary fields.
    private static void optional(JSONObject row, JSONObject from, String key) throws JSONException {
        if (!from.isNull(key) && !from.getString(key).isEmpty()) row.put(key, from.getString(key));
    }

    private static JSONObject money(JSONObject from) throws JSONException {
        JSONObject row = new JSONObject().put("id", from.getString("id"))
            .put("date", from.getString("date")).put("cents", from.getLong("cents"))
            .put("created", from.getLong("created"));
        optional(row, from, "channel");
        return row;
    }

    private static void collect(Map<String,String> rows, String book, int type, JSONObject row,
                                JSONObject seeded) throws JSONException {
        if (!"p".equals(book) && !"c".equals(book)) throw new JSONException("账本无效");
        if (seeded != null && !seeded.isNull(book)) return;
        String key = book + type + row.getString("id");
        if (rows.put(key, row.toString()) != null) throw new JSONException("重复的记录");
    }

    private static Map<String,String> rows(String snapshot, JSONObject seeded) throws JSONException {
        Map<String,String> rows = new HashMap<>();
        if (snapshot.isEmpty()) return rows;
        JSONObject data = new JSONObject(snapshot);
        if (data.getInt("schema") != 1) throw new JSONException("账本版本不兼容");
        JSONArray categories = data.getJSONArray("categories");
        for (int i = 0; i < categories.length(); i++) {
            JSONObject c = categories.getJSONObject(i);
            JSONObject row = new JSONObject().put("id", c.getString("id"))
                .put("kind", c.getString("kind")).put("name", c.getString("name"));
            optional(row, c, "parent");
            collect(rows, c.getString("book"), 0, row, seeded);
        }
        JSONArray entries = data.getJSONArray("entries");
        for (int i = 0; i < entries.length(); i++) {
            JSONObject e = entries.getJSONObject(i);
            String book = e.getString("book");
            JSONObject row = money(e).put("kind", e.getString("kind"))
                .put("category", e.getString("category")).put("note", e.getString("note"))
                .put("updated", e.getLong("updated"));
            optional(row, e, "subcategory");
            collect(rows, book, 1, row, seeded);
            if (!e.has("refunds")) continue;
            JSONArray refunds = e.getJSONArray("refunds");
            for (int j = 0; j < refunds.length(); j++) {
                JSONObject refund = money(refunds.getJSONObject(j)).put("entry", e.getString("id"));
                collect(rows, book, 2, refund, seeded);
            }
        }
        return rows;
    }

    // The WebView still saves a complete local snapshot. Compare both projections
    // by stable ID, including category transfers that do not touch updated.
    static void record(SQLiteDatabase db, String previous, String snapshot, JSONObject seeded) {
        try {
            Map<String,String> before = rows(previous, null);
            Map<String,String> after = rows(snapshot, seeded);
            long now = System.currentTimeMillis();
            // Keep the first change after a frozen request separately. When its
            // receipt arrives, that later edit becomes the oldest pending work.
            try (SQLiteStatement update = db.compileStatement("UPDATE delta_changes SET payload=?,latest=?," +
                       "edited_at=CASE WHEN sent IS NULL OR sent=?2 THEN NULL ELSE COALESCE(edited_at,?) END " +
                       "WHERE book=? AND type=? AND id=?");
                 SQLiteStatement insert = db.compileStatement("INSERT INTO delta_changes" +
                       "(payload,latest,queued_at,book,type,id,base) VALUES(?,?,?,?,?,?,?)")) {
                int touched = 0;
                for (Map.Entry<String,String> row : after.entrySet()) {
                    String old = before.remove(row.getKey());
                    if (row.getValue().equals(old)) continue;
                    touched |= change(insert, update, row.getKey(), old == null ? "" : old, row.getValue(), now);
                }
                for (Map.Entry<String,String> row : before.entrySet()) {
                    touched |= change(insert, update, row.getKey(), row.getValue(), "", now);
                }
                for (int i = 0; i < BOOKS.length; i++) {
                    if ((touched & (1 << i)) == 0) continue;
                    db.execSQL("DELETE FROM delta_changes WHERE book=? AND sent IS NULL AND base=latest",
                        new Object[]{BOOKS[i]});
                    db.execSQL("UPDATE delta_books SET rejected=0 WHERE book=?", new Object[]{BOOKS[i]});
                }
            }
        } catch (JSONException e) {
            throw new IllegalArgumentException("无法读取账本变更");
        }
    }

    private static int change(SQLiteStatement insert, SQLiteStatement update,
                              String key, String before, String after, long now) {
        String book = key.substring(0, 1);
        String id = key.substring(2);
        String hash = rowHash(after);
        for (SQLiteStatement sql : new SQLiteStatement[]{update, insert}) {
            sql.bindString(1, after);
            sql.bindString(2, hash);
            sql.bindLong(3, now);
            sql.bindString(4, book);
            sql.bindLong(5, key.charAt(1) - '0');
            sql.bindString(6, id);
            if (sql == update) {
                if (sql.executeUpdateDelete() == 1) break;
            } else {
                sql.bindString(7, rowHash(before));
                sql.execute();
            }
        }
        return book.equals("p") ? 1 : 2;
    }

    static JSONObject heads(SQLiteDatabase db, boolean inflight) throws JSONException {
        JSONObject heads = new JSONObject();
        try (Cursor c = db.rawQuery("SELECT book,head,batch FROM delta_books", null)) {
            int column = inflight ? 2 : 1;
            while (c.moveToNext())
                heads.put(c.getString(0), c.isNull(column) ? JSONObject.NULL : c.getString(column));
        }
        if (heads.length() != 2) throw new IllegalStateException("同步状态不完整");
        return heads;
    }

    private static String head(JSONObject heads, String book) throws JSONException {
        Object value = heads.get(book);
        if (value == JSONObject.NULL) return null;
        if (!(value instanceof String) || !((String)value).matches("[0-9a-f]{64}"))
            throw new JSONException("同步标识无效");
        return (String)value;
    }

    static void pair(SQLiteDatabase db, boolean empty, String server, String gateway,
                     String certificate, String token, JSONObject remote) throws JSONException {
        JSONObject known = heads(db, false), inflight = heads(db, true);
        boolean restore = false;
        for (String book : BOOKS) {
            String value = head(remote, book);
            if (empty) {
                restore |= value != null;
            } else if (!Objects.equals(value, head(known, book)) &&
                       (value == null || !value.equals(head(inflight, book)))) {
                throw new IllegalStateException("两端账本不同，无法自动覆盖");
            }
        }
        // An in-flight head may already be committed. Replay the identical body
        // after pairing to obtain its original timestamp and acknowledge normally.
        db.execSQL("UPDATE delta_peer SET server=?,gateway=?,certificate=?,token=?,restore_heads=? WHERE id=1",
            new Object[]{server, gateway, certificate, token, restore ? remote.toString() : null});
    }

    static boolean restore(SQLiteDatabase db, String snapshot, JSONObject remote, long syncedAt)
            throws JSONException {
        if (syncedAt <= 0 || snapshot.isEmpty()) return false;
        String raw;
        try (Cursor c = db.rawQuery("SELECT restore_heads FROM delta_peer WHERE id=1", null)) {
            if (!c.moveToFirst() || c.isNull(0)) return false;
            raw = c.getString(0);
        }
        JSONObject expected = new JSONObject(raw);
        for (String book : BOOKS) {
            if (!Objects.equals(head(expected, book), head(remote, book))) return false;
        }
        for (String book : BOOKS) {
            String value = head(remote, book);
            if (value != null) db.execSQL("UPDATE delta_books SET head=?,synced=? WHERE book=?",
                    new Object[]{value, syncedAt, book});
        }
        // If the previous phone stopped after only one initial upload, enqueue
        // the new phone's built-in categories only for the never-synced book.
        if (remote.isNull("p") || remote.isNull("c")) record(db, "", snapshot, remote);
        db.execSQL("UPDATE delta_peer SET restore_heads=NULL WHERE id=1");
        return true;
    }

    static boolean rejected(SQLiteDatabase db, String book) {
        try (Cursor c = db.rawQuery("SELECT rejected FROM delta_books WHERE book=?", new String[]{book})) {
            if (!c.moveToFirst()) throw new IllegalArgumentException("账本无效");
            return c.getInt(0) != 0;
        }
    }

    static String next(SQLiteDatabase db, String book) throws JSONException {
        if (rejected(db, book)) throw new IllegalStateException("请先修正账本数据");
        // Avoid CursorWindow's per-row limit when retrying a large first upload.
        try (SQLiteStatement s = db.compileStatement("SELECT body FROM delta_books WHERE book=?")) {
            s.bindString(1, book);
            String frozen = s.simpleQueryForString();
            if (frozen != null) return frozen;
        }
        JSONObject body = new JSONObject().put("book", book).put("previous", heads(db, false).get(book));
        JSONObject deletes = new JSONObject();
        for (String type : TYPES) {
            body.put(type, new JSONArray());
            deletes.put(type, new JSONArray());
        }
        try (Cursor c = db.rawQuery("SELECT type,id,payload FROM delta_changes WHERE book=? ORDER BY type,id",
                new String[]{book})) {
            if (!c.moveToFirst()) return null;
            do {
                String type = TYPES[c.getInt(0)];
                String payload = c.getString(2);
                if (payload.isEmpty()) deletes.getJSONArray(type).put(c.getString(1));
                else body.getJSONArray(type).put(new JSONObject(payload));
            } while (c.moveToNext());
        }
        String text = body.put("delete", deletes).toString();
        db.execSQL("UPDATE delta_books SET body=?,batch=? WHERE book=?", new Object[]{text, digest(text), book});
        db.execSQL("UPDATE delta_changes SET sent=latest WHERE book=?", new Object[]{book});
        return text;
    }

    static void finish(SQLiteDatabase db, String book, String batch, long syncedAt, boolean accepted) {
        String[] args = {book};
        try (Cursor c = db.rawQuery("SELECT batch FROM delta_books WHERE book=?", args)) {
            if (!c.moveToFirst() || batch == null || !batch.equals(c.getString(0)))
                throw new IllegalStateException("同步回执不匹配");
        }
        if (accepted) {
            if (syncedAt <= 0) throw new IllegalArgumentException("同步时间无效");
            db.execSQL("UPDATE delta_books SET body=NULL,batch=NULL,head=?,synced=? WHERE book=?",
                new Object[]{batch, syncedAt, book});
            db.execSQL("DELETE FROM delta_changes WHERE book=? AND sent=latest", args);
            db.execSQL("UPDATE delta_changes SET base=sent,sent=NULL," +
                "queued_at=COALESCE(edited_at,queued_at),edited_at=NULL WHERE book=? AND sent IS NOT NULL", args);
        } else {
            // Only an explicit validation rejection authorizes discarding the
            // frozen body. If edits arrived meanwhile, retry their merged result.
            db.execSQL("UPDATE delta_books SET body=NULL,batch=NULL,rejected=NOT EXISTS(" +
                "SELECT 1 FROM delta_changes WHERE book=? AND (sent IS NULL OR sent<>latest)) WHERE book=?",
                new Object[]{book, book});
            db.execSQL("DELETE FROM delta_changes WHERE book=? AND base=latest", args);
            db.execSQL("UPDATE delta_changes SET sent=NULL,edited_at=NULL WHERE book=?", args);
        }
    }
}
