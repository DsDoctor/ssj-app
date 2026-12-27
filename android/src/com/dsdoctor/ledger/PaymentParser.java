package com.dsdoctor.ledger;

import java.math.BigDecimal;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Separate keyword hits from complete payment templates. Results carry summaries only. */
final class PaymentParser {
    static final String WECHAT = "com.tencent.mm";
    private static final Pattern HIT = Pattern.compile(
        "支付(?!宝)|付款|交易提醒|交易成功|扣款|支出|已退|退款|退回|退还|退费|退货款");
    private static final Pattern ALI_HIT = Pattern.compile(HIT.pattern() + "|碰一下|碰一碰|实付");
    private static final Pattern SECRET = Pattern.compile(
        "验证码|校验码|确认码|动态码|安全码|支付码|付款码|收款码|授权码|密码|口令|一次性密钥|(?i:otp|verification code)");
    private static final Pattern WX_PREFIX = Pattern.compile("^微信支付[：:]\\s*");
    private static final Pattern WX_PAYMENT_LINE = Pattern.compile(
        "^(?:(?:\\[\\d{1,3}条\\]|［\\d{1,3}条］)[\\p{Zs}\\t]*)?微信支付(?:凭证)?[：:]");
    private static final Pattern ALI_NOTICE_TITLE = Pattern.compile(
        "(?:支付宝)?(?:碰一下|碰一碰|交易|付款|支付|消费|扣款|支出|退款|退回|退费)(?:成功|到账|入账|提醒|通知|凭证|结果|失败){0,2}");
    private static final Pattern WX_PLACEHOLDER = Pattern.compile(
        "(?:[你您]?(?:收到(?:了)?|有)一条新?消息|新消息|\\[?服务通知\\]?|\\[?微信支付凭证\\]?|点击查看详情)[。.]?");
    private static final Pattern WX_DETAILS = Pattern.compile(
        "[，,。；;]\\s*点击查看(?:交易|支付|账单)?详情[。.!！]?$");
    private static final Pattern ALI_REFUND_TITLE = Pattern.compile(
        "交易提醒|支付宝|退款提醒|退款通知|退款到账通知|退款成功通知|退款成功|退款到账");
    private static final Pattern INCOMPLETE = Pattern.compile(
        "取消|失败|撤销|撤回|作废|关闭|未成功|未完成|待支付|待付款|未支付|未付款|处理中|申请|预计|待处理");
    private static final Pattern MONEY = Pattern.compile(
        "(?:[￥¥][\\p{Zs}\\t]*)?((?:0|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3}|[1-9][0-9]{0,10})"
        + "(?:\\.[0-9]{1,2})?)(?:[\\p{Zs}\\t]*元)?");
    // Only explain rejected input. Keep a malformed value such as ¥1.234 in one piece.
    private static final Pattern DIAGNOSTIC_NUMBER = Pattern.compile(
        "(?:[￥¥][\\p{Zs}\\t]*)?[+-]?\\p{Nd}+(?:[.,]\\p{Nd}+)*(?:[\\p{Zs}\\t]*元)?");
    private static final Pattern PAID = Pattern.compile(
        "(?:微信支付凭证)?[你您]?(?:已支付|已付款|已成功支付|成功支付|支付成功|付款成功|扣款成功)"
        + "(?:支付金额|付款金额|扣款金额|金额为?|实付)?#");
    private static final Pattern RECEIPT = Pattern.compile("微信支付凭证(?:支付金额|付款金额|实付)#");
    private static final Pattern REFUND = Pattern.compile(
        "(?:[你您](?:有一笔|的一笔|的)?)?"
        + "(?:(?:退款成功|退款已?到账|退款已?入账|已退款|已成功退款|已退回|已退还|已?收到退款)"
        + "(?:退款金额为?|金额为?)?#"
        + "|(?:退款(?:金额)?#|退回金额#|#的?退款)(?:已到账|已入账|到账成功)"
        + "|(?:退款)?#的?(?:退款)?(?:已退回|已退款|退款成功|已退还|已退回原支付账户|已原路退回|已原路退还))");
    private static final Pattern COMPLETED_TITLE = Pattern.compile("退款(?:成功|到账)(?:通知)?");
    private static final Pattern REFUND_AMOUNT = Pattern.compile("(?:退款金额|金额|退款)?#");

    // A strict vocabulary preserves structure for diagnosing format changes without
    // carrying names, arbitrary chat, merchant details, numbers, URLs or identifiers.
    private static final Pattern TOKEN = Pattern.compile(
        "微信支付凭证|微信支付|支付宝|碰一下|碰一碰|交易提醒|交易成功|支付凭证|退款到账通知|退款通知|退款提醒"
        + "|你有一笔|您有一笔|支付金额|付款金额|扣款金额|退款金额|已付款|已支付|已退款|已退回|已退还"
        + "|原路退回|原路退还|已到账|已入账|到账|入账|成功|失败|申请|处理中|待处理|已取消|取消"
        + "|预计|点击领|流量红包|红包|优惠|商户|商品|金额|实付|退款|退回|退还|退费|支出|扣款|付款|支付"
        + "|[￥¥][\\p{Zs}\\t]*[0-9][0-9,.]*|(?<![0-9,.])[0-9][0-9,.]*+[\\p{Zs}\\t]*元");

    static final class Result {
        final String channel, kind, summary, reason;
        final long cents;

        private Result(boolean wechat, String kind, long cents, String summary) {
            this(wechat, kind, cents, summary, "");
        }

        private Result(boolean wechat, String kind, long cents, String summary, String reason) {
            this.channel = wechat ? "wechat" : "alipay";
            this.kind = kind;
            this.cents = cents;
            this.summary = summary;
            this.reason = reason;
        }
    }

    private PaymentParser() {}

    // Only fixed labels go into the log. Do not include a raw substring in a reason.
    private static Result unknown(boolean wechat, String summary, String reason) {
        return new Result(wechat, "unknown", 0, summary, reason);
    }

    static Result alipayTransactionHint() {
        return unknown(false, "支付宝交易通知", "未找到支付或退款关键词");
    }

    static boolean accepts(String pkg) {
        return AlipayParser.PACKAGE.equals(pkg) || WECHAT.equals(pkg);
    }

    static boolean genericWechatTitle(String pkg, CharSequence title) {
        return WECHAT.equals(pkg) && title != null && "微信".equals(title.toString().trim());
    }

    static boolean wechatPaymentLine(CharSequence field) {
        if (field == null) return false;
        String value = field.toString().trim();
        return value.indexOf('\n') < 0 && value.indexOf('\r') < 0 && WX_PAYMENT_LINE.matcher(value).find();
    }

    static boolean paymentHeading(String pkg, CharSequence title) {
        if (title == null) return false;
        String heading = title.toString().trim();
        if (WECHAT.equals(pkg)) return heading.equals("微信支付") || heading.equals("微信支付凭证")
            || genericWechatTitle(pkg, title);
        return AlipayParser.PACKAGE.equals(pkg) && (AlipayParser.paymentTitle(heading)
            || ALI_REFUND_TITLE.matcher(heading).matches() || ALI_NOTICE_TITLE.matcher(heading).matches());
    }

    static boolean excluded(CharSequence title, CharSequence... fields) {
        if (title != null && (title.length() > 256 || SECRET.matcher(title).find())) return true;
        for (CharSequence field : fields)
            if (field != null && (field.length() > 4096 || SECRET.matcher(field).find())) return true;
        return false;
    }

    // A complete ¥1 receipt is also a prefix of ¥10. Reject two valid but
    // different amounts even when the longer field looks like an expansion.
    private static Result parseExpansion(String pkg, CharSequence title, CharSequence brief, CharSequence full) {
        Result result = parse(pkg, title, full);
        if (result == null || result.cents == 0 || WECHAT.equals(pkg) || brief.length() == full.length())
            return result;
        Result other = parse(pkg, title, brief);
        if (other != null && other.cents > 0 && (other.cents != result.cents || !other.kind.equals(result.kind)))
            return unknown(false, result.summary, "通知内容不一致，无法确认交易");
        return result;
    }

    // Only a payment heading may promote a complete receipt from an expanded
    // notification or a single current message. No guessing between disagreements.
    static Result parseNotice(String pkg, CharSequence title, CharSequence text,
                              CharSequence expanded, CharSequence singleMessage) {
        if (!accepts(pkg) || (title != null && title.length() > 256)) return null;
        String heading = title == null ? "" : title.toString().trim();
        boolean wxPay = WECHAT.equals(pkg) && (heading.equals("微信支付") || heading.equals("微信支付凭证"));
        if (!wxPay) {
            if (expanded == null || expanded.length() == 0) return parse(pkg, title, text);
            if (expanded.length() > 4096 || (text != null && text.length() > 4096)) return null;
            if (text == null) return parse(pkg, title, expanded);
            if (expanded.toString().startsWith(text.toString())) return parseExpansion(pkg, title, text, expanded);
            if (text.toString().startsWith(expanded.toString())) return parseExpansion(pkg, title, expanded, text);
            return parse(pkg, title, text + " / " + expanded);
        }
        Result candidate = null;
        boolean conflict = false;
        for (CharSequence raw : new CharSequence[]{text, expanded, singleMessage}) {
            if (raw == null) continue;
            if (raw.length() > 4096) return null;
            String value = raw.toString().trim();
            if (value.isEmpty() || WX_PLACEHOLDER.matcher(value).matches()) continue;
            Result current = parse(pkg, heading, value);
            if (current == null) return null;
            if (candidate == null) candidate = current;
            else if (candidate.cents != current.cents || !candidate.kind.equals(current.kind)) conflict = true;
        }
        if (conflict) return unknown(true, "标题 · " + heading, "通知内容不一致，无法确认交易");
        if (candidate != null) return candidate;
        return parse(pkg, heading, text == null || text.length() == 0 ? expanded : text);
    }

    // Extra lines and conversation history may refer to earlier events. At most
    // record a keyword, never a second amount or a new pending payment.
    static Result keywordOnly(String pkg, CharSequence title, CharSequence text, CharSequence extra) {
        if (!accepts(pkg) || extra == null || excluded(title, text, extra)) return null;
        Matcher hit = (WECHAT.equals(pkg) ? HIT : ALI_HIT).matcher(extra);
        return hit.find() ? unknown(WECHAT.equals(pkg), "关键词「" + hit.group() + "」", "仅在附加信息中命中关键词") : null;
    }

    private static boolean hasUnit(String literal) {
        return literal.endsWith("元") || literal.startsWith("￥") || literal.startsWith("¥");
    }

    private static String amountReason(String body) {
        Matcher numbers = DIAGNOSTIC_NUMBER.matcher(body);
        if (!numbers.find()) return "正文无可识别金额，未找到数字";
        String first = numbers.group();
        boolean multiple = false;
        while (numbers.find()) {
            multiple = true;
            if (!hasUnit(first) && hasUnit(numbers.group()))
                return "带单位的金额前还有数字，无法确定交易金额";
        }
        if (multiple) return "包含多个数字，无法确定交易金额";
        if (!MONEY.matcher(first).matches() || body.indexOf('￥') >= 0 || body.indexOf('¥') >= 0)
            return "金额格式有误，请核对数字、分隔符和小数位";
        return "数字未标明人民币单位（¥、￥或元）";
    }

    static Result parse(String pkg, CharSequence title, CharSequence text) {
        if (!accepts(pkg) || excluded(title, text)) return null;
        String heading = title == null ? "" : title.toString().trim();
        String body = text == null ? "" : text.toString().trim();
        boolean wechat = WECHAT.equals(pkg);
        Pattern keywords = wechat ? HIT : ALI_HIT;
        Matcher hit = keywords.matcher(heading);
        if (!hit.find()) {
            hit = keywords.matcher(body);
            if (!hit.find()) return null;
        }
        boolean wxPrefix = wechat && heading.equals("微信") && WX_PREFIX.matcher(body).find();
        if (wechat && !wxPrefix && !heading.equals("微信支付") && !heading.equals("微信支付凭证")) {
            return unknown(true, "关键词「" + hit.group() + "」", "仅命中关键词，未匹配微信支付通知");
        }

        String summary = "标题 · " + template(heading, 32) + "　正文 · " + template(body, 92);
        long expense = AlipayParser.parse(pkg, false, title, text);
        if (expense > 0) return new Result(false, "expense", expense, summary);
        boolean allowRefund = wechat || ALI_REFUND_TITLE.matcher(heading).matches();
        if (!allowRefund && !AlipayParser.paymentTitle(heading))
            return unknown(false, summary, "支付宝通知标题不匹配");
        if (wxPrefix) body = WX_PREFIX.matcher(body).replaceFirst("");
        if (body.isEmpty()) return unknown(wechat, summary, "通知正文为空");
        if (body.length() > 192) return unknown(wechat, summary, "通知正文过长");
        if (body.indexOf('#') >= 0) return unknown(wechat, summary, "通知格式不匹配");
        if (INCOMPLETE.matcher(body).find()) return unknown(wechat, summary, "未确认支付或退款成功");
        if (wechat) body = WX_DETAILS.matcher(body).replaceFirst("");

        // Canonicalize only separators around the single currency amount. Require a
        // full match so an extra amount, pending status or promotion cannot be ignored.
        Matcher amount = MONEY.matcher(body);
        if (!amount.find() || !hasUnit(amount.group())) return unknown(wechat, summary, amountReason(body));
        String number = amount.group(1);
        String format = (body.substring(0, amount.start()) + "#" + body.substring(amount.end()))
            .replaceAll("[\\s\\p{Zs}，,：:]", "").replaceFirst("[。.]$", "");
        if (amount.find()) return unknown(wechat, summary, amountReason(body));
        long cents = new BigDecimal(number.replace(",", "")).movePointRight(2).longValueExact();
        if (cents < 1 || cents > 9_999_999_999_999L) return unknown(wechat, summary, "金额超出有效范围");
        if (allowRefund && (REFUND.matcher(format).matches() || (COMPLETED_TITLE.matcher(heading).matches()
                && REFUND_AMOUNT.matcher(format).matches()))) return new Result(wechat, "refund", cents, summary);
        if (wechat && (PAID.matcher(format).matches() || RECEIPT.matcher(
                heading.equals("微信支付凭证") ? heading + format : format).matches()))
            return new Result(true, "expense", cents, summary);
        return unknown(wechat, summary, "未匹配支出或退款到账格式");
    }

    private static String template(String source, int limit) {
        StringBuilder out = new StringBuilder();
        Matcher token = TOKEN.matcher(source);
        int end = 0;
        while (token.find()) {
            if (end < token.start()) out.append('…');
            String word = token.group();
            char first = word.charAt(0);
            if (first == '￥' || first == '¥') out.append("¥〔金额〕");
            else if (first >= '0' && first <= '9') out.append("〔金额〕元");
            else out.append(word);
            end = token.end();
            if (out.length() >= limit) return out.substring(0, limit - 1) + '…';
        }
        if (end < source.length()) out.append('…');
        return out.length() == 0 ? "无" : out.toString();
    }
}
