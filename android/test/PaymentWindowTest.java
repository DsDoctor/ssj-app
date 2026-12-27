package com.dsdoctor.ledger;

public final class PaymentWindowTest {
    private static final long HOUR = 3_600_000L;
    private static final long DAY = 24 * HOUR;
    private static final long NOW = 1_800_000_000_000L;

    private static void delivery(long age, boolean accepted, boolean replayAlert) {
        long posted = NOW - age;
        if (PaymentWindow.eventTime(posted, posted, NOW) != (accepted ? posted : 0)
                || PaymentWindow.shouldAlert(posted, NOW, false) != accepted
                || PaymentWindow.shouldAlert(posted, NOW, true) != replayAlert)
            throw new AssertionError("Unexpected delivery policy for age " + age);
    }

    private static void event(long when, long expected) {
        if (PaymentWindow.eventTime(when, NOW, NOW) != expected)
            throw new AssertionError("Unexpected event time for when " + when);
    }

    public static void main(String[] args) {
        delivery(-60_001, false, false);
        delivery(-60_000, true, true);
        delivery(0, true, true);
        delivery(2 * HOUR, true, true);
        delivery(2 * HOUR + 1, true, false);
        delivery(DAY, true, false);
        delivery(DAY + 1, false, false);
        delivery(NOW, false, false);
        event(0, NOW);
        event(-1, NOW);
        event(NOW + 1, NOW);
        event(NOW - 3 * HOUR, NOW - 3 * HOUR);
        event(NOW - 7 * DAY, NOW - 7 * DAY);
        event(NOW - 7 * DAY - 1, 0);
        System.out.println("PaymentWindow OK");
    }
}
