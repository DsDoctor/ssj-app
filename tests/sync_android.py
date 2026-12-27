"""Android WebView → SQLite → HTTPS → PostgreSQL → 另一份空手机账本。
设置 LEDGER_TEST_DSN 为可建临时数据库的本机 PostgreSQL 连接。

在仓库根目录执行 python3 tests/sync_android.py --clear-preview 。
只用于本机 emulator-5586，会清空 com.dsdoctor.ledger.preview 测试数据。
"""
import argparse
from contextlib import contextmanager
import html
import json
import os
from pathlib import Path
import shutil
import re
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import secrets
import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import delta_server as api

PACKAGE = "com.dsdoctor.ledger.preview"


def adb(*args):
    return subprocess.check_output(
        ["adb", "-s", "emulator-5586", *args], timeout=30, text=True).strip()


def connect_emulator():
    # Enabling the emulator radio need not rejoin the virtual access point.
    adb("shell", "svc", "wifi", "enable")
    for attempt in range(12):
        time.sleep(1)
        if "inet " in adb("shell", "ip", "-4", "addr", "show", "wlan0"):
            return
        if attempt in (1, 6):
            adb("shell", "cmd", "wifi", "connect-network", "AndroidWifi", "open")
    raise RuntimeError("模拟器没有连上测试 Wi-Fi")


class LocalServer(api.Server):
    def verify_request(self, request, client_address):
        return client_address[0] == "127.0.0.1"


class ProbeStore(api.Store):
    def __init__(self, home, database):
        super().__init__(home, database)
        self.history = []
        self.restores = []
        self.rejected = []

    def authenticated(self, token, raw=None):
        try:
            result = super().authenticated(token, raw)
        except api.Problem as exc:
            self.rejected.append(exc.status)
            raise
        if raw is None:
            self.restores.append(result["heads"])
        else:
            self.history.append(raw)
            if len(self.history) == 1:
                raise api.Problem(503, "模拟提交成功后丢失回执")
        return result


@contextmanager
def start_server(home):
    dsn = os.environ["LEDGER_TEST_DSN"]
    with psycopg.connect(dsn, autocommit=True) as admin:
        if not (admin.info.host.startswith("/") or admin.info.host in ("127.0.0.1", "::1")):
            raise RuntimeError("仅限本机 PostgreSQL")
        name = "ledger_android_" + secrets.token_hex(6)
        ident = sql.Identifier(name)
        admin.execute(sql.SQL("CREATE DATABASE {}").format(ident))
        try:
            target = psycopg.conninfo.make_conninfo(dsn, dbname=name)
            with psycopg.connect(target, autocommit=True) as db:
                db.execute((ROOT / "server/schema.sql").read_text())
            api.init(home, "10.0.2.2/24", home / "unused")
            store = ProbeStore(home, api.DeltaStore(target))
            store.address, store.port = "127.0.0.1", 0
            with LocalServer(store) as server:
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    yield store, server
                finally:
                    server.shutdown()
                    worker.join()
        finally:
            admin.execute(sql.SQL("DROP DATABASE {}").format(ident))


JS = r"""
const log = msg => {
  document.body.textContent = 'LedgerProbe:' + msg
  console.info(document.body.textContent)
}
const a = window.Android
const state = () => JSON.parse(a.syncStatus())
const check = (ok, message) => { if (!ok) throw Error(message + ': ' + JSON.stringify(state())) }
const wait = async (goal, label) => {
  for (let attempt=0; attempt < 600; attempt++) {
    await new Promise(done => setTimeout(done, 50))
    const status = state()
    if (!status.busy && goal(status)) return
  }
  check(false, label)
}
async function probe() {
  if (phase==='tls') {
    const db=JSON.parse(a.load())
    db.entries[0].note='切网后重试'
    check(a.save(JSON.stringify(db)), '未保存测试变更')
    await wait(s=>s.pending && s.attention && s.message.includes('证书'), '证书不符应保留变更并提示')
    log('OK-tls')
    await wait(s=>!s.pending && !s.attention && !s.overdue, '切换网络后应自动恢复')
    return log('OK-resumed')
  }
  if (phase==='offline') {
    const db=JSON.parse(a.load())
    check(state().paired && !state().pending && db.entries.length===6801,'重启后恢复数据不符 '+db.entries.length+' '+state().pending+' '+state().paired)
    db.entries[0].note='离线修改'
    check(a.save(JSON.stringify(db)) && state().pending,'离线修改未排队')
    await wait(s=>s.message.includes('Wi-Fi') && s.pending && !s.attention,'正常离线不应上传或显示警告')
    return log('OK-offline')
  }
  check(a.load()==='', '初始账本不为空')
  if (phase==='restore') {
    check(state().paired && state().needsRestore, '重启后丢失待恢复状态')
    a.restore()
    await wait(s=>s.needsRestore && !s.lastSync, '已撤销的凭证仍可用')
    check(a.load()==='', '撤销凭证后不应写入账本')
  } else {
    check(!state().paired, '初始设备不应已配对')
  }
  let db = Ledger.initial()
  const entry = {id:'test1',book:'p',kind:'out',category:db.categories[0].id,
    subcategory:'p-out-bowl-chopsticks-meal',date:'2026-12-18',cents:1500,note:'早餐🍊',created:1000,updated:1000}
  db.entries.push(entry)
  const save = () => {
    const text = JSON.stringify(db)
    check(Ledger.validate(db) && a.save(text) && a.load()===text, 'SQLite 读写校验失败')
  }
  const ack = () => wait(s=>s.paired && !s.pending && s.lastSync>0, '等待写入确认超时')
  if (phase==='upload') {
    save()
    check(state().pending && !state().paired, '未配对时应保留离线记录')
    a.pair(host, (code[0]==='f'?'0':'f') + code.slice(1))
    await wait(s=>!s.paired && s.message.includes('证书'), '错误证书未被拒绝')
    log('wrong fingerprint rejected')
  }
  a.pair(host,code)
  await wait(s=>s.paired, '配对失败')
  if (phase==='upload') {
    await wait(s=>s.pending && s.message.includes('暂时无法连接'), '未保留回执丢失的请求')
    a.syncNow()
    await ack()
    entry.cents=2200
    entry.updated=2000
    db.entries.push({...entry,id:'test2',note:'删掉此笔'})
    save()
    a.syncNow()
    await ack()
    db.entries.pop()
    db.entries[0] = Ledger.applyRefund(entry,400,3000)
    db = Ledger.removeCategory(db,entry.category,'p-out-dots')
    save()
    await ack()
    a.syncNow()
    await ack()
    log('OK-upload')
  } else {
    check(state().needsRestore && !a.save(JSON.stringify(db)), '未恢复时不应写入空设备')
    if (phase==='pair') return log('OK-pair')
    // Deliberately defer the normal onLedgerRestored → load() callback.
    let notified=false
    window.onLedgerRestored=()=>{ notified=true }
    a.restore()
    await wait(s=>notified && !s.needsRestore && !s.pending && s.lastSync>0, '未恢复')
    check(!a.save(JSON.stringify(Ledger.initial())), '旧页面不应覆盖刚恢复的账本')
    entry.cents=2200
    entry.updated=2000
    db.entries[0] = Ledger.applyRefund(entry,400,3000)
    db = Ledger.removeCategory(db,entry.category,'p-out-dots')
    const restored = Ledger.upgrade(JSON.parse(a.load()))
    check(Ledger.validate(restored) && restored.entries.length === 1 && restored.entries[0].note==='早餐🍊' &&
      !('channel' in restored.entries[0]) && !('refunds' in restored.entries[0]) && Ledger.sum(restored.entries).expense===1800 &&
      restored.entries[0].category==='p-out-dots' &&
      !restored.entries[0].subcategory && !restored.categories.some(c=>c.id===entry.category||c.parent===entry.category),
      '恢复后分类、转移的流水或原文不一致')
    db = restored
    for (let i=0;i<6800;i++) db.entries.push({...db.entries[0],id:'large'+i,note:'大'.repeat(120)})
    check(new TextEncoder().encode(JSON.stringify(db)).length>2097152, '压测数据不足')
    save()
    await ack()
    log('OK-restore')
  }
}
probe().catch(e=>log('ERROR '+e))
"""


def run_phase(folder, store, port, phase):
    assets = folder / "assets"
    assets.mkdir(exist_ok=True)
    shutil.copyfile(ROOT / "web/ledger.js", assets / "ledger.js")
    (assets / "index.html").write_text(
        '<!doctype html><meta charset="UTF-8"><body><script src="ledger.js"></script>'
        '<script src="probe.js"></script>', encoding="utf-8")
    intro = (f"const host='10.0.2.2:{port}', code='{store.new_code()}', "
             f"phase={json.dumps(phase)};\n")
    (assets / "probe.js").write_text(intro + JS, encoding="utf-8")
    subprocess.run(["./android/build.sh"], cwd=folder, check=True, stdout=subprocess.DEVNULL,
                   env=dict(os.environ, TEST_APP="1", WEB_DIR=str(assets)))
    apk = folder / "build/ledger-preview.apk"
    # Prevent Android from relaunching the previous foreground activity during replacement.
    adb("shell", "am", "force-stop", PACKAGE)
    print(adb("install", "-r", str(apk)), flush=True)
    if phase in ("upload","pair") and adb("shell", "pm", "clear", PACKAGE) != "Success":
        raise RuntimeError("未能清空预览包测试数据")
    print(adb("shell", "am", "start", "-W", "-n", PACKAGE+"/com.dsdoctor.ledger.MainActivity"),
          flush=True)
    await_result(phase)


def await_result(phase):
    for _ in range(24):
        time.sleep(0.3)
        try:
            xml = adb("shell", "-tt", "uiautomator", "dump", "/dev/tty")
        except subprocess.CalledProcessError as error:
            # Retry only the disposable UI reader if Android reclaims it under load.
            if error.returncode == 137:
                continue
            raise
        for line in re.findall(r'LedgerProbe:[^"]+', xml):
            line = html.unescape(line)
            print(line, flush=True)
            if "LedgerProbe:ERROR" in line:
                raise RuntimeError(line)
            if "LedgerProbe:OK-" + phase in line:
                return
    raise RuntimeError("模拟器未报告测试结果")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clear-preview", action="store_true", required=True)
    parser.parse_args()
    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("仅限指定模拟器")
    connect_emulator()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        shutil.copytree(ROOT / "android", folder / "android")
        shutil.copytree(ROOT / "web/assets/icons", folder / "web/assets/icons")
        with start_server(folder / "data") as (store, server):
            port = server.server_port
            try:
                run_phase(folder, store, port, "upload")
                assert store.history[0] == store.history[1]
                first, _, company, edit, transfer = map(json.loads, store.history)
                assert first["previous"] is None and company["previous"] is None
                assert first["book"] == "p" and company["book"] == "c"
                assert not any("icon" in c or "color" in c for c in first["categories"])
                assert len(edit["entries"]) == 2 and not edit["categories"]
                assert transfer["delete"]["entries"] == ["test2"] and transfer["entries"][0]["cents"] == 1800
                assert all("refunds" not in req and "refunds" not in req["delete"]
                           for req in (first, company, edit, transfer))
                assert len(transfer["entries"]) == 1 and not transfer["categories"]
                print("已验证首次上传、同批重试、增量写入、删除、分类转移与退款", flush=True)
                run_phase(folder, store, port, "pair")
                store.revoke()
                run_phase(folder, store, port, "restore")
                assert store.rejected == [401], store.rejected
                assert len(store.restores) == 1
                assert len(json.loads(store.history[-1])["entries"]) == 6800
                print("已验证重启、撤销后重配、恢复防覆盖及超过 2 MiB 的增量上传", flush=True)
                # A different Wi-Fi may have a server at the same address.
                # Its independent certificate must be rejected before HTTP.
                away = folder / "away"
                api.init(away, "10.0.2.2/24", away / "unused")
                other = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                other.load_cert_chain(away / "cert.pem", away / "key.pem")
                original = server.context
                before = len(store.history)
                try:
                    server.context = other
                    run_phase(folder, store, port, "tls")
                    assert len(store.history) == before
                    pid = adb("shell", "pidof", PACKAGE)
                    adb("shell", "svc", "wifi", "disable")
                    time.sleep(2)
                finally:
                    server.context = original
                    connect_emulator()
                await_result("resumed")
                assert pid == adb("shell", "pidof", PACKAGE)
                assert len(store.history) == before + 1
                update = json.loads(store.history[-1])["entries"]
                assert len(update) == 1 and update[0]["note"] == "切网后重试"
                print("已验证错误证书阻止上传，切回正确 Wi-Fi 后原进程自动上传一笔并清除提示", flush=True)
                before = len(store.history)
                try:
                    adb("shell", "svc", "wifi", "disable")
                    run_phase(folder, store, port, "offline")
                    assert len(store.history) == before
                    adb("shell", "input", "keyevent", "HOME")
                    time.sleep(2)
                    adb("shell", "am", "kill", PACKAGE)
                    for _ in range(10):
                        if not adb("shell", "pidof", PACKAGE, "||", "true"):
                            break
                        time.sleep(1)
                    else:
                        raise RuntimeError("预览应用进程未退出")
                    print("等待系统后台任务 · " + adb("shell", "cmd", "jobscheduler",
                          "get-job-state", PACKAGE, "19443"), flush=True)
                    connect_emulator()
                    for _ in range(90):
                        if len(store.history) > before:
                            break
                        time.sleep(1)
                    assert len(store.history) == before + 1, "后台任务没有补传"
                    last = json.loads(store.history[-1])
                    assert len(last["entries"]) == 1 and last["entries"][0]["note"] == "离线修改"
                    assert not last["categories"] and "refunds" not in last
                    print("Wi-Fi 恢复后后台自动补传，仅发 1 条修改", flush=True)
                finally:
                    adb("shell", "svc", "wifi", "enable")
            finally:
                adb("shell", "pm", "clear", PACKAGE)


if __name__ == "__main__":
    main()
