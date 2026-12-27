package com.dsdoctor.ledger;

/** One worker, under the LedgerSync lock. Only a new Wi-Fi can lift a TLS pause. */
final class SyncPolicy {
    enum Result { OK, OFFLINE, RETRY, TLS, REJECTED, STOP }
    private long wifiGeneration;
    private boolean waitingForWifi, stopped, failed;

    void wifiAvailable() {
        wifiGeneration++;
        waitingForWifi = false;
    }

    long generation() { return wifiGeneration; }
    boolean stopped() { return stopped; }
    boolean paused() { return waitingForWifi || stopped; }

    void finish(Result result, boolean pushing, long startGeneration) {
        // A 422 is tracked by the queue itself. Reverting the rejected edit can
        // empty the queue, leaving no subsequent upload to clear a stale alert.
        failed = result != Result.OK && result != Result.OFFLINE && result != Result.REJECTED;
        // A failed pairing attempt must not release a pause on the existing peer.
        if (pushing || result == Result.OK) {
            stopped = result == Result.STOP;
            // A different network may have arrived during the failed handshake.
            waitingForWifi = result == Result.TLS && wifiGeneration == startGeneration;
        }
    }

    static boolean overdue(boolean paired, long pendingSince, long now) {
        return paired && pendingSince > 0 && now - pendingSince >= 86_400_000L;
    }

    boolean attention(boolean rejected, boolean overdue) {
        return failed || paused() || rejected || overdue;
    }
}
