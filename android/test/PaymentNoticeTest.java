package com.dsdoctor.ledger;

import org.json.JSONObject;

/** Synthetic fields only. Run with Android Studio's layoutlib.jar for org.json. */
public final class PaymentNoticeTest {
    private static final String WX = PaymentParser.WECHAT;
    private static final String ALI = AlipayParser.PACKAGE;

    private static PaymentNotice notice(String channel, String title, String text) {
        return PaymentNotice.read(channel, false, title, text, null, null, 0, null, 0, null);
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }

    public static void main(String[] args) throws Exception {
        String paid = "已支付¥12.50", placeholder = "你收到了一条消息";
        String detail = "［2条］微信支付：已支付 ¥12.50\n <b>优惠¥1</b>  ";
        String chat = "联系人：已经支付了";
        PaymentNotice hit = PaymentNotice.read(WX, false, "微信支付", placeholder, detail,
            "支付提醒", 1, null, 0, null);
        JSONObject raw = new JSONObject(PaymentNotice.detail(hit.original));
        check(hit.result.cents == 0 && !raw.has("currentCents"), "no ambiguous amount");
        check("微信支付".equals(raw.getString("title")) && placeholder.equals(raw.getString("text"))
            && detail.equals(raw.getString("expanded")) && "支付提醒".equals(raw.getString("message")),
            "preserve exact text and field boundaries");
        check(notice(ALI, "交易提醒", "碰一下实付18元，另有1元优惠").original != null, "Alipay unknown");
        check(notice(ALI, "退款到账通知", "退回到银行卡").original != null, "refund unknown");
        check(notice(WX, "微信支付", paid).original == null, "recognized expense");
        check(notice(ALI, "退款到账通知", "退款到账¥9").original == null, "recognized refund");
        check(notice(WX, "联系人", chat).original == null && notice(WX, "微信", chat).original == null
            && notice(ALI, "好友", chat).original == null, "chat keyword only");
        check(notice(WX, "微信", "微信支付：支付异常\n" + chat).original == null, "mixed lines");
        check(notice(WX + ".fake", "微信支付", paid) == null, "source");
        check(notice(ALI, "交易提醒", "支付验证码123456") == null, "secret");
        check(PaymentNotice.read(WX, false, "微信支付", detail, null, null, 0, null, 0,
            "支付口令") == null, "sensitive ticker");
        check(PaymentNotice.read(ALI, true, "支付宝", "账户安全", null, null, 0, null, 0,
            null).original == null, "channel alone");
        hit = PaymentNotice.read(WX, false, "微信", "微信支付：支付失败", chat, chat, 2, chat, 3, chat);
        raw = new JSONObject(PaymentNotice.detail(hit.original));
        check(!raw.has("expanded") && !raw.has("message") && !raw.has("line") && !raw.has("ticker")
            && !raw.has("currentCents"), "no unrelated fields or history");
        hit = PaymentNotice.read(WX, false, "微信支付", placeholder, null, chat, 2, chat, 2, null);
        check(!hit.original.contains(chat), "no history under payment heading");
        String prior = new JSONObject().put("channel", "wechat").put("title", "微信支付")
            .put("text", paid).toString();
        check(new JSONObject(PaymentNotice.detail(prior)).getLong("currentCents") == 1250,
            "read-only recheck");
        System.out.println("PaymentNotice OK");
    }
}
