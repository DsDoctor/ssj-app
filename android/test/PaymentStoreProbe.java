package com.dsdoctor.ledger;

import android.content.ContextWrapper;
import android.database.sqlite.SQLiteDatabase;
import java.io.File;
import org.json.JSONArray;
import org.json.JSONObject;

/** Run only via payment_store.py in an isolated emulator directory. */
public final class PaymentStoreProbe {
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    private static void upgradeQueue(ContextWrapper context) throws Exception {
        String old = "{\"schema\":1,\"categories\":[],\"entries\":[{\"id\":\"first\",\"book\":\"p\"," +
            "\"kind\":\"out\",\"category\":\"food\",\"date\":\"2026-12-18\",\"note\":\"\",\"created\":1," +
            "\"updated\":1,\"cents\":100,\"refunds\":[{\"id\":\"refund\",\"cents\":40,\"date\":\"2026-12-19\",\"created\":2}]}]}";
        JSONObject local = new JSONObject(old);
        JSONArray cats = local.getJSONArray("categories");
        cats.put(new JSONObject("{\"book\":\"p\",\"id\":\"food\",\"kind\":\"out\",\"name\":\"food\"}"));
        cats.put(new JSONObject("{\"book\":\"p\",\"id\":\"salary\",\"kind\":\"in\",\"name\":\"salary\"}"));
        old = local.toString();
        String head = DeltaQueue.digest("migrated");
        try (LedgerStore store = new LedgerStore(context)) {
            SQLiteDatabase db = store.getWritableDatabase();
            db.execSQL("UPDATE ledger SET revision=7,snapshot=?", new Object[]{old});
            db.execSQL("UPDATE delta_peer SET token='original'");
            db.execSQL("UPDATE delta_books SET head=? WHERE book='p'", new Object[]{head});
            db.execSQL("INSERT INTO delta_changes(book,type,id,base,payload,latest,queued_at) " +
                "VALUES('p',2,'refund','','old','old',123)");
            db.execSQL("ALTER TABLE delta_books DROP COLUMN rebase_at");
            db.setVersion(3);
        }
        try (LedgerStore store = new LedgerStore(context)) {
            LedgerStore.State state = store.state();
            check(state.needsRebase && state.ready && state.pending() && state.pendingSince == 123, "legacy queue not ready");
            check(state.revision == 7 && state.token.equals("original") && old.equals(store.load()), "upgrade rewrote user data");
            JSONObject original = local.getJSONArray("entries").getJSONObject(0);
            original.remove("refunds");
            JSONObject serverEntry = new JSONObject(original.toString());
            original.put("cents", 60).put("note", "offline");
            check(store.save(local.toString()), "offline change blocked by upgrade");
            JSONArray books = new JSONArray()
                .put(new JSONObject().put("book", "p").put("entries", new JSONArray().put(serverEntry)).put("categories", cats))
                .put(new JSONObject().put("book", "c").put("entries", new JSONArray()).put("categories", new JSONArray()));
            JSONObject baseline = new JSONObject().put("heads", store.heads()).put("books", books).put("syncedAt", 10);
            check(store.reconcile(baseline) && !store.state().needsRebase, "legacy queue unresolved");
            String batch = store.nextBatch("p");
            JSONObject update = new JSONObject(batch).getJSONArray("entries").getJSONObject(0);
            check(update.getInt("cents") == 60 && update.getString("note").equals("offline"), "stale rebase");
            store.ack("p", DeltaQueue.digest(batch), 11);
            check(!store.state().pending() && !store.state().ready && store.state().pendingSince == 0, "pending after receipt");
        }
    }

    public static void main(String[] args) throws Exception {
        ContextWrapper context = new ContextWrapper(null) {
            @Override public File getDatabasePath(String name) { return new File(args[0], name); }
        };
        long now = System.currentTimeMillis();
        String fixture = "{\"schema\":1,\"categories\":[],\"entries\":[]}";
        try (LedgerStore s = new LedgerStore(context)) {
            check(s.offerPayment("unknown", now, 0, "wechat", "unknown", "提示",
                now, now, false, "缺金额", "raw"), "archived");
            check(s.offerPayment("chat", now, 0, "wechat", "unknown", "关键词",
                now, now, false, "仅关键词", null), "keyword");
            check(!s.reviewPayment("chat", "expense", 11), "chat replay");
            check(!s.reviewPayment("unknown", "expense", 0) &&
                !s.reviewPayment("unknown", "other", 12), "bad amount or kind");
            check(s.reviewPayment("unknown", "refund", 310), "manual refund");
            check(!s.reviewPayment("unknown", "expense", 10) && s.paymentNotice("unknown")==null,
                "replay consumed notice");
            check(s.offerPayment("paid", now, 777, "alipay", "expense", "金额",
                now, now, false, "", null), "expense");
            check(s.dismissPayment("paid", true) && s.load().isEmpty() &&
                s.paymentLogs().getJSONObject(0).getString("state").equals("matched"), "match changed ledger");
            check(!s.savePayment(fixture, "paid") && !s.dismissPayment("paid", false), "duplicate");
            s.getWritableDatabase().execSQL("UPDATE alipay_pending SET recorded=recorded-8*86400000");
            check(s.paymentLogs().length()==0 && s.payments().length()==1, "expiration");
        }
        try (LedgerStore s = new LedgerStore(context)) {
            JSONObject row = s.payments().getJSONObject(0);
            check(row.getString("channel").equals("wechat") && row.getString("kind").equals("refund")
                && row.getLong("cents")==310 && row.getLong("time")==now-8L*86400000, "lost metadata");
            check(s.offerPayment("raw", now, 0, "alipay", "unknown", "摘要",
                now, now, false, "", "raw"), "manual expense");
            check(s.reviewPayment("raw", "expense", 3900), "review");
            s.clearPaymentLogs();
            check(s.payments().length()==2 && s.paymentLogs().length()==0 &&
                !s.reviewPayment("raw", "expense", 1), "cleared logs");
            check(!s.savePayment("", "raw") && s.payments().length()==2, "failed save rollback");
            check(s.savePayment(fixture, "raw") && s.load().equals(fixture), "consume with save");
            check(!s.savePayment(fixture, "raw"), "duplicate save");
            check(s.dismissPayment("unknown", false) && s.payments().length()==0, "dismiss expired");
            check(!s.offerPayment("raw", now, 3900, "alipay", "expense", "摘要",
                now, now, false, "", null), "duplicate delivery after clear");
        }
        upgradeQueue(context);
        System.out.println("PaymentStoreProbe PASS");
    }
}
