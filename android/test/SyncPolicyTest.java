package com.dsdoctor.ledger;

import com.dsdoctor.ledger.SyncPolicy.Result;

/** Plain JVM. No network, phone or server required. */
public final class SyncPolicyTest {
    private static final long START = 1_000_000L, DAY = 86_400_000L;

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    public static void main(String[] args) {
        SyncPolicy sync = new SyncPolicy();
        sync.finish(Result.OFFLINE, true, sync.generation());
        check(!sync.paused());
        check(!SyncPolicy.overdue(true, 0, START + DAY));
        check(!SyncPolicy.overdue(true, START, START + DAY - 1));
        check(SyncPolicy.overdue(true, START, START + DAY));
        check(!SyncPolicy.overdue(false, START, START + DAY));
        check(!sync.attention(false, false));
        check(sync.attention(true, false));
        check(sync.attention(false, true));

        sync.finish(Result.TLS, true, sync.generation());
        check(sync.paused() && !sync.stopped());
        check(sync.attention(false, false));
        sync.wifiAvailable();
        check(!sync.paused());
        sync.finish(Result.OK, true, sync.generation());
        check(!sync.attention(false, false));

        // Wi-Fi changes before the failed request completes.
        long startedOn = sync.generation();
        sync.wifiAvailable();
        sync.finish(Result.TLS, true, startedOn);
        check(!sync.paused());
        sync.finish(Result.TLS, true, sync.generation());
        check(sync.paused());

        // Credential errors, conflicts and invalid receipts need manual action.
        sync.finish(Result.STOP, true, sync.generation());
        sync.wifiAvailable();
        check(sync.stopped() && sync.paused());
        sync.finish(Result.OFFLINE, false, sync.generation());
        check(sync.stopped() && sync.attention(false, false));
        sync.finish(Result.OK, false, sync.generation());
        check(!sync.paused());
        sync.finish(Result.RETRY, true, sync.generation());
        check(!sync.paused() && sync.attention(false, false));
        sync.finish(Result.REJECTED, true, sync.generation());
        check(!sync.paused() && sync.attention(true, false));
        check(!sync.attention(false, false)); // a local undo cleared the rejected row
        System.out.println("OK · TLS 暂停与切网恢复、冲突保护、离线及 24 小时提示");
    }
}
