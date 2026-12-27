package com.dsdoctor.ledger;

import java.math.BigDecimal;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Match one Alipay transaction notification. No notification content is retained. */
final class AlipayParser {
    static final String PACKAGE = "com.eg.android.AlipayGphone";
    private static final long MAX_CENTS = 9_999_999_999_999L; // Same ceiling as Ledger.validate.
    private static final String SPACE = "[\\p{Zs}\\t]*+";
    private static final Pattern TITLE = Pattern.compile(SPACE + "交易提醒" + SPACE);
    private static final String YUAN =
        "(?:0|[1-9][0-9]{0,10}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3})(?:\\.[0-9]{1,2})?";

    // A tap alone is not a payment. Even a success heading needs a complete
    // paid statement in the body, with no merchant, offer or second amount.
    private static final String TAP = "(?:支付宝)?碰一[下碰]";
    private static final String SEP = SPACE + "(?:[，,：:]" + SPACE + ")?";
    private static final Pattern PAID_TITLE = Pattern.compile(
        SPACE + "(?:交易提醒|支付宝|(?:" + TAP + ")?(?:支付成功|付款成功))" + SPACE);
    private static final Pattern PAID = Pattern.compile(
        SPACE + "(?:" + TAP + SEP + ")?[你您]?" + SPACE
        + "(?:已支付|已付款|已成功支付|成功支付|支付成功|付款成功)" + SEP
        + "(?:(?:支付金额|付款金额|实付|金额为?)" + SEP + ")?"
        + "([￥¥]?)" + SPACE + "(" + YUAN + ")" + SPACE + "(元?)" + SPACE + "[。!！]?" + SPACE);

    // Read the price only from the first clause. Validate an optional promotion
    // separately so changes to its name or face value cannot change that price.
    private static final Pattern EXPENSE = Pattern.compile(
        SPACE + "[你您]有一笔" + SPACE + "(" + YUAN + ")" + SPACE + "元" + SPACE + "的" + SPACE + "支出" + SPACE);
    private static final Pattern END = Pattern.compile("[。.!！]?" + SPACE);
    private static final Pattern PROMO = Pattern.compile(
        "[，,。.!！；;]" + SPACE + "点击领取?+" + SPACE
        + "([\\u4E00-\\u9FFFa-zA-Z0-9￥¥.·%（）()\\p{Zs}\\t]{1,96})[。!！]?" + SPACE);
    private static final Pattern CONFLICT = Pattern.compile(
        "支付(?!宝)|付款|交易|扣款|扣费|实付|消费(?!券|红包)|支出|退|返还|到账|转账|收[款入]"
        + "|成功|失败|取消|撤[销回]|关闭|作废|待付|未付|未完成|待处理|处理中|异常|有一笔|另[有一]|点击领|验证码|口令|密码");
    // An optional reward amount may appear anywhere inside a named offer.
    private static final Pattern OFFER = Pattern.compile(
        "(?=.*[\\u4E00-\\u9FFF])[^0-9.￥¥]*+(?:[￥¥]?[0-9]++(?:\\.[0-9]{1,2})?[^0-9.￥¥]*+)?\\.?");

    private static boolean validTail(String tail) {
        if (END.matcher(tail).matches()) return true;
        Matcher promo = PROMO.matcher(tail);
        if (!promo.matches()) return false;
        String offer = promo.group(1).replaceAll("[\\p{Zs}\\t]+", "");
        return OFFER.matcher(offer).matches() && !CONFLICT.matcher(offer).find();
    }

    private AlipayParser() {}

    static boolean paymentTitle(CharSequence title) {
        return title != null && title.length() <= 64 && PAID_TITLE.matcher(title).matches();
    }

    /** Positive integer cents, or zero if the notification is not a recognized expense. */
    static long parse(String packageName, boolean summary, CharSequence title, CharSequence text) {
        if (!PACKAGE.equals(packageName) || summary || !paymentTitle(title)
                || text == null || text.length() > 192) return 0;
        if (TITLE.matcher(title).matches()) {
            Matcher payment = EXPENSE.matcher(text);
            if (payment.lookingAt() && validTail(text.subSequence(payment.end(), text.length()).toString()))
                return cents(payment.group(1));
        }
        Matcher paid = PAID.matcher(text);
        if (!paid.matches() || (paid.group(1).isEmpty() && paid.group(3).isEmpty())) return 0;
        return cents(paid.group(2));
    }

    private static long cents(String amount) {
        // YUAN permits at most 12 whole digits and two decimal places, safely within long.
        long cents = new BigDecimal(amount.replace(",", "")).movePointRight(2).longValueExact();
        return cents > 0 && cents <= MAX_CENTS ? cents : 0;
    }
}
