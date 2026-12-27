package com.dsdoctor.ledger;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import com.dsdoctor.ledger.SyncPolicy.Result;

/** Local saves are synchronous; only the worker performs network I/O. SQLite holds pending changes and exact retry bytes. */
final class LedgerSync {
    private static final int MAX_SNAPSHOT = 8 * 1024 * 1024;
    private static LedgerSync instance;
    static synchronized LedgerSync get(Context ctx) {
        if (instance == null) instance = new LedgerSync(ctx);
        return instance;
    }

    interface Listener {
        void changed(boolean restored);
        String reconstruct(String data);
    }
    private volatile Listener listener;
    void setListener(Listener l) { listener = l; }
    void removeListener(Listener l) { if (listener == l) listener = null; }
    private void notifyUi(boolean restored) {
        Listener current = listener;
        if (current != null) current.changed(restored);
    }

    private final Context app;
    private final LedgerStore store;
    private final ConnectivityManager network;
    private final boolean preview;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private ScheduledFuture<?> queued;
    private String message = "";
    private java.util.function.Consumer<Boolean> job;
    private final SyncPolicy policy = new SyncPolicy();

    private boolean busy, exclusive;
    // A restored row may be committed while the WebView still holds an empty ledger.
    // Process restart discards that WebView, so only this process needs the guard.
    private boolean awaitingRestoredLoad;
    private int retrySeconds = 15;

    private LedgerSync(Context context) {
        app = context.getApplicationContext();
        store = new LedgerStore(context);
        preview = context.getPackageName().endsWith(".preview");
        network = context.getSystemService(ConnectivityManager.class);
        try {
            network.registerNetworkCallback(new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
                new ConnectivityManager.NetworkCallback() {
                    @Override public void onAvailable(Network n) { wifiAvailable(); }
                });
        } catch (RuntimeException ignored) {
            // App resume and local edits will still wake the persistent queue.
        }
    }

    synchronized String load() {
        try {
            String data = store.load();
            if (data != null) awaitingRestoredLoad = false;
            return data;
        }
        catch (RuntimeException e) { return null; }
    }

    boolean save(String json) { return save(json, null); }

    synchronized boolean save(String json, String paymentId) {
        if (exclusive || awaitingRestoredLoad || !withinLimit(json)) return false;
        try {
            if (!(paymentId == null ? store.save(json) : store.savePayment(json, paymentId))) return false;
        } catch (RuntimeException e) {
            return false;
        }
        // Persist the wake-up before returning to the editor, even with Wi-Fi off.
        if (!busy && !policy.paused()) message = "";
        reconcileJob();
        if (paymentId != null) AlipayListener.cancel(app, paymentId);
        EntryWidget.refresh(app);
        resume();
        return true;
    }

    String paymentStatus() {
        try {
            return AlipayListener.status(app).put("items", store.payments()).toString();
        } catch (JSONException | RuntimeException unavailable) {
            return "{\"error\":true,\"items\":[]}";
        }
    }

    String paymentLogs() {
        try { return store.paymentLogs().toString(); }
        catch (JSONException | RuntimeException unavailable) { return null; }
    }

    String paymentNotice(String id) {
        try { return PaymentNotice.detail(store.paymentNotice(id)); }
        catch (JSONException | RuntimeException unavailable) { return null; }
    }

    boolean clearPaymentLogs() {
        try { store.clearPaymentLogs(); return true; }
        catch (RuntimeException unavailable) { return false; }
    }

    boolean reviewPayment(String id, String kind, long cents) {
        try { return store.reviewPayment(id, kind, cents); }
        catch (RuntimeException unavailable) { return false; }
    }

    boolean dismissPayment(String id, boolean recorded) {
        try {
            if (!store.dismissPayment(id, recorded)) return false;
            AlipayListener.cancel(app, id);
            return true;
        } catch (RuntimeException unavailable) { return false; }
    }

    private static boolean withinLimit(String data) {
        return data != null && !data.isEmpty() && data.length() <= MAX_SNAPSHOT
            && data.getBytes(StandardCharsets.UTF_8).length <= MAX_SNAPSHOT;
    }

    synchronized String status() {
        try {
            LedgerStore.State state = store.state();
            String text = message;
            if (text.isEmpty()) {
                if (!state.paired()) text = "尚未配对";
                else if (state.needsRestore()) text = "服务器有账本，等待恢复";
                else if (state.rejected) text = "服务器未接受变更，请核对账目后再试";
                else if (state.pending()) text = "已在本机保存，等待同步";
                else if (state.revision == 0) text = "已配对，暂无账本";
                else text = "已同步";
            }
            boolean overdue = SyncPolicy.overdue(state.paired(), state.pendingSince, System.currentTimeMillis());
            return new JSONObject().put("paired", state.paired()).put("pending", state.pending())
                .put("attention", policy.attention(state.rejected, overdue)).put("overdue", overdue)
                .put("server", state.server).put("lastSync", state.synced).put("message", text).put("busy", busy)
                .put("needsRestore", state.needsRestore()).toString();
        } catch (RuntimeException | JSONException e) {
            return "{\"paired\":false,\"pending\":false,\"attention\":true,\"overdue\":false,\"lastSync\":0,\"message\":\"无法读取本机账本\",\"busy\":false,\"needsRestore\":false}";
        }
    }

    void pair(String host, String code) {
        start(Action.PAIR, host, code);
    }
    void upload() { start(Action.UPLOAD, "", ""); }
    void restore() { start(Action.RESTORE, "", ""); }

    synchronized void resume() { schedule(500); }

    private synchronized void wifiAvailable() {
        policy.wifiAvailable();
        resume();
    }

    // All entry points share one worker and one outstanding request per book.
    // JobScheduler may start the process without an Activity or a WebView.
    synchronized void background(java.util.function.Consumer<Boolean> callback) {
        worker.execute(() -> {
            synchronized (this) {
                if (busy) { callback.accept(true); return; }
                job = callback;
                start(Action.AUTO, "", "");
                if (!busy) finishJob(false);
            }
        });
    }

    private void finishJob(boolean retry) {
        if (job != null) {
            java.util.function.Consumer<Boolean> done = job;
            job = null;
            done.accept(retry);
        }
    }

    private void reconcileJob() {
        if (job != null) return;
        try {
            LedgerStore.State state = store.state();
            // Keep the persisted wake-up across a network-scoped TLS pause, in
            // case Android reclaims this process before the next Wi-Fi change.
            SyncJob.update(app, !policy.stopped() && state.paired() && state.ready && !state.needsRestore());
        } catch (RuntimeException ignored) { /* Try again on the next wake-up. */ }
    }

    private synchronized void schedule(long delayMillis) {
        if (queued != null) queued.cancel(false);
        queued = worker.schedule(() -> start(Action.AUTO, "", ""), delayMillis, TimeUnit.MILLISECONDS);
    }

    private enum Action { AUTO, UPLOAD, PAIR, RESTORE }

    private synchronized void start(Action action, String host, String code) {
        if (busy) return;
        if (action == Action.AUTO) {
            try {
                LedgerStore.State state = store.state();
                reconcileJob();
                if (policy.stopped() || !state.ready || !state.paired() || state.needsRestore()) return;
                if (policy.paused()) {
                    finishJob(true); // OS backoff only; no requests on the same Wi-Fi.
                    return;
                }
            } catch (RuntimeException e) { return; }
        }
        busy = true;
        exclusive = action == Action.PAIR || action == Action.RESTORE;
        message = action == Action.PAIR ? "正在配对" : action == Action.RESTORE ? "正在恢复" : "正在同步";
        notifyUi(false);
        long generation = policy.generation();
        worker.execute(() -> run(action, host, code, generation));
    }

    private void run(Action action, String host, String code, long generation) {
        String result = "";
        boolean restored = false;
        Result outcome = Result.OK;
        try {
            LedgerStore.State state = store.state();
            if (action == Action.PAIR) {
                pairServer(state, host, code);
            } else {
                if (!state.paired()) throw new Problem("请先配对家庭服务器");
                if (action == Action.RESTORE) {
                    restoreServer(state);
                    restored = true;
                    result = "已恢复服务器账本";
                } else {
                    push(state);
                }
            }
        } catch (HomeWifi.Unavailable e) {
            result = e.getMessage();
            outcome = Result.OFFLINE;
        } catch (Problem | PinnedServer.InvalidCredentials e) {
            result = e.getMessage();
            outcome = e instanceof Rejected ? Result.REJECTED : Result.STOP;
        } catch (SSLException e) {
            result = "未能验证服务器身份，请核对家庭 Wi-Fi 和服务器证书";
            outcome = Result.TLS;
        } catch (GeneralSecurityException e) {
            result = "无法初始化安全连接，请核对配对信息";
            outcome = Result.STOP;
        } catch (IOException e) {
            result = "暂时无法连接，请检查家庭服务器";
            outcome = Result.RETRY;
        } catch (JSONException e) {
            result = "服务器数据格式不正确";
            outcome = Result.STOP;
        } catch (RuntimeException e) {
            result = "操作未完成，请检查本机存储和网络权限";
            outcome = Result.STOP;
        }
        synchronized (this) {
            exclusive = busy = false;
            message = result;
            boolean pushing = action == Action.UPLOAD || action == Action.AUTO;
            policy.finish(outcome, pushing, generation);
            boolean pending;
            try {
                LedgerStore.State current = store.state();
                pending = current.paired() && current.ready && !current.needsRestore();
                if (current.rejected && result.isEmpty()) message = "变更未通过校验，请核对账目后再试";
            } catch (RuntimeException e) { pending = true; }
            if (job != null) finishJob(pending && !policy.stopped());
            else reconcileJob();
            if (pending && !policy.paused()) {
                if ((outcome == Result.RETRY || outcome == Result.OFFLINE) && pushing) {
                    schedule(retrySeconds * 1000L);
                    retrySeconds = Math.min(600, retrySeconds * 2);
                } else {
                    retrySeconds = 15;
                    schedule(100);
                }
            } else if (!pending) retrySeconds = 15;
        }
        notifyUi(restored);
    }

    private void pairServer(LedgerStore.State state, String rawHost, String rawCode) throws GeneralSecurityException, IOException, JSONException, Problem {
        String host, code;
        try {
            host = PinnedServer.address(rawHost);
            code = PinnedServer.pairingCode(rawCode);
        } catch (IllegalArgumentException e) { throw new Problem(e.getMessage()); }
        HomeWifi wifi = HomeWifi.select(network, host, "", preview);
        PinnedServer server = wifi.server(host, code.substring(0, 24));
        String payload = new JSONObject().put("code", code.substring(24)).put("empty", state.revision == 0)
            .put("heads", store.heads()).put("inflight", store.inflight()).toString();
        JSONObject response = checked(server.request("POST", "", payload));
        String token = response.getString("token");
        if (!token.matches("[0-9a-f]{64}"))
            throw new Problem("配对信息冲突，已停止同步");
        store.pair(host, wifi.gateway, server.certificate(), token, response.getJSONObject("heads"));
    }

    private PinnedServer connect(LedgerStore.State state) throws GeneralSecurityException, IOException {
        return HomeWifi.select(network, state.server, state.gateway, preview).server(state.server, state.certificate);
    }

    private void push(LedgerStore.State state) throws GeneralSecurityException, IOException, JSONException, Problem {
        if (state.needsRestore()) throw new Problem("请先恢复服务器账本");
        if (!state.pending()) return;
        PinnedServer server = connect(state);
        if (state.needsRebase) {
            JSONObject baseline = checked(server.request("GET", state.token, null));
            if (!store.reconcile(baseline))
                throw new Problem("两端同步进度不一致，已保留本机变更");
        }
        String rejected = null;
        for (String book : new String[]{"p", "c"}) {
            if (store.rejected(book)) continue;
            String payload = store.nextBatch(book);
            if (payload == null) continue;
            String batch = DeltaQueue.digest(payload);
            PinnedServer.Response reply = server.request("PUT", state.token, payload);
            // Only an explicit transaction rejection permits merging a correction
            // into this batch. Timeouts and ambiguous errors preserve the bytes.
            if (reply.status == 422) {
                store.reject(book, batch);
                rejected = (book.equals("p") ? "个人账" : "公司账") + "未同步，" + error(reply);
                continue;
            }
            JSONObject response = checked(reply);
            if (!book.equals(response.getString("book")) || !batch.equals(response.getString("batch")))
                throw new Problem("同步回执不一致，已保留本机变更");
            store.ack(book, batch, timestamp(response));
        }
        if (store.state().rejected)
            throw new Rejected(rejected == null ? "变更未通过校验，请核对账目后再试" : rejected);
    }

    private void restoreServer(LedgerStore.State state) throws GeneralSecurityException, IOException, JSONException, Problem {
        if (state.revision != 0 || !state.needsRestore()) throw new Problem("为保护本机记录，无法覆盖已有账本");
        JSONObject response = checked(connect(state).request("GET", state.token, null));
        Listener validator = listener;
        String data = validator == null ? null : validator.reconstruct(response.toString());
        if (!withinLimit(data)) throw new Problem("服务器账本格式或大小有误，未写入本机");
        synchronized (this) {
            if (!store.restore(data, response.getJSONObject("heads"), timestamp(response)))
                throw new Problem("账本已变更，未执行恢复");
            awaitingRestoredLoad = true;
        }
        EntryWidget.refresh(app);
    }

    private static long timestamp(JSONObject response) throws JSONException {
        Object stamp = response.get("syncedAt");
        if (!(stamp instanceof Long || stamp instanceof Integer) || response.getLong("syncedAt") <= 0)
            throw new JSONException("同步时间无效");
        return response.getLong("syncedAt");
    }

    private static String error(PinnedServer.Response response) throws JSONException {
        String error = response.body.isEmpty() ? "" : new JSONObject(response.body).optString("error");
        if (!error.matches("[\u3400-\u9fffa-zA-Z0-9 ，。/：、]{1,100}")) return "服务器未接受请求，请检查配对和版本";
        return error;
    }

    private static JSONObject checked(PinnedServer.Response response) throws JSONException, Problem, IOException {
        if (response.status >= 500) throw new IOException();
        if (response.status != 200) throw new Problem(error(response));
        return new JSONObject(response.body);
    }

    private static final class Rejected extends Problem {
        Rejected(String message) { super(message); }
    }

    private static class Problem extends Exception {
        Problem(String message) { super(message); }
    }
}
