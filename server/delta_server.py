"""记账 v2 · 家庭局域网 HTTPS 增量同步，仅写 PostgreSQL。"""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import subprocess
import sys
import time

from psycopg.conninfo import make_conninfo

if __package__:
    from . import ledger_server as http
    from .delta_store import DeltaStore, Problem
else:
    import ledger_server as http
    from delta_store import DeltaStore, Problem


def init(home, interface, credentials, port=9443):
    bind = ipaddress.ip_interface(interface)
    if (bind.version != 4 or not 1 <= port <= 65535 or
            not any(bind.network.subnet_of(n) for n in http.NETWORKS)):
        raise ValueError("请提供家庭内网 IPv4 地址及前缀长度")
    if home.exists() and any(home.iterdir()):
        raise ValueError("配置目录非空，不能覆盖")
    home.mkdir(parents=True, mode=0o700, exist_ok=True)
    home.chmod(0o700)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:3072", "-nodes",
                    "-sha256", "-days", "3650", "-subj", "/CN=Home Ledger",
                    "-addext", "basicConstraints=critical,CA:FALSE",
                    "-addext", "extendedKeyUsage=serverAuth", "-addext", f"subjectAltName=IP:{bind.ip}",
                    "-keyout", home / "key.pem", "-out", home / "cert.pem"],
                   check=True, capture_output=True)
    http.durable_write(home / "auth.json", b"{}")
    http.durable_write(home / "config.json", http.encode({
        "interface": str(bind), "port": port, "credentials": str(credentials.resolve())}))


def pair_heads(body, name):
    obj = body.get(name)
    if not isinstance(obj, dict) or set(obj) != {"p", "c"} or not all(
            h is None or isinstance(h, str) and re.fullmatch("[a-f0-9]{64}", h)
            for h in obj.values()):
        raise Problem(400, "手机同步记录格式错误")
    return obj


class Store:
    def __init__(self, home, database=None):
        self.home = home
        cfg = json.loads((home / "config.json").read_text())
        bind = ipaddress.ip_interface(cfg["interface"])
        if bind.version != 4 or not any(bind.network.subnet_of(n) for n in http.NETWORKS):
            raise ValueError("只允许家庭内网")
        self.address, self.network, self.port = str(bind.ip), bind.network, cfg["port"]
        if database is None:
            cred = json.loads(Path(cfg["credentials"]).read_text())
            dsn = make_conninfo(host="/var/run/postgresql", port=5432, dbname="ds_db",
                                user=cred.get("user", "root"), password=cred["password"],
                                connect_timeout=5, application_name="home_ledger",
                                options="-c statement_timeout=12000 -c lock_timeout=5000")
            database = DeltaStore(dsn)
        self.db = database

    @contextmanager
    def locked(self):
        # Pair, revoke and commit share this cross-process lock, including the CLI.
        with (self.home / "auth.lock").open("ab") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield json.loads((self.home / "auth.json").read_text())

    def set_auth(self, data):
        http.durable_write(self.home / "auth.json", http.encode(data))

    def new_code(self):
        der = ssl.PEM_cert_to_DER_cert((self.home / "cert.pem").read_text("ascii"))
        code = secrets.token_hex(12)
        with self.locked() as auth:
            auth.update(code=http.digest(code).hex(), expires=int(time.time()) + 600)
            self.set_auth(auth)
        return hashlib.sha256(der).hexdigest()[:24] + code

    def revoke(self):
        with self.locked():
            self.set_auth({})

    def pair(self, body):
        code, empty = body.get("code"), body.get("empty")
        if type(empty) is not bool or not isinstance(code, str) or not re.fullmatch("[a-f0-9]{24}", code):
            raise Problem(400, "请核对配对码和账本状态")
        heads, inflight = pair_heads(body, "heads"), pair_heads(body, "inflight")
        with self.locked() as auth:
            if auth.get("expires", 0) <= time.time() or not secrets.compare_digest(
                    auth.get("code", ""), http.digest(code).hex()):
                raise Problem(401, "配对码不正确、已使用或已过期")
            current = self.db.heads()
            for book, head in current.items():
                if not empty and head != heads[book] and (head is None or head != inflight[book]):
                    raise Problem(409, "手机和服务器的账本不一致，已停止配对以保护两端数据")
            token = secrets.token_hex(32)
            self.set_auth({"token": http.digest(token).hex()})
            return {"token": token, "heads": current}

    def authenticated(self, token, raw=None):
        with self.locked() as auth:
            if not secrets.compare_digest(auth.get("token", ""), http.digest(token).hex()):
                raise Problem(401, "设备未授权或已更换，请重新配对")
            return self.db.restore() if raw is None else self.db.apply(raw)


class Handler(http.Handler):
    def dispatch(self):
        store = self.server.store
        raw = self.payload() if self.command != "GET" else None
        if self.path == "/v2/pair" and self.command == "POST":
            return store.pair(self.body(raw))
        if self.path != "/v2/ledger" or self.command not in ("GET", "PUT"):
            raise Problem(404, "未找到对应的接口")
        headers = self.headers.get_all("Authorization", [])
        if len(headers) != 1 or not re.fullmatch("Bearer [a-f0-9]{64}", headers[0]):
            raise Problem(401, "请先配对并提供设备凭证")
        if raw is not None and self.headers.get_content_type() != "application/json":
            raise Problem(415, "请使用 application/json")
        return store.authenticated(headers[0][7:], raw)

    def handle_api(self):
        try:
            response = self.dispatch()
        except (Problem, http.Problem) as err:
            self.reply(err.status, {"error": str(err)})
        except Exception as err:
            # Never echo payloads, SQL diagnostics, credentials or private notes.
            print("同步暂时失败", type(err).__name__, file=sys.stderr, flush=True)
            self.reply(503, {"error": "服务器暂时无法保存，请稍后重试"})
        else:
            self.reply(200, response)

    do_GET = do_PUT = do_POST = handle_api


class Server(http.Server):
    def __init__(self, store):
        super().__init__(store, handler=Handler, port=store.port)

    def verify_request(self, request, client_address):
        return ipaddress.ip_address(client_address[0]) in self.store.network

    def service_actions(self):
        # v2 retains only the current rows in PostgreSQL.
        pass


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=Path.home() / ".config/ledger-sync")
    tasks = parser.add_subparsers(dest="task", required=True)
    setup = tasks.add_parser("init")
    setup.add_argument("interface", help="家庭内网地址及前缀，如 192.168.1.50/24")
    setup.add_argument("--port", type=int, default=9443)
    setup.add_argument("--credentials", type=Path,
                       default=Path.home() / ".config/jzzx/postgresql/ds_db.json")
    for name in ("serve", "code", "status", "revoke"):
        tasks.add_parser(name)
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    if args.task == "init":
        init(home, args.interface, args.credentials, args.port)
        return
    store = Store(home)
    if args.task == "serve":
        store.db.heads()
        with Server(store) as server:
            print(f"记账增量同步已启动 {store.address}:{store.port}", flush=True)
            server.serve_forever()
    elif args.task == "code":
        print(store.new_code())
    elif args.task == "revoke":
        store.revoke()
    elif args.task == "status":
        with store.locked() as auth:
            print(f"{store.address}:{store.port}", "已配对" if auth.get("token") else "未配对")
            for book, head in store.db.heads().items():
                print(book, "已同步" if head else "未同步")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as error:
        sys.exit(f"请核对服务配置、数据库连接和权限。{type(error).__name__}")
