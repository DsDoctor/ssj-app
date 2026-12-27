"""记账 · 单手机家庭同步服务，Python 3.11+（Linux）。"""
import argparse
from contextlib import contextmanager
from datetime import date, datetime
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time


PORT = 9443
MAX_SNAPSHOT = 8 * 1024 * 1024
MAX_BODY = 20 * 1024 * 1024
MAX_REVISION = 2**63 - 1
NETWORKS = [ipaddress.ip_network(n) for n in ("192.168.0.0/16", "172.16.0.0/12", "10.0.0.0/8")]


class Problem(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def private_ip(address):
    ip = ipaddress.ip_address(address)
    return any(ip in n for n in NETWORKS)


def digest(value):
    return hashlib.sha256(value.encode("ascii")).digest()


def reject_constant(_):
    raise ValueError("无效的 JSON 数字")


def parse_object(text):
    try:
        value = json.loads(text, parse_constant=reject_constant)
    except (ValueError, RecursionError) as exc:
        raise Problem(400, "无法解析 JSON 数据") from exc
    if not isinstance(value, dict):
        raise Problem(400, "应提交 JSON 对象")
    return value


def snapshot(body):
    revision, data = body.get("revision"), body.get("data")
    if type(revision) is not int or not 0 < revision <= MAX_REVISION:
        raise Problem(400, "版本号必须为正整数")
    if not isinstance(data, str):
        raise Problem(400, "缺少账本快照字符串")
    try:
        if len(data.encode("utf-8")) > MAX_SNAPSHOT:
            raise Problem(413, "账本快照超过 8 MiB")
    except UnicodeError as exc:
        raise Problem(400, "快照包含无效字符") from exc
    obj = parse_object(data)
    if (type(obj.get("schema")) is not int or obj["schema"] != 1
            or not isinstance(obj.get("entries"), list)
            or not isinstance(obj.get("categories"), list)
            or ("companyEnabled" in obj and not isinstance(obj["companyEnabled"], bool))):
        raise Problem(400, "不支持的账本快照格式")
    return revision, data  # 永远保留手机提交的完整字符串，重试按原文比对。


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def durable_write(destination, content):
    """备份临时文件与目标位于同一目录。写入失败时保留已有文件。"""
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            os.replace(temp, destination)
            directory = os.open(destination.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            temp.unlink(missing_ok=True)


def init(home, address, backups=None):
    if not private_ip(address):
        raise ValueError("请指定家庭局域网 IPv4 地址，范围为 10/8、172.16/12 或 192.168/16")
    if home.exists() and any(home.iterdir()):
        raise ValueError("数据目录非空，请核对位置，禁止覆盖已有配置和账本")
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    backups = (backups or home / "backups").expanduser().resolve()
    if backups == home.resolve():
        raise ValueError("备份目录应与数据目录分开")
    backups.mkdir(mode=0o700, parents=True, exist_ok=True)
    # 配置文件兼容 OpenSSL 和 LibreSSL，不依赖主机的默认证书模板。
    with tempfile.NamedTemporaryFile("w", dir=home) as conf:
        conf.write("[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n"
                   "[dn]\nCN=Home Ledger\n[ext]\nbasicConstraints=critical,CA:FALSE\n"
                   "keyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n"
                   f"subjectAltName=IP:{address}\n")
        conf.flush()
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:3072", "-nodes",
                        "-sha256", "-days", "3650", "-config", conf.name,
                        "-keyout", home / "key.pem", "-out", home / "cert.pem"],
                       check=True, capture_output=True)
    with sqlite3.connect(home / "ledger.db") as db:
        db.executescript("""
            CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
            INSERT INTO ledger VALUES (1, 0, '');
            CREATE TABLE device (id INTEGER PRIMARY KEY CHECK(id=1), bearer BLOB, code BLOB, expires INTEGER);
            INSERT INTO device VALUES (1, NULL, NULL, NULL);
        """)
    db.close()
    durable_write(home / "config.json", encode({"address": address, "backups": str(backups)}))


class Store:
    def __init__(self, home):
        self.home = home
        self.config = json.loads((home / "config.json").read_text("utf-8"))
        self.address = self.config["address"]
        if not private_ip(self.address):
            raise ValueError("只能在家庭局域网地址上监听")
        self.backups = Path(self.config["backups"])

    @contextmanager
    def transaction(self, write=False):
        # 不意外创建一个空数据库。设备更换与写入在同一把 SQLite 写锁下串行。
        db = sqlite3.connect((self.home / "ledger.db").resolve().as_uri() + "?mode=rw", uri=True)
        try:
            with db:
                db.execute("PRAGMA synchronous=FULL")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
        finally:
            db.close()

    def new_code(self):
        der = ssl.PEM_cert_to_DER_cert((self.home / "cert.pem").read_text("ascii"))
        code = secrets.token_hex(12)
        with self.transaction(True) as db:
            db.execute("UPDATE device SET code=?, expires=?", (digest(code), int(time.time()) + 600))
        return hashlib.sha256(der).hexdigest()[:24] + code

    def pair(self, body):
        code, empty = body.get("code"), body.get("empty")
        if (type(empty) is not bool or not isinstance(code, str)
                or not re.fullmatch("[0-9a-f]{24}", code)):
            raise Problem(400, "请检查配对码和手机账本状态")
        with self.transaction(True) as db:
            expected, expires = db.execute("SELECT code, expires FROM device").fetchone()
            if not expected or expires <= time.time() or not secrets.compare_digest(expected, digest(code)):
                raise Problem(401, "配对码不正确、已使用或已过期")
            revision, = db.execute("SELECT revision FROM ledger").fetchone()
            if revision and not empty:
                raise Problem(409, "手机和服务器都有账本，已停止配对以保护两端数据")
            token = secrets.token_hex(32)
            db.execute("UPDATE device SET bearer=?, code=NULL, expires=NULL", (digest(token),))
        return {"token": token, "revision": revision}

    @staticmethod
    def authorize(db, token):
        current, = db.execute("SELECT bearer FROM device").fetchone()
        if not current or not secrets.compare_digest(current, digest(token)):
            raise Problem(401, "设备未授权或已更换，请重新配对")

    def get(self, token):
        with self.transaction() as db:
            self.authorize(db, token)
            revision, data = db.execute("SELECT revision, data FROM ledger").fetchone()
        return {"revision": revision, "data": data}

    def put(self, token, body):
        revision, data = snapshot(body)
        with self.transaction(True) as db:
            self.authorize(db, token)
            current, = db.execute("SELECT revision FROM ledger").fetchone()
            if current == revision and data == db.execute("SELECT data FROM ledger").fetchone()[0]:
                return {"revision": current}
            if current >= revision:
                raise Problem(409, "账本版本冲突，服务器记录未被覆盖")
            db.execute("UPDATE ledger SET revision=?, data=?", (revision, data))
        return {"revision": revision}

    def revoke(self):
        with self.transaction(True) as db:
            db.execute("UPDATE device SET bearer=NULL, code=NULL, expires=NULL")

    def backup(self, daily=False):
        """每天首个非空快照，另存手动备份。不复制令牌、配对码或私钥。"""
        if daily:
            dest = self.backups / f"ledger-daily-{date.today().isoformat()}.json"
            if dest.exists():
                return None
        else:
            dest = self.backups / f"ledger-manual-{datetime.now():%Y%m%d-%H%M%S-%f}.json"
        with self.transaction() as db:
            revision, data = db.execute("SELECT revision, data FROM ledger").fetchone()
        if not revision:
            return None
        durable_write(dest, encode({"revision": revision, "data": data}))
        if daily:
            files = sorted(f for f in self.backups.iterdir()
                           if re.fullmatch(r"ledger-daily-\d{4}-\d{2}-\d{2}\.json", f.name))
            for old in files[:-30]:
                old.unlink()
        return dest

    def restore(self, source):
        if source.stat().st_size > MAX_BODY:
            raise ValueError("备份文件过大")
        revision, data = snapshot(parse_object(source.read_text("utf-8")))
        with self.transaction(True) as db:
            current, old_data = db.execute("SELECT revision, data FROM ledger").fetchone()
            next_revision = max(current, revision) + 1
            if next_revision > MAX_REVISION:
                raise ValueError("版本号已用尽")
            if current:
                dest = self.backups / f"ledger-before-restore-{datetime.now():%Y%m%d-%H%M%S-%f}.json"
                durable_write(dest, encode({"revision": current, "data": old_data}))
            db.execute("UPDATE device SET bearer=NULL, code=NULL, expires=NULL")
            db.execute("UPDATE ledger SET revision=?, data=?", (next_revision, data))
        return next_revision


class Handler(BaseHTTPRequestHandler):
    server_version = "Ledger"
    sys_version = ""

    def log_message(self, *args):
        # URL、认证、请求体都不进入日志。
        pass

    def reply(self, status, obj):
        content = encode(obj)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(content)

    def send_error(self, code, message=None, explain=None):
        self.reply(code, {"error": "不支持的请求方法或报文格式"})

    def payload(self):
        sizes = self.headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in self.headers or len(sizes) != 1
                or not re.fullmatch("[0-9]{1,18}", sizes[0])):
            raise Problem(400, "请提供有效的请求长度")
        size = int(sizes[0])
        if size > MAX_BODY:
            raise Problem(413, "请求超过 20 MiB")
        raw = self.rfile.read(size)
        if len(raw) != size:
            raise Problem(400, "请求内容不完整")
        return raw

    def body(self, raw):
        if self.headers.get_content_type() != "application/json":
            raise Problem(415, "请使用 application/json")
        try:
            return parse_object(raw.decode("utf-8"))
        except UnicodeError as exc:
            raise Problem(400, "请使用 UTF-8 编码") from exc

    def dispatch(self):
        store = self.server.store
        # 先接收有长度上限的请求体，防止鉴权失败时连接被未读数据重置。
        raw = self.payload() if self.command != "GET" else b""
        if self.path == "/v1/pair" and self.command == "POST":
            return store.pair(self.body(raw))
        if self.path != "/v1/ledger" or self.command not in ("GET", "PUT"):
            raise Problem(404, "未找到对应的接口")
        headers = self.headers.get_all("Authorization", [])
        if len(headers) != 1 or not re.fullmatch("Bearer [a-f0-9]{64}", headers[0]):
            raise Problem(401, "请先配对并提供设备凭证")
        token = headers[0][7:]
        if self.command == "GET":
            return store.get(token)
        # 在解析较大的请求前先鉴权，写入前仍须在事务内复核。
        with store.transaction() as db:
            store.authorize(db, token)
        return store.put(token, self.body(raw))

    def handle_api(self):
        try:
            response = self.dispatch()
        except Problem as err:
            self.reply(err.status, {"error": str(err)})
        except (sqlite3.Error, OSError) as exc:
            print(f"读写失败 {type(exc).__name__}", file=sys.stderr)
            self.reply(503, {"error": "服务器暂时无法读写，请检查磁盘和权限后重试"})
        else:
            self.reply(200, response)

    do_GET = do_PUT = do_POST = handle_api


class Server(ThreadingHTTPServer):
    def __init__(self, store, handler=Handler, port=None):
        self.store = store
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.load_cert_chain(store.home / "cert.pem", store.home / "key.pem")
        self.slots = threading.BoundedSemaphore(4)
        self.next_backup = 0
        super().__init__((store.address, PORT if port is None else port), handler)

    def verify_request(self, request, client_address):
        return private_ip(client_address[0])

    def process_request(self, request, client_address):
        if self.slots.acquire(blocking=False):
            super().process_request(request, client_address)
        else:
            self.shutdown_request(request)

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(15)
            with self.context.wrap_socket(request, server_side=True) as secured:
                self.finish_request(secured, client_address)
        except OSError:
            pass  # 未完成的握手、超时和手机断开不涉及再次写库。
        finally:
            request.close()
            self.slots.release()

    def service_actions(self):
        if time.monotonic() >= self.next_backup:
            self.next_backup = time.monotonic() + 300
            try:
                dest = self.store.backup(daily=True)
                if dest:
                    print(f"已创建每日备份 {dest}", flush=True)
            except (OSError, sqlite3.Error) as exc:
                print(f"每日备份失败，5 分钟后重试。{exc}", file=sys.stderr)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=Path.home() / ".local/share/ledger",
                        help="配置、证书和账本目录（默认 ~/.local/share/ledger）")
    tasks = parser.add_subparsers(dest="task", required=True)
    setup = tasks.add_parser("init", help="首次创建账本、私钥和自签证书")
    setup.add_argument("address", help="家庭局域网 IPv4 地址")
    setup.add_argument("--backups", type=Path, help="备份专用目录，建议位于另一块盘")
    tasks.add_parser("serve", help="在家庭地址上启动 HTTPS 服务")
    tasks.add_parser("code", help="生成一次性配对码，重新配对成功后旧手机失效")
    tasks.add_parser("status", help="显示当前版本、授权和备份位置")
    tasks.add_parser("backup", help="立即备份，不参与自动清理")
    tasks.add_parser("revoke", help="立即撤销手机和配对码的授权")
    recover = tasks.add_parser("restore", help="从备份恢复并撤销原手机授权")
    recover.add_argument("source", type=Path)
    recover.add_argument("--confirm", required=True, action="store_true", help="确认替换服务器账本")
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    if args.task == "init":
        init(home, args.address, args.backups)
        print(f"记账已初始化，数据目录 {home}")
        return
    store = Store(home)
    url = f"https://{store.address}:{PORT}"
    if args.task == "serve":
        with Server(store) as server:
            print(f"记账服务已启动 {url}", flush=True)
            server.serve_forever()
    elif args.task == "code":
        print("仅将此码输入自己的手机。重新配对成功后，旧手机立即失效，请先核对未同步的记录。")
        print(f"服务地址 {url}\n配对码（10 分钟内有效，仅用一次） {store.new_code()}")
    elif args.task == "status":
        with store.transaction() as db:
            revision, = db.execute("SELECT revision FROM ledger").fetchone()
            paired, = db.execute("SELECT bearer IS NOT NULL FROM device").fetchone()
        print(f"服务地址 {url}\n账本版本 {revision}\n设备{'已' if paired else '未'}配对")
        print(f"备份目录 {store.backups}")
        latest = max(store.backups.glob("ledger-daily-????-??-??.json"), default=None)
        print(f"最近的每日备份 {latest or '暂无'}")
    elif args.task == "backup":
        print(store.backup() or "尚无快照可备份")
    elif args.task == "revoke":
        store.revoke()
        print("已撤销手机和配对码的授权")
    elif args.task == "restore":
        revision = store.restore(args.source)
        print(f"已恢复到新版本 {revision}。设备授权已撤销，请使用空的手机账本重新配对。")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, sqlite3.Error, subprocess.CalledProcessError, Problem) as exc:
        sys.exit(f"操作失败，请核对配置、目录与权限。{exc}")
