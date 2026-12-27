package com.dsdoctor.ledger;

import org.json.JSONException;
import org.json.JSONObject;

/** Keep diagnostic text separate from the payment, notification ID and ledger snapshot. */
final class PaymentNotice {
    final PaymentParser.Result result;
    final String original;

    private PaymentNotice(PaymentParser.Result result, String original) {
        this.result = result;
        this.original = original;
    }

    static PaymentNotice read(String pkg, boolean transactionChannel, CharSequence title,
            CharSequence text, CharSequence expanded, CharSequence last, int messageCount,
            CharSequence line, int lineCount, CharSequence ticker) {
        if (!PaymentParser.accepts(pkg)
                || PaymentParser.excluded(title, text, expanded, last, line, ticker)) return null;
        // Only a single current message can supply a price. A multi-message
        // history may produce a keyword hit but is never archived.
        CharSequence message = messageCount == 1 ? last : null;
        PaymentParser.Result result = PaymentParser.parseNotice(pkg, title, text, expanded, message);
        if (result == null) result = PaymentParser.keywordOnly(pkg, title, text, last);
        if (result == null) result = PaymentParser.keywordOnly(pkg, title, text, line);
        if (result == null) result = PaymentParser.keywordOnly(pkg, title, text, ticker);
        if (result == null) {
            // Xiaomi's channel also covers account alerts. A channel alone
            // is not enough evidence to keep the content.
            return transactionChannel && AlipayParser.PACKAGE.equals(pkg)
                ? new PaymentNotice(PaymentParser.alipayTransactionHint(), null) : null;
        }
        String original = null;
        if ("unknown".equals(result.kind) && PaymentParser.paymentHeading(pkg, title)) {
            try {
                JSONObject data = new JSONObject().put("channel", result.channel).put("title", title.toString());
                put(data, "text", text, pkg, title);
                put(data, "expanded", expanded, pkg, title);
                put(data, "message", message, pkg, title);
                if (lineCount == 1) put(data, "line", line, pkg, title);
                put(data, "ticker", ticker, pkg, title);
                if (!PaymentParser.genericWechatTitle(pkg, title) || data.has("text") || data.has("expanded")
                        || data.has("message") || data.has("line") || data.has("ticker"))
                    original = data.toString();
            } catch (JSONException invalid) { /* Keep the summary even if the detail cannot be encoded. */ }
        }
        return new PaymentNotice(result, original);
    }

    private static void put(JSONObject data, String key, CharSequence value, String pkg,
                            CharSequence title) throws JSONException {
        if (value == null) return;
        // A generic WeChat notification can mix a payment prefix and a contact.
        // Check each field independently, never copy an unrelated sibling field.
        if (PaymentParser.genericWechatTitle(pkg, title) && !PaymentParser.wechatPaymentLine(value)) {
            if ("text".equals(key) || "expanded".equals(key)) data.put("partial", true);
            return;
        }
        data.put(key, value.toString());
    }

    // Read-only comparison when a newer rule is installed. Never re-offer a
    // payment, mark it processed or modify the original diagnosis.
    static String detail(String original) throws JSONException {
        if (original == null) return null;
        JSONObject data = new JSONObject(original);
        if (data.optBoolean("partial")) return original;
        String pkg = "wechat".equals(data.getString("channel")) ? PaymentParser.WECHAT : AlipayParser.PACKAGE;
        PaymentParser.Result current = PaymentParser.parseNotice(pkg, data.optString("title", null),
            data.optString("text", null), data.optString("expanded", null), data.optString("message", null));
        if (current != null && current.cents > 0) {
            data.put("currentKind", current.kind).put("currentCents", current.cents);
        }
        return data.toString();
    }
}
