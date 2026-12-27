package com.dsdoctor.ledger;

import android.content.ContextWrapper;
import java.io.File;
import org.json.JSONObject;

/** Run only via payment_store.py in an isolated emulator directory. */
public final class PaymentStoreProbe {
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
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
        System.out.println("PaymentStoreProbe PASS");
    }
}
