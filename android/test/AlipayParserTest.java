package com.dsdoctor.ledger;

import java.util.Arrays;

/** Synthetic notifications only. Test failures never echo a notification. */
public final class AlipayParserTest {
    private static final String APP = "com.eg.android.AlipayGphone";
    private static final String TITLE = "交易提醒";
    private static final String BODY = "你有一笔12.34元的支出，点击领8元流量红包。";
    private static int checked;

    private static void expect(long cents, String app, boolean summary, CharSequence title, CharSequence text) {
        checked++;
        if (AlipayParser.parse(app, summary, title, text) != cents)
            throw new AssertionError("AlipayParser test case " + checked);
    }

    private static void body(long cents, CharSequence text) {
        expect(cents, APP, false, TITLE, text);
    }

    private static final String WX = "com.tencent.mm";

    private static PaymentParser.Result payment(String app, String title, String text, String kind, long cents) {
        return verify(app, PaymentParser.parse(app, title, text), kind, cents);
    }

    private static PaymentParser.Result verify(String app, PaymentParser.Result event, String kind, long cents) {
        checked++;
        boolean valid = kind == null ? event == null : event != null && event.kind.equals(kind)
            && event.channel.equals(WX.equals(app) ? "wechat" : "alipay") && event.cents == cents
            && !event.summary.isEmpty() && event.summary.length() <= 140
            && event.reason.isEmpty() == (cents > 0) && !event.reason.matches("(?s).*[0-9].*")
            && !event.summary.matches("(?s).*[0-9].*");
        if (!valid) throw new AssertionError("PaymentParser test case " + checked);
        return event;
    }

    private static void wechatNoticeCases() {
        String title = "微信支付", placeholder = "你收到了一条消息", service = "[服务通知]";
        String paid = "已支付¥18.60", refund = "退款到账¥3.20", secret = "支付验证码123456";
        payment(WX, title, paid + "，点击查看详情", "expense", 1860);
        payment(WX, title, "微信支付凭证，支付金额：¥12.50", "expense", 1250);
        payment(WX, title, "已支付，点击查看详情", "unknown", 0);
        payment(WX, title, "已支付¥18.60，点击查看详情，已退款", "unknown", 0);
        for (String shortText : new String[]{placeholder, service}) {
            verify(WX, PaymentParser.parseNotice(WX, title, shortText, paid, null), "expense", 1860);
            verify(WX, PaymentParser.parseNotice(WX, title, shortText, null, refund), "refund", 320);
            verify(WX, PaymentParser.parseNotice(WX, title, shortText, refund, null), "refund", 320);
            verify(WX, PaymentParser.parseNotice(WX, title, shortText, shortText, paid), "expense", 1860);
            verify(WX, PaymentParser.parseNotice(WX, title, shortText, null, null), "unknown", 0);
        }
        for (PaymentParser.Result blocked : new PaymentParser.Result[]{
                PaymentParser.parseNotice(WX, "测试昵称", placeholder, paid, null),
                PaymentParser.parseNotice(WX, "测试昵称", service, null, refund),
                PaymentParser.parseNotice(WX, title, paid, "已支付¥18.61", null),
                PaymentParser.parseNotice(WX, title, placeholder, paid, "已支付¥18.61"),
                PaymentParser.parseNotice(WX, title, placeholder, paid, refund),
                PaymentParser.parseNotice(WX, title, "支付失败", paid, null),
                PaymentParser.parseNotice(WX, title, "退款失败", null, refund)}) {
            verify(WX, blocked, blocked == null ? null : "unknown", 0);
        }
        verify(WX, PaymentParser.parseNotice(WX, title, secret, paid, null), null, 0);
        verify(WX, PaymentParser.parseNotice(WX, title, paid, secret, null), null, 0);
        verify(WX, PaymentParser.parseNotice(WX, title, paid, null, secret), null, 0);
        verify(WX, PaymentParser.parseNotice(WX + ".fake", title, placeholder, paid, null), null, 0);
    }

    // Hypothetical variants. These are not captured Alipay NFC notifications.
    private static void alipayTapCases() {
        String paid = "碰一下支付成功，实付 18.60 元";
        payment(APP, "支付宝", paid, "expense", 1860);
        payment(APP, TITLE, "支付宝碰一碰：您已支付 ￥1,024.05。", "expense", 102405);
        payment(APP, "支付成功", "付款成功，付款金额：¥0.01", "expense", 1);
        payment(APP, "碰一碰支付成功", "已付款15元", "expense", 1500);
        payment(APP, "支付宝碰一下支付成功", "支付成功，支付金额：￥15.5元！", "expense", 1550);
        verify(APP, PaymentParser.parseNotice(APP, TITLE, "碰一下支付成功", paid, null), "expense", 1860);
        verify(APP, PaymentParser.parseNotice(APP, TITLE, paid, "支付成功，实付19元", null), "unknown", 0);
        verify(APP, PaymentParser.parseNotice(APP, TITLE, paid, paid + "，已取消", null), "unknown", 0);
        String brief = "已支付¥1";
        verify(APP, PaymentParser.parseNotice(APP, TITLE, brief, brief + "0", null), "unknown", 0);
        verify(APP, PaymentParser.parseNotice(APP, TITLE, brief + ".50", brief, null), "unknown", 0);
        verify(APP, PaymentParser.parseNotice(APP, TITLE, brief, brief + ".00", null), "expense", 100);
        expect(0, APP, true, TITLE, paid);
        payment(APP + ".fake", TITLE, paid, null, 0);
        payment(WX, "微信支付", paid, "unknown", 0);
        for (String title : new String[]{"退款提醒", "退款到账", "交易成功", "活动提醒", "支付失败",
                "支付宝会员", "收款成功", "碰一下支付成功领奖", "碰一碰", "测试商户", ""})
            payment(APP, title, paid, "unknown", 0);
        for (String text : new String[]{"实付15元", "碰一下", "碰一碰领1元红包", "付款金额：￥8.88",
                "碰一下支付失败，实付15元", "碰一下支付处理中，实付15元", "待支付15元", "已取消，支付成功15元",
                "收款成功15元", "碰一下支付成功，已退回15元", "退款到账，退款金额：¥15",
                "已支付15元，已退款", "支付成功，实付8元，原价12元", "碰一下支付成功，点击领5元红包",
                "已支付8元，点击领券", "支付成功¥15，另有优惠", "支付成功¥1,20", "支付成功15.888元",
                "已支付15.50", "支付成功-15元", "已支付0元", "已支付15 00元", "已支付100000000000元"})
            payment(APP, "支付成功", text, "unknown", 0);
        payment(APP, TITLE, paid + "，验证码123456", null, 0);
        payment(APP, "支付宝", "碰一下，出示付款码", null, 0);
        for (String keyword : new String[]{"碰一碰", "碰一下", "实付"}) {
            String body = "示例店铺，" + keyword + " 12元";
            String summary = payment(APP, "支付宝", body, "unknown", 0).summary;
            if (!summary.contains(keyword) || summary.contains("店铺")) throw new AssertionError("tap summary");
            verify(APP, PaymentParser.keywordOnly(APP, "支付宝", null, body), "unknown", 0);
            payment(WX, "示例联系人", body, null, 0);
        }
        verify(APP, PaymentParser.alipayTransactionHint(), "unknown", 0);
    }

    private static void amountDiagnostics() {
        for (String app : new String[]{WX, APP}) {
            String title = WX.equals(app) ? "微信支付" : TITLE;
            String[][] cases = {
                {"已支付", "无可识别金额"},
                {"已支付 18.60", "未标明人民币单位"},
                {"[2条]微信支付：已支付¥18.60", "带单位的金额前还有数字"},
                {"订单 3128，支付成功 18.60 元", "带单位的金额前还有数字"},
                {"已支付¥12.30，优惠￥1", "多个数字"},
                {"退款成功 12，原价 18", "多个数字"},
                {"已支付¥12.345", "金额格式"},
                {"已支付01元", "金额格式"},
                {"已支付¥1,20", "金额格式"},
                {"已支付￥-12", "金额格式"},
                {"已支付１２元", "金额格式"}
            };
            for (String[] sample : cases) {
                PaymentParser.Result result = payment(app, title, sample[0], "unknown", 0);
                if (!result.reason.contains(sample[1]))
                    throw new AssertionError("amount diagnostic test case " + checked);
            }
        }
    }

    private static void paymentCases() {
        PaymentParser.Result extra = PaymentParser.keywordOnly(WX, "微信", "一条消息", "测试昵称：已支付15元");
        if (extra == null || extra.cents != 0 || !extra.kind.equals("unknown") || !extra.reason.contains("附加信息") ||
                !extra.summary.equals("关键词「支付」") ||
                PaymentParser.keywordOnly(WX, "微信", "验证码", "支付成功 3 元") != null ||
                PaymentParser.keywordOnly(APP, "新消息", "", "支付密码") != null ||
                PaymentParser.keywordOnly("other", "微信", "", "退款成功") != null)
            throw new AssertionError("expanded notification minimization");
        if (PaymentParser.accepts(null) || PaymentParser.accepts(WX + ".fake")
                || !PaymentParser.accepts(APP) || !PaymentParser.accepts(WX)) throw new AssertionError("package");
        payment(null, TITLE, BODY, null, 0);
        payment("com.example", "微信支付", "支付成功，支付金额：￥31.20", null, 0);
        payment(APP, null, null, null, 0);
        payment(APP, "支付宝", "今天有新消息", null, 0);
        payment(WX, "微信", "你收到了一条消息", null, 0);
        payment(APP, TITLE, BODY, "expense", 1234);
        for (String offer : new String[] {"8元红包。", "0.99元流量红包。", "支付宝会员积分", "取支付宝专享福利！",
                "最高88元话费券", "取 3.25 元优惠券", "支付宝出行券", "取￥5红包", "福利", " 2.34 元流量红包.",
                "支付宝消费券", "取2元消费红包"}) {
            payment(APP, TITLE, "你有一笔12.34元的支出，点击领" + offer, "expense", 1234);
            payment(APP, TITLE, "您有一笔0.01元的支出。点击领" + offer, "expense", 1);
        }
        for (String unsafe : new String[] {"1元红包已退款", "支付宝红包支付失败", "支付宝提现交易已取消",
                "待付款", "2元红包并扣款", "支付宝福利，另有一笔12元的支出。", "返现3元另支付5元",
                "红包。已撤销。", "优惠券\n退款已到账", "1.234元红包", "3元加5元红包", "取", "红包未完成", "红包待处理"}) {
            payment(APP, TITLE, "你有一笔12.34元的支出，点击领" + unsafe, "unknown", 0);
        }
        payment(APP, TITLE, "你有一笔12.34元的支出，点击领取验证码。", null, 0);
        payment(APP, TITLE, "你有一笔12.34元的支出，点击领支付宝口令红包。", null, 0);
        payment(APP, TITLE, "点击领取8.88元红包。", "unknown", 0);
        payment(APP, "促销活动", BODY, "unknown", 0);
        payment(WX, "微信支付", "已支付¥12.34", "expense", 1234);
        if (!payment(WX, "微信支付", "有一条新消息", "unknown", 0).reason.contains("无可识别金额")
                || !payment(WX, "微信支付", "已支付1元，另支付2元", "unknown", 0).reason.contains("多个数字")
                || !payment(WX, "微信支付", "支付失败1元", "unknown", 0).reason.contains("未确认")
                || !payment(WX, "测试联系人", "已支付1元", "unknown", 0).reason.contains("关键词")
                || !payment(APP, TITLE, "支出0元", "unknown", 0).reason.contains("范围")
                || !payment(APP, TITLE, "支出1元", "unknown", 0).reason.contains("格式"))
            throw new AssertionError("payment diagnostic reason");
        payment(WX, TITLE, BODY, "unknown", 0);
        payment(WX, "微信支付", "支付成功，支付金额：￥31.20", "expense", 3120);
        payment(WX, "微信", "微信支付：你已支付 1,024.5 元", "expense", 102450);
        payment(WX, "微信支付", "微信支付凭证\n支付金额：¥0.01", "expense", 1);
        payment(WX, "微信支付凭证", "支付金额：¥5.00", "expense", 500);
        payment(WX, "微信支付", "支付金额：¥5.00", "unknown", 0);
        payment(WX, "微信支付", "收款成功，金额：¥5.00", "unknown", 0);
        payment(WX, "微信支付", "5.00元已到账", "unknown", 0);
        payment(APP, TITLE, "你有一笔5.00元已到账", "unknown", 0);
        payment(APP, TITLE, "收到转账 5.00 元", "unknown", 0);
        payment(APP, TITLE, "退款 5.00 元已到账", "refund", 500);
        payment(APP, TITLE, "你已收到退款5.00元", "refund", 500);
        payment(WX, "微信支付", "微信支付凭证", "unknown", 0);
        payment(WX, "微信支付", null, "unknown", 0);
        payment(WX, "微信", "付款成功，支付金额：¥2.01", "unknown", 0);
        payment(WX, null, "微信支付：付款成功，支付金额：¥2.01", "unknown", 0);
        payment(APP, TITLE, "你有一笔 12.34 元的退款，已到账。", "refund", 1234);
        payment(APP, "退款成功", "退款金额：¥12.34", "refund", 1234);
        payment(APP, "退款通知", "退款成功，退款金额 10.50 元", "refund", 1050);
        payment(APP, "退款提醒", "您的一笔11元退款已原路退回", "refund", 1100);
        payment(APP, "交易提醒", "退款已到账，金额为 1,001.04 元。", "refund", 100104);
        payment(WX, "微信支付", "退款到账，退款金额：￥33.40", "refund", 3340);
        payment(WX, "微信", "微信支付：退款到账 12.34 元", "refund", 1234);
        payment(WX, "退款到账", "退款金额：¥12.34", "unknown", 0);
        for (String text : new String[] {"申请退款12元成功", "退款申请成功，退款金额：¥10",
                "退款失败，金额 10 元", "退款处理中，金额 10 元", "你有一笔12元的退款。",
                "退款预计3天后到账，退款金额12元", "已退款12元，点击领红包", "退款成功1.23",
                "已退款12元，原支付金额20元", "退款已到账 0.00 元", "退款成功 1,20.01 元",
                "退款成功12.345元", "已退款01元", "退款成功 100,000,000,000.00 元"}) {
            payment(APP, "退款提醒", text, "unknown", 0);
            payment(WX, "微信支付", text, "unknown", 0);
        }
        for (String text : new String[] {"支付失败 12.00 元", "付款成功，满20元减5元", "已支付12元，已退款",
                "支付成功 9.00 元，实付8元", "支付成功退款中", "支付成功，金额¥2元，点击抽奖",
                "退款成功 ¥12.34.5", "支付成功 ¥-1.20", "支付成功1 2元", "支付成功 9.00 元#"})
            payment(WX, "微信支付", text, "unknown", 0);
        for (String secret : new String[]{"支付验证码123456", "请告知支付密码", "微信支付 OTP 332178",
                "校验码", "付款码213999", "支付口令", "支付时的verification code"})
            payment(WX, "微信支付", secret, null, 0);

        String conversation = "示例友人：请把订单号456021388转给店员，已支付7.00元。https://example.com";
        String simple = payment(WX, "测试联系人", conversation, "unknown", 0).summary;
        if (!simple.equals("关键词「支付」")) throw new AssertionError("chat minimization");
        String masked = payment(WX, "微信支付", conversation, "unknown", 0).summary;
        if (masked.contains("友人") || masked.contains("订单") || masked.contains("店员")
                || masked.contains("http") || !masked.contains("〔金额〕")) throw new AssertionError("template");
        String longText = String.join("", java.util.Collections.nCopies(90, conversation));
        payment(APP, "退款提醒", longText, null, 0);
        payment(WX, "微信支付", longText.substring(0, 1000), "unknown", 0);
    }

    public static void main(String[] args) {
        body(1234, BODY);
        body(1, "你有一笔0.01元的支出，点击领50元流量红包。");
        body(2100, "你有一笔21元的支出");
        body(290, "你有一笔2.9元的支出。");
        body(29, "你有一笔0.29元的支出.");
        body(120005, "你有一笔1,200.05元的支出, 点击领3元流量红包.");
        body(3200400500L, "你有一笔32,004,005元的支出。点击领6元流量红包");
        body(9_999_999_999_999L, "你有一笔99,999,999,999.99元的支出");
        expect(750, APP, false, new StringBuilder(" 交易提醒　"),
            new StringBuilder("　你有一笔 7.50 元 的支出 ， 点击领 2 元流量红包 。 "));

        for (String other : new String[] {null, "", "com.example", APP + ".other", "com.eg.android.alipaygphone"})
            expect(0, other, false, TITLE, BODY);
        expect(0, APP, true, TITLE, BODY);
        for (String other : new String[] {null, "", "支付宝", "交易提醒(2)", "交易提醒：", "退款提醒", "活动提醒"})
            expect(0, APP, false, other, BODY);

        for (String amount : new String[] {"", "0", "0.00", "00.01", "01", "-12", "+12", "¥12", "１２",
                ".12", "7.", "1.234", "1.0.3", "1e4", "1 00", "1, 000", "0,001", "1,00", "1,234,56",
                "1234,567", "1，200", "100000000000", "100,000,000,000.00", "999999999999999999999999"})
            body(0, "你有一笔" + amount + "元的支出，点击领2元流量红包。");

        for (String invalid : new String[] {null, "", "点击领8元流量红包。", "你有一笔12元的收入。",
                "你有一笔12元的退款。", "你有一笔12元的支出失败。", "你有一笔12元的支出，已退款。",
                "你有一笔12元的支出，交易已取消。", "你有一笔12元的支出，另有一笔4元的支出。",
                "你有一笔12元的支出，点击领3元红包，已退款。", "你有一笔12元的支出，点击领2.345元流量红包。",
                "你有一笔12元的支出，点击领2元流量红包，点击领8元流量红包。",
                "你有一笔12元的支出，", "你有一笔12元的支出，点击领", "你有一笔12\n元的支出。",
                "重复提醒：" + BODY, "点击领8元流量红包。" + BODY, BODY + "支出已退回。", BODY + BODY})
            body(0, invalid);
        char[] padding = new char[10_000];
        Arrays.fill(padding, ' ');
        body(0, BODY + new String(padding));
        paymentCases();
        wechatNoticeCases();
        alipayTapCases();
        amountDiagnostics();
        System.out.println("PASS · " + checked + " synthetic payment notification cases");
    }
}
