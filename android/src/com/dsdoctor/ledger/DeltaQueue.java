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
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * All changes run inside the same transaction as the snapshot or acknowledgement.
 * For each dirty row keep the acknowledged hash, the latest payload and, only
 * while a request is outstanding, the hash in that request. "" denotes absence
 * (a deletion), NULL sent means the row was not part of the outstanding batch.
 * A second edit can thus replace the payload without changing the retry bytes.
 */
final class DeltaQueue {
    private static final String[] BOOKS = {"p", "c"};
    private static final String[] TYPES = {"categories", "entries"};
    private static final Pattern ID = Pattern.compile("[a-zA-Z0-9_-]{1,80}");

    private DeltaQueue() {}

    static void create(SQLiteDatabase db) {
        // v1 credentials, revision and confirmation number stay intact. A token
        // for the SQLite snapshot endpoint must never reach the delta endpoint.
        db.execSQL("CREATE TABLE delta_peer (id INTEGER PRIMARY KEY CHECK(id=1)," +
            "server TEXT, gateway TEXT, certificate TEXT, token TEXT, restore_heads TEXT)");
        db.execSQL("INSERT INTO delta_peer VALUES (1,'','','','',NULL)");
        db.execSQL("CREATE TABLE delta_books (book TEXT PRIMARY KEY CHECK(book IN ('p','c'))," +
            "head TEXT, synced INTEGER NOT NULL DEFAULT 0, body TEXT, batch TEXT, rebase_at INTEGER," +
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

    // A deleted refund only stores its own ID. A legacy frozen batch could
    // already have committed. Neither can be safely converted from the queue
    // alone. Ordinary pending edits keep their queue and need no download.
    static void markLegacy(SQLiteDatabase db, String snapshot) throws JSONException {
        // A newer server rejects the old wire format with 422, even when its
        // refund arrays were empty. Allow one retry using the new format.
        db.execSQL("UPDATE delta_books SET rejected=0 WHERE rejected=1");
        HashSet<String> affected = new HashSet<>(), dirty = new HashSet<>();
        try (Cursor c = db.rawQuery("SELECT book,type,id FROM delta_changes WHERE type IN (1,2)", null)) {
            while (c.moveToNext()) {
                if (c.getInt(1) == 2) affected.add(c.getString(0));
                else dirty.add(c.getString(0) + c.getString(2));
            }
        }
        // Editing the note on an already-refunded entry changed only the
        // original row. Its old queued amount still includes refunded money.
        if (!dirty.isEmpty() && !snapshot.isEmpty()) {
            JSONArray entries = new JSONObject(snapshot).getJSONArray("entries");
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.getJSONObject(i);
                if (e.has("refunds") && dirty.contains(e.getString("book") + e.getString("id")))
                    affected.add(e.getString("book"));
            }
        }
        JSONObject known = heads(db, false), pending = heads(db, true);
        for (String book : BOOKS) {
            if (!affected.contains(book) && pending.isNull(book)) continue;
            db.execSQL("UPDATE delta_books SET rebase_at=COALESCE(" +
                "(SELECT MIN(queued_at) FROM delta_changes WHERE book=?),?) WHERE book=?",
                new Object[]{book, System.currentTimeMillis(), book});
            // Never sent a batch for this book. Its baseline is known to be empty,
            // even if the user has not paired a phone yet.
            if (known.isNull(book) && pending.isNull(book))
                rebuild(db, snapshot, book, null, null, 0);
        }
    }

    // Called in a single SQLite transaction with the latest local snapshot.
    // The GET is only a comparison baseline, never a restore of local data.
    static boolean reconcile(SQLiteDatabase db, String snapshot, JSONObject response) throws JSONException {
        JSONObject remote = response.getJSONObject("heads");
        JSONObject known = heads(db, false), pending = heads(db, true);
        JSONArray books = response.getJSONArray("books");
        long stamp = response.getLong("syncedAt");
        if (books.length() != BOOKS.length || stamp < 0) throw new JSONException("账本不完整");
        Map<String,JSONObject> data = new HashMap<>();
        for (int i = 0; i < books.length(); i++) {
            JSONObject item = books.getJSONObject(i);
            String book = item.getString("book");
            if (item.has("refunds") || data.put(book, item) != null) throw new JSONException("账本格式不兼容");
        }
        for (String book : BOOKS) {
            String value = head(remote, book);
            if (!Objects.equals(value, head(known, book)) &&
                    (value == null || !value.equals(head(pending, book)))) return false;
            JSONObject item = data.get(book);
            if (item == null) throw new JSONException("缺少服务器账本");
            int categories = item.getJSONArray("categories").length();
            int entries = item.getJSONArray("entries").length();
            if (value == null ? categories != 0 || entries != 0 : stamp == 0 || categories < 2)
                throw new JSONException("服务器账本不完整");
        }
        for (String book : BOOKS)
            rebuild(db, snapshot, book, data.get(book), head(remote, book), stamp);
        return true;
    }

    private static void rebuild(SQLiteDatabase db, String snapshot, String book, JSONObject data,
                                String remote, long stamp) throws JSONException {
        long queuedAt;
        try (Cursor c = db.rawQuery("SELECT rebase_at FROM delta_books WHERE book=?", new String[]{book})) {
            if (!c.moveToFirst() || c.isNull(0)) return;
            queuedAt = c.getLong(0);
        }
        if (snapshot.isEmpty()) throw new JSONException("原账本不可用");
        JSONObject skip = new JSONObject();
        for (String other : BOOKS) if (!other.equals(book)) skip.put(other, true);
        Map<String,String> before = new HashMap<>();
        if (data != null) collectBook(before, data, book, null);
        Map<String,String> after = rows(snapshot, skip);
        if (after.isEmpty()) throw new JSONException("原账本为空");
        db.execSQL("DELETE FROM delta_changes WHERE book=?", new Object[]{book});
        db.execSQL("UPDATE delta_books SET synced=CASE WHEN batch=? THEN ? ELSE synced END," +
            "head=?,body=NULL,batch=NULL,rejected=0,rebase_at=NULL WHERE book=?",
            new Object[]{remote, stamp, remote, book});
        diff(db, before, after, queuedAt);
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

    // A background job can run before the first WebView launch after upgrade.
    // Project the same net amount as the JS migration without changing the snapshot.
    private static long amount(JSONObject row) throws JSONException {
        Object value = row.get("cents");
        if (!(value instanceof Integer || value instanceof Long)) throw new JSONException("金额格式无效");
        long cents = ((Number)value).longValue();
        if (cents <= 0 || cents > 9999999999999L) throw new JSONException("金额无效");
        return cents;
    }

    private static void checkId(JSONObject row, HashSet<String> ids) throws JSONException {
        Object id = row.get("id");
        if (!(id instanceof String) || !ID.matcher((String)id).matches() || !ids.add((String)id))
            throw new JSONException("记录标识无效或重复");
    }

    private static LocalDate legacyDay(JSONObject row) throws JSONException {
        String day = row.getString("date");
        try {
            LocalDate date = LocalDate.parse(day);
            if (day.length() == 10 && date.getYear() >= 1900 && date.getYear() <= 2199) return date;
        } catch (DateTimeParseException invalid) { /* fail closed below */ }
        throw new JSONException("旧记录日期无效");
    }

    private static void checkTime(JSONObject row, String field) throws JSONException {
        Object time = row.get(field);
        if (!(time instanceof Integer || time instanceof Long) || ((Number)time).longValue() < 0 ||
                ((Number)time).longValue() > 9007199254740991L) throw new JSONException("记录时间无效");
    }

    // Validate the original and every refund BEFORE dropping even a fully
    // refunded row. Entry IDs and refund IDs share a namespace across books.
    private static long legacyNet(JSONObject entry, Map<String,JSONObject> categories, HashSet<String> ids)
            throws JSONException {
        JSONObject root = categories.get(entry.getString("category"));
        if (!"p".equals(entry.get("book")) || !"out".equals(entry.get("kind")) ||
                root == null || root.has("parent") || !"p".equals(root.get("book")) ||
                !"out".equals(root.get("kind")) || !(entry.get("note") instanceof String) ||
                entry.getString("note").length() > 256) throw new JSONException("旧退款原支出无效");
        if (entry.has("subcategory") && !"".equals(entry.get("subcategory"))) {
            JSONObject child = categories.get(entry.get("subcategory"));
            if (child == null || !root.get("id").equals(child.get("parent")) ||
                !"p".equals(child.get("book")) || !"out".equals(child.get("kind")))
                throw new JSONException("旧退款原支出分类无效");
        }
        checkTime(entry, "created");
        checkTime(entry, "updated");
        LocalDate day = legacyDay(entry);
        long cents = amount(entry);
        JSONArray refunds = entry.getJSONArray("refunds");
        for (int i = 0; i < refunds.length(); i++) {
            JSONObject refund = refunds.getJSONObject(i);
            checkId(refund, ids);
            checkTime(refund, "created");
            long returned = amount(refund);
            if (returned > cents || legacyDay(refund).isBefore(day)) throw new JSONException("旧退款无效");
            cents -= returned;
        }
        return cents;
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
        collectBook(rows, data, null, seeded);
        return rows;
    }

    private static void collectBook(Map<String,String> rows, JSONObject data, String remoteBook,
                                    JSONObject seeded) throws JSONException {
        JSONArray categories = data.getJSONArray("categories");
        for (int i = 0; i < categories.length(); i++) {
            JSONObject c = categories.getJSONObject(i);
            JSONObject row = new JSONObject().put("id", c.getString("id"))
                .put("kind", c.getString("kind")).put("name", c.getString("name"));
            optional(row, c, "parent");
            collect(rows, remoteBook == null ? c.getString("book") : remoteBook, 0, row, seeded);
        }
        JSONArray entries = data.getJSONArray("entries");
        HashSet<String> ids = new HashSet<>();
        Map<String,JSONObject> legacyCategories = null;
        for (int i = 0; i < entries.length(); i++) {
            JSONObject e = entries.getJSONObject(i);
            checkId(e, ids);
            String book = remoteBook == null ? e.getString("book") : remoteBook;
            long cents;
            if (e.has("refunds")) {
                if (remoteBook != null) throw new JSONException("请升级家庭同步服务");
                if (legacyCategories == null) {
                    legacyCategories = new HashMap<>();
                    for (int j = 0; j < categories.length(); j++) {
                        JSONObject c = categories.getJSONObject(j);
                        if (legacyCategories.put(c.getString("id"), c) != null) throw new JSONException("分类重复");
                    }
                }
                cents = legacyNet(e, legacyCategories, ids);
            } else cents = amount(e);
            if (cents == 0) continue;
            JSONObject row = new JSONObject().put("id", e.getString("id"))
                .put("date", e.getString("date")).put("cents", cents)
                .put("created", e.getLong("created")).put("kind", e.getString("kind"))
                .put("category", e.getString("category")).put("note", e.getString("note"))
                .put("updated", e.getLong("updated"));
            optional(row, e, "subcategory");
            collect(rows, book, 1, row, seeded);
        }
    }

    // The WebView still saves a complete local snapshot. Compare both projections
    // by stable ID, including category transfers that do not touch updated.
    static void record(SQLiteDatabase db, String previous, String snapshot, JSONObject seeded) {
        try {
            diff(db, rows(previous, null), rows(snapshot, seeded), System.currentTimeMillis());
        } catch (JSONException e) {
            throw new IllegalArgumentException("无法读取账本变更");
        }
    }

    private static void diff(SQLiteDatabase db, Map<String,String> before, Map<String,String> after, long now) {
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
        try (Cursor c = db.rawQuery("SELECT rebase_at FROM delta_books WHERE book=?", new String[]{book})) {
            if (c.moveToFirst() && !c.isNull(0)) throw new IllegalStateException("请先核对原账本");
        }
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
        // A pre-upgrade offline edit can still have a channel in its queued
        // payload. Normalize only unsent rows. Frozen retries returned above
        // must keep their exact bytes until the old receipt is resolved.
        ArrayList<Object[]> cleaned = new ArrayList<>();
        try (Cursor c = db.rawQuery("SELECT type,id,payload FROM delta_changes WHERE book=? ORDER BY type,id",
                new String[]{book})) {
            if (!c.moveToFirst()) return null;
            do {
                String type = TYPES[c.getInt(0)];
                String payload = c.getString(2);
                if (payload.isEmpty()) deletes.getJSONArray(type).put(c.getString(1));
                else {
                    JSONObject row = new JSONObject(payload);
                    if (row.remove("channel") != null) {
                        String clean = row.toString();
                        cleaned.add(new Object[]{clean, digest(clean), book, c.getInt(0), c.getString(1)});
                    }
                    body.getJSONArray(type).put(row);
                }
            } while (c.moveToNext());
        }
        for (Object[] args : cleaned)
            db.execSQL("UPDATE delta_changes SET payload=?,latest=? WHERE book=? AND type=? AND id=?", args);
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
