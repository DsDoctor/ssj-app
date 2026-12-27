package com.dsdoctor.ledger;

/** Notification timestamps are wall-clock milliseconds. */
final class PaymentWindow {
    private static final long HOUR = 3_600_000L;
    private static final long DAY = 24 * HOUR;

    private PaymentWindow() {}

    private static boolean recent(long posted, long received, long limit) {
        if (posted <= 0 || received <= 0) return false;
        long age = received - posted;
        return age >= -60_000L && age <= limit;
    }

    static long eventTime(long when, long posted, long received) {
        if (!recent(posted, received, DAY)) return 0;
        // Keep the same event ID across callbacks and rescans. Never re-date
        // an expired purchase to the time the payment app posted its notice.
        long time = when > 0 && when <= posted ? when : posted;
        return time >= received - 7 * DAY ? time : 0;
    }

    static boolean shouldAlert(long posted, long received, boolean replayed) {
        // Older active notifications can fill the inbox without a burst of alerts.
        return recent(posted, received, replayed ? 2 * HOUR : DAY);
    }
}
