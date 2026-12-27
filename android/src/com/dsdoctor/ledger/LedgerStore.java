package com.dsdoctor.ledger;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteDatabaseCorruptException;
import android.database.sqlite.SQLiteStatement;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One private ledger row. The local notification inbox is never part of its snapshot. */
final class LedgerStore extends SQLiteOpenHelper {
    LedgerStore(Context context) {
        super(context, "ledger.db", null, 4, db -> {
            // The system default handler deletes corrupted databases. Preserve the original.
            throw new SQLiteDatabaseCorruptException("账本数据库损坏");
        });
    }

    @Override public void onConfigure(SQLiteDatabase db) {
        db.execSQL("PRAGMA synchronous=FULL");
        db.setForeignKeyConstraintsEnabled(true);
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK(id=1), "
            + "snapshot TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0, "
            + "remote INTEGER NOT NULL DEFAULT 0, synced INTEGER NOT NULL DEFAULT 0, "
            + "server TEXT NOT NULL DEFAULT '', gateway TEXT NOT NULL DEFAULT '', "
            + "certificate TEXT NOT NULL DEFAULT '', token TEXT NOT NULL DEFAULT '')");
        db.execSQL("INSERT INTO ledger(id) VALUES(1)");
        DeltaQueue.create(db);
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (newVersion != 4 || oldVersion < 1 || oldVersion > 3) throw new IllegalStateException("账本版本不兼容");
        // SQLiteOpenHelper wraps the whole upgrade in a transaction. No existing
        // ledger, credential or payment row is rewritten during migration.
        if (oldVersion == 1) {
            DeltaQueue.create(db);
            DeltaQueue.record(db, "", load(db), null);
        } else {
            if (oldVersion == 2) DeltaQueue.addQueueTimes(db);
            db.execSQL("ALTER TABLE delta_books ADD COLUMN rebase_at INTEGER");
            try { DeltaQueue.markLegacy(db, load(db)); }
            catch (JSONException e) { throw new IllegalStateException("无法核对旧版变更", e); }
        }
    }

    static final class State {
        final long revision, synced, pendingSince;
        final String server, gateway, certificate, token;
        final boolean rejected, ready, needsRebase;
        private final boolean restore, pending;
        State(Cursor c) {
            revision = c.getLong(0);
            synced = c.getLong(1);
            server = c.getString(2);
            gateway = c.getString(3);
            certificate = c.getString(4);
            token = c.getString(5);
            restore = c.getInt(6) != 0;
            needsRebase = !c.isNull(10);
            pending = !c.isNull(7) || needsRebase;
            long queued = c.isNull(7) ? 0 : c.getLong(7);
            pendingSince = needsRebase && (queued == 0 || c.getLong(10) < queued) ? c.getLong(10) : queued;
            rejected = c.getInt(8) != 0;
            ready = needsRebase || c.getInt(9) != 0;
        }
        boolean paired() { return !token.isEmpty(); }
        boolean needsRestore() { return restore; }
        boolean pending() { return pending; }
    }

    synchronized State state() {
        try (Cursor c = getReadableDatabase().rawQuery(
            "SELECT l.revision,(SELECT MAX(synced) FROM delta_books),p.server,p.gateway,p.certificate,p.token," +
            "p.restore_heads IS NOT NULL,(SELECT MIN(queued_at) FROM delta_changes),EXISTS(SELECT 1 FROM delta_books WHERE rejected=1) " +
            ",EXISTS(SELECT 1 FROM delta_books b WHERE rejected=0 AND EXISTS " +
            "(SELECT 1 FROM delta_changes d WHERE d.book=b.book)),(SELECT MIN(rebase_at) FROM delta_books) " +
            "FROM ledger l JOIN delta_peer p USING(id) WHERE l.id=1", null)) {
            if (!c.moveToFirst()) throw new IllegalStateException("账本不可用");
            return new State(c);
        }
    }

    synchronized String load() { return load(getReadableDatabase()); }

    private static String load(SQLiteDatabase db) {
        // A single snapshot can exceed Android's CursorWindow size (often 2 MiB).
        try (SQLiteStatement s = db.compileStatement("SELECT snapshot FROM ledger WHERE id=1")) {
            return s.simpleQueryForString();
        }
    }

    synchronized boolean save(String json) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            if (!saveInTransaction(db, json)) return false;
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    private static boolean saveInTransaction(SQLiteDatabase db, String json) {
        if (json == null || json.isEmpty()) return false;
        String previous = load(db);
        try (SQLiteStatement s = db.compileStatement(
                "UPDATE ledger SET snapshot=?, revision=revision+1 WHERE id=1 AND revision<9223372036854775806 " +
                "AND NOT EXISTS(SELECT 1 FROM delta_peer WHERE restore_heads IS NOT NULL)")) {
            s.bindString(1, json);
            if (s.executeUpdateDelete() != 1) return false;
        }
        DeltaQueue.record(db, previous, json, null);
        return true;
    }

    // Keep the 1.7 table authoritative for replay protection and pending amounts.
    // Its original rows have no log and are all Alipay expenses. Neither table syncs.
    // A 256-character title and five 4096-character fields fit even with JSON escaping.
    private static final int MAX_NOTICE_CHARS = 128 * 1024;
    private boolean inboxReady;
    private SQLiteDatabase inbox() {
        SQLiteDatabase db = getWritableDatabase();
        if (!inboxReady) {
            // The listener and WebView use separate helpers. Lock before checking the
            // schema so concurrent first opens cannot both add the same columns.
            db.beginTransaction();
            try {
                db.execSQL("CREATE TABLE IF NOT EXISTS alipay_pending (" +
                    "id TEXT PRIMARY KEY, recorded INTEGER NOT NULL, cents INTEGER NOT NULL)");
                db.execSQL("CREATE TABLE IF NOT EXISTS payment_log (" +
                    "id TEXT PRIMARY KEY REFERENCES alipay_pending(id) ON DELETE CASCADE, " +
                    "channel TEXT NOT NULL, kind TEXT NOT NULL, cents INTEGER, summary TEXT, state TEXT, " +
                    "posted_at INTEGER, received_at INTEGER, replayed INTEGER, reason TEXT, alert TEXT, " +
                    "alerted_at INTEGER, notice TEXT)");
                boolean legacy, needsNotice;
                try (Cursor columns = db.rawQuery("SELECT * FROM payment_log LIMIT 0", null)) {
                    legacy = columns.getColumnIndex("received_at") < 0;
                    needsNotice = columns.getColumnIndex("notice") < 0;
                }
                if (legacy) {
                    // Leave all measurements NULL for events recorded by 1.8.
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN posted_at INTEGER");
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN received_at INTEGER");
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN replayed INTEGER");
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN reason TEXT");
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN alert TEXT");
                    db.execSQL("ALTER TABLE payment_log ADD COLUMN alerted_at INTEGER");
                }
                // Old summaries are lossy. Never invent an original notification for them.
                if (needsNotice) db.execSQL("ALTER TABLE payment_log ADD COLUMN notice TEXT");
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            inboxReady = true;
        }
        // Expire diagnostic data, never the user's unreviewed payments. A pending
        // payment needs only its ID, date, amount, channel and kind after expiry.
        long cutoff = cutoff();
        db.execSQL("DELETE FROM alipay_pending WHERE recorded < ? AND cents=0", new Object[]{cutoff});
        db.execSQL(CLEAR_LOG_FIELDS + " WHERE state IS NOT NULL AND id IN " +
            "(SELECT id FROM alipay_pending WHERE recorded < ?)", new Object[]{cutoff});
        return db;
    }

    private long cutoff() { return System.currentTimeMillis() - 7L * 86400000; }

    // Summary and reason are parser-defined templates, never the raw text.
    synchronized boolean offerPayment(String id, long time, long cents,
                                      String channel, String kind, String summary,
                                      long postedAt, long receivedAt, boolean replayed, String reason,
                                      String notice) {
        if (time < cutoff() || cents < 0) return false;
        if (cents != 0 || !"unknown".equals(kind) || notice == null || notice.isEmpty()
                || notice.length() > MAX_NOTICE_CHARS) notice = null;
        SQLiteDatabase db = inbox();
        db.beginTransaction();
        try (SQLiteStatement s = db.compileStatement(
                "INSERT OR IGNORE INTO alipay_pending(id,recorded,cents) VALUES(?,?,?)")) {
            s.bindString(1, id);
            s.bindLong(2, time);
            s.bindLong(3, cents);
            if (s.executeInsert() == -1) return false;
            db.execSQL("INSERT INTO payment_log(id,channel,kind,cents,summary,state," +
                    "posted_at,received_at,replayed,reason,notice) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                new Object[]{id, channel, kind, cents, summary, cents > 0 ? "pending" : "unknown",
                    postedAt, receivedAt, replayed ? 1 : 0, reason, notice});
            trimLogs(db, 100);
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    synchronized void markPaymentAlert(String id, String alert, long alertedAt) {
        if (!"sent".equals(alert) && !"disabled".equals(alert) && !"failed".equals(alert)
                && !"quiet".equals(alert)) return;
        // A late notification attempt must not recreate a cleared or trimmed log.
        inbox().execSQL("UPDATE payment_log SET alert=?,alerted_at=? " +
            "WHERE id=? AND state IS NOT NULL AND cents>0", new Object[]{alert, alertedAt, id});
    }

    synchronized JSONArray payments() throws JSONException {
        return paymentRows(false);
    }

    synchronized JSONArray paymentLogs() throws JSONException {
        return paymentRows(true);
    }

    // Load a single local notification only when its detail is requested.
    synchronized String paymentNotice(String id) {
        if (id == null || id.isEmpty() || id.length() > 128) return null;
        try (Cursor c = inbox().rawQuery("SELECT notice FROM payment_log WHERE id=? " +
                "AND state='unknown' AND kind='unknown' AND cents=0 AND notice IS NOT NULL",
                new String[]{id})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }

    private JSONArray paymentRows(boolean logs) throws JSONException {
        String sql = logs
            ? "SELECT p.id,p.recorded,l.cents,l.channel,l.kind,l.summary,l.state," +
              "l.posted_at,l.received_at,l.replayed,l.reason,l.alert,l.alerted_at,l.notice IS NOT NULL " +
              "FROM alipay_pending p JOIN payment_log l USING(id) WHERE l.state IS NOT NULL"
            : "SELECT p.id,p.recorded,p.cents,COALESCE(l.channel,'alipay'),COALESCE(l.kind,'expense') " +
              "FROM alipay_pending p LEFT JOIN payment_log l USING(id) WHERE p.cents>0";
        JSONArray rows = new JSONArray();
        try (Cursor c = inbox().rawQuery(sql + " ORDER BY p.recorded DESC,p.rowid DESC", null)) {
            while (c.moveToNext()) {
                JSONObject row = new JSONObject().put("id", c.getString(0))
                    .put("time", c.getLong(1)).put("cents", c.getLong(2))
                    .put("channel", c.getString(3)).put("kind", c.getString(4));
                if (logs) {
                    row.put("summary", c.getString(5)).put("state", c.getString(6));
                    if (!c.isNull(7)) row.put("postedAt", c.getLong(7));
                    if (!c.isNull(8)) row.put("receivedAt", c.getLong(8));
                    if (!c.isNull(9)) row.put("replayed", c.getInt(9) != 0);
                    if (!c.isNull(10)) row.put("reason", c.getString(10));
                    if (!c.isNull(11)) row.put("alert", c.getString(11));
                    if (!c.isNull(12)) row.put("alertedAt", c.getLong(12));
                    row.put("hasNotice", c.getInt(13) != 0);
                }
                rows.put(row);
            }
        }
        return rows;
    }

    // Only the detail screen can promote an archived payment notification.
    // Rechecking the state inside the transaction prevents stale taps and
    // keyword-only messages from entering the inbox.
    synchronized boolean reviewPayment(String id, String kind, long cents) {
        if (id == null || !("expense".equals(kind) || "refund".equals(kind)) ||
                cents < 1 || cents > 9_999_999_999_999L) return false;
        SQLiteDatabase db = inbox();
        db.beginTransaction();
        try (SQLiteStatement log = db.compileStatement(
                "UPDATE payment_log SET state='pending',kind=?,cents=?,notice=NULL " +
                "WHERE id=? AND state='unknown' AND kind='unknown' AND cents=0 AND notice IS NOT NULL");
             SQLiteStatement pending = db.compileStatement(
                "UPDATE alipay_pending SET cents=? WHERE id=? AND cents=0")) {
            log.bindString(1, kind);
            log.bindLong(2, cents);
            log.bindString(3, id);
            pending.bindLong(1, cents);
            pending.bindString(2, id);
            if (log.executeUpdateDelete() != 1 || pending.executeUpdateDelete() != 1) return false;
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    // Clearing a log leaves only the channel and kind needed for an outstanding
    // payment. Its deduplication ID stays in alipay_pending even after processing.
    private static final String CLEAR_LOG_FIELDS =
        "UPDATE payment_log SET summary=NULL,cents=NULL,state=NULL,posted_at=NULL," +
        "received_at=NULL,replayed=NULL,reason=NULL,alert=NULL,alerted_at=NULL,notice=NULL";

    private static void trimLogs(SQLiteDatabase db, int keep) {
        db.execSQL(CLEAR_LOG_FIELDS + " WHERE id IN (" +
            "SELECT p.id FROM alipay_pending p JOIN payment_log l USING(id) WHERE l.state IS NOT NULL " +
            "ORDER BY p.recorded DESC,p.rowid DESC LIMIT -1 OFFSET ?)", new Object[]{keep});
        db.execSQL("DELETE FROM payment_log WHERE state IS NULL " +
            "AND id IN (SELECT id FROM alipay_pending WHERE cents=0)");
    }

    synchronized void clearPaymentLogs() {
        SQLiteDatabase db = inbox();
        db.beginTransaction();
        try {
            trimLogs(db, 0);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    synchronized boolean dismissPayment(String id, boolean recorded) {
        return consumePayment(id, null, recorded ? "matched" : "ignored");
    }

    synchronized boolean savePayment(String json, String id) {
        return json != null && consumePayment(id, json, "saved");
    }

    private boolean consumePayment(String id, String json, String state) {
        SQLiteDatabase db = inbox();
        db.beginTransaction();
        try (SQLiteStatement s = db.compileStatement(
                "UPDATE alipay_pending SET cents=0 WHERE id=? AND cents>0")) {
            s.bindString(1, id);
            if (s.executeUpdateDelete() != 1 || (json != null && !saveInTransaction(db, json))) return false;
            db.execSQL("UPDATE payment_log SET state=? WHERE id=? AND state='pending'",
                new Object[]{state, id});
            db.execSQL("DELETE FROM payment_log WHERE id=? AND state IS NULL", new Object[]{id});
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    synchronized JSONObject heads() throws JSONException {
        return DeltaQueue.heads(getReadableDatabase(), false);
    }

    synchronized JSONObject inflight() throws JSONException {
        return DeltaQueue.heads(getReadableDatabase(), true);
    }

    synchronized void pair(String server, String gateway, String certificate, String token,
                           JSONObject heads) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            DeltaQueue.pair(db, state().revision == 0, server, gateway, certificate, token, heads);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    synchronized boolean rejected(String book) {
        return DeltaQueue.rejected(getReadableDatabase(), book);
    }

    synchronized boolean reconcile(JSONObject response) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            if (!DeltaQueue.reconcile(db, load(db), response)) return false;
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }

    synchronized String nextBatch(String book) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            String body = DeltaQueue.next(db, book);
            db.setTransactionSuccessful();
            return body;
        } finally {
            db.endTransaction();
        }
    }

    synchronized void ack(String book, String batchHex, long syncedAt) {
        finish(book, batchHex, syncedAt, true);
    }

    synchronized void reject(String book, String batchHex) {
        finish(book, batchHex, 0, false);
    }

    private void finish(String book, String batchHex, long syncedAt, boolean accepted) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            DeltaQueue.finish(db, book, batchHex, syncedAt, accepted);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    synchronized boolean restore(String snapshot, JSONObject heads, long syncedAt) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try (SQLiteStatement s = db.compileStatement(
                "UPDATE ledger SET snapshot=?,revision=1 WHERE id=1 AND revision=0 AND snapshot=''")) {
            s.bindString(1, snapshot);
            if (s.executeUpdateDelete() != 1 || !DeltaQueue.restore(db, snapshot, heads, syncedAt))
                return false;
            db.setTransactionSuccessful();
            return true;
        } finally {
            db.endTransaction();
        }
    }
}
