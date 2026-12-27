"""仅在临时目录和 127.0.0.1 随机端口运行。"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
from http.client import HTTPSConnection
import json
import io
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

if __package__:
    from . import ledger_server as app
else:
    import ledger_server as app


def record(version, note="小票\n🍊"):
    data = {"schema": 1, "entries": [{"note": note}], "categories": [], "unknown": {"later": 2}}
    return {"revision": version, "data": json.dumps(data, ensure_ascii=False, indent=2)}


class LocalServer(app.Server):
    def verify_request(self, request, client_address):
        return client_address[0] == "127.0.0.1"


@contextmanager
def running(store):
    with patch.object(store, "address", "127.0.0.1"), patch.object(app, "PORT", 0):
        with LocalServer(store) as server:
            worker = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
            worker.start()
            try:
                yield server.server_port
            finally:
                server.shutdown()
                worker.join()


class ServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = tempfile.TemporaryDirectory()
        cls.addClassCleanup(base.cleanup)
        cls.template = Path(base.name) / "initial"
        app.init(cls.template, "192.168.50.11")

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.home = Path(root.name) / "ledger"
        shutil.copytree(self.template, self.home)
        self.store = app.Store(self.home)
        self.store.backups = self.home / "backups"
        self.port = self.enterContext(running(self.store))
        self.tls = ssl.create_default_context(cafile=str(self.home / "cert.pem"))
        # 证书上的地址为私网地址，测试绑定回环。另校验配对码中的证书指纹。
        self.tls.check_hostname = False

    def call(self, method, body=None, token=None, status=200, headers=None, path=None):
        client = HTTPSConnection("127.0.0.1", self.port, context=self.tls, timeout=10)
        head = {"Content-Type": "application/json; charset=UTF-8", **(headers or {})}
        if token is not None:
            head["Authorization"] = "Bearer " + token
        if body is not None and not isinstance(body, bytes):
            body = app.encode(body)
        if path is None:
            path = "/v1/pair" if method == "POST" else "/v1/ledger"
        try:
            client.connect()
            fingerprint = hashlib.sha256(client.sock.getpeercert(True)).hexdigest()
            client.request(method, path, body, head)
            response = client.getresponse()
            self.assertEqual("application/json", response.headers.get_content_type())
            result = json.loads(response.read().decode())
            self.assertEqual(status, response.status, str(result)[:150])
            if status != 200:
                self.assertEqual({"error"}, set(result))
                self.assertRegex(result["error"], "[一-龥]")
            if "token" in result:
                self.assertEqual(self.code[:24], fingerprint[:24])
            return result
        finally:
            client.close()

    def pair(self):
        self.code = self.store.new_code()
        self.assertRegex(self.code, "^[a-f0-9]{48}$")
        return self.call("POST", {"code": self.code[24:], "empty": True})["token"]

    def test_cli_backup_recovery(self):
        root = self.home.parent
        target = root / "新服务"
        backups = root / "第二块盘"

        def command(*args):
            return subprocess.check_output(
                [sys.executable, "-B", app.__file__, "--home", target, *args], text=True).strip()

        command("init", "10.1.0.50", "--backups", backups)
        store = app.Store(target)
        self.assertEqual(0, (target / "key.pem").stat().st_mode & 0o077)
        self.assertIn("账本版本 0", command("status"))
        code = command("code").split()[-1]
        token = store.pair({"empty": False, "code": code[24:]})["token"]
        store.put(token, record(6))
        manual = Path(command("backup"))
        self.assertEqual(manual.parent, backups.resolve())
        self.assertEqual(0, manual.stat().st_mode & 0o077)
        command("revoke")
        self.assertIn("未配对", command("status"))
        command("restore", manual, "--confirm")
        self.assertIn("账本版本 7", command("status"))

    def test_private_ip_only(self):
        for ip in ("127.0.0.1", "0.0.0.0", "::1", "172.32.16.1", "203.0.113.1", "169.254.1.1"):
            self.assertFalse(app.private_ip(ip))
        for ip in ("192.168.0.1", "10.0.1.2", "172.31.255.1"):
            self.assertTrue(app.private_ip(ip))
        with self.assertRaises(ValueError):
            app.init(self.home, "192.168.50.11")

    def test_lost_reply_revision_and_reopen(self):
        token = self.pair()
        self.assertEqual({"revision": 0, "data": ""}, self.call("GET", token=token))
        first = record(7)
        for _ in range(2):
            self.assertEqual({"revision": 7}, self.call("PUT", first, token))
        self.call("PUT", record(6), token, 409)
        self.call("PUT", record(7, "另一笔"), token, 409)
        self.call("PUT", {**first, "data": first["data"] + " "}, token, 409)
        self.assertEqual(first, self.call("GET", token=token))
        self.assertEqual(first, app.Store(self.home).get(token))
        self.assertEqual({"revision": 11}, self.call("PUT", record(11), token))
        self.assertEqual(record(11), self.call("GET", token=token))

    def test_legacy_company_flag_and_direct_switch_snapshots(self):
        token = self.pair()
        for revision, enabled in enumerate((False, True), start=1):
            fields = json.loads(record(revision)["data"])
            fields["companyEnabled"] = enabled
            legacy = {"revision": revision, "data": json.dumps(fields, ensure_ascii=False, indent=2)}
            self.call("PUT", legacy, token)
            self.call("PUT", legacy, token)
            self.call("PUT", record(revision), token, 409)
            self.assertEqual(legacy, self.call("GET", token=token))
        updated = record(3)
        self.call("PUT", updated, token)
        self.assertEqual(updated, self.call("GET", token=token))

    def test_expiry_rotation_and_two_sided_conflict(self):
        with patch.object(app.time, "time", return_value=100):
            code = self.store.new_code()
        with patch.object(app.time, "time", return_value=700):
            self.call("POST", {"code": code[24:], "empty": True}, status=401)
        token = self.pair()
        self.call("POST", {"code": self.code[24:], "empty": True}, status=401)
        self.call("PUT", record(9), token)
        old = self.store.new_code()
        self.code = self.store.new_code()
        self.call("POST", {"code": old[24:], "empty": True}, status=401)
        self.call("POST", {"code": self.code[24:], "empty": False}, status=409)
        self.assertEqual(record(9), self.call("GET", token=token))
        reply = self.call("POST", {"code": self.code[24:], "empty": True})
        self.assertEqual(9, reply["revision"])
        self.call("GET", token=token, status=401)
        self.call("PUT", record(77), token, 401)
        self.assertEqual(record(9), self.call("GET", token=reply["token"]))
        self.store.revoke()
        self.call("GET", token=reply["token"], status=401)

    def test_reject_malformed_requests(self):
        self.call("GET", status=401)
        self.call("PUT", record(1), status=401)
        self.call("GET", status=404, path="/v1/unknown")
        self.call("POST", {}, status=415, headers={"Content-Type": "text/plain"})
        self.call("POST", b"", status=413, headers={"Content-Length": str(app.MAX_BODY + 1)})
        for body in (b"\xff", b"[1]", b'{"empty":NaN}', b"{", {"code": "0"*24, "empty": 1}):
            self.call("POST", body, status=400)
        token = self.pair()
        for revision in (True, -1, 0, 1.0, 2**63):
            self.call("PUT", record(revision), token, 400)
        for data in ({}, "", "[]", "{\"schema\":1}", '\ud800', None):
            self.call("PUT", {"revision": 1, "data": data} if data != '\ud800'
                      else b'{"revision":1,"data":"\\ud800"}', token, 400)
        for k, v in (("entries", 1), ("companyEnabled", 0), ("companyEnabled", None),
                     ("companyEnabled", "false"), ("categories", {}), ("schema", True)):
            fields = json.loads(record(1)["data"])
            fields[k] = v
            self.call("PUT", {"revision": 1, "data": json.dumps(fields)}, token, 400)
        self.assertEqual(0, self.call("GET", token=token)["revision"])

    def test_size_in_utf8_bytes(self):
        token = self.pair()
        data = record(1)["data"]
        data += " " * (app.MAX_SNAPSHOT - len(data.encode()))
        self.call("PUT", {"revision": 1, "data": data + " "}, token, 413)
        self.call("PUT", {"revision": 1, "data": data}, token)
        self.assertEqual(data, self.call("GET", token=token)["data"])

    def test_concurrent_put_and_disk_error(self):
        token = self.pair()

        def put(index):
            try:
                self.store.put(token, record(1, str(index)))
                return 1
            except app.Problem as exc:
                self.assertEqual(409, exc.status)
                return 0

        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(1, sum(pool.map(put, range(8))))
        with patch.object(self.store, "put", side_effect=sqlite3.OperationalError("disk full")), \
                patch("sys.stderr", new_callable=io.StringIO):
            self.call("PUT", record(2), token, 503)
        self.assertEqual(1, self.call("GET", token=token)["revision"])

    def test_backup_retention_and_restore(self):
        token = self.pair()
        self.assertIsNone(self.store.backup())
        self.call("PUT", record(1), token)
        backups = self.store.backups
        for day in range(1, 32):
            (backups / f"ledger-daily-2020-01-{day:02d}.json").touch()
        daily = self.store.backup(True)
        self.assertIsNone(self.store.backup(True))
        self.assertEqual(30, len(list(backups.glob("ledger-daily-*.json"))))
        self.assertEqual(json.loads(daily.read_text()), record(1))
        manual = self.store.backup()
        self.call("PUT", record(8, "更新"), token)
        self.assertEqual(9, self.store.restore(manual))
        previous, = backups.glob("ledger-before-restore-*.json")
        self.assertEqual(record(8, "更新"), json.loads(previous.read_text()))
        self.call("GET", token=token, status=401)
        token = self.pair()
        self.assertEqual({**record(1), "revision": 9}, self.call("GET", token=token))
        with patch.object(app, "durable_write", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.restore(manual)
        self.assertEqual(9, self.call("GET", token=token)["revision"])


if __name__ == "__main__":
    unittest.main()
