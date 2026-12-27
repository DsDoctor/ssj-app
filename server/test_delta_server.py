"""v2 HTTPS tests. Use a temporary certificate, loopback port and mock PostgreSQL store."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.client import HTTPSConnection
import io
import ipaddress
import json
from pathlib import Path
import shutil
import ssl
import tempfile
import threading
import unittest
from unittest.mock import create_autospec, patch

if __package__:
    from . import delta_server as app
    from .delta_store import parse_batch
else:
    import delta_server as app
    from delta_store import parse_batch


EMPTY = {"p": None, "c": None}
ROWS = [{"id": "out", "name": "餐饮", "kind": "out"},
        {"id": "in", "name": "工资", "kind": "in"}]
BATCH = json.dumps({"book": "p", "previous": None, "categories": ROWS,
                    "entries": [], "refunds": [], "delete": {
                        "categories": [], "entries": [], "refunds": []}},
                   ensure_ascii=False, indent=2).encode()
ACK = {"book": "p", "batch": hashlib.sha256(BATCH).hexdigest(), "syncedAt": 12345}


class DeltaServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.template = Path(tmp.name) / "initial"
        app.init(cls.template, "192.168.12.90/24", Path(tmp.name) / "unused.json")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "ledger"
        shutil.copytree(self.template, self.home)
        self.db = create_autospec(app.DeltaStore, instance=True, spec_set=True)
        self.db.heads.return_value = EMPTY
        self.db.apply.return_value = ACK
        self.db.restore.return_value = {"heads": EMPTY, "syncedAt": 0, "books": [
            {"book": b, "categories": [], "entries": [], "refunds": []} for b in EMPTY]}
        # A second Store represents a separate invocation of the code/revoke CLI.
        self.cli = app.Store(self.home, self.db)
        service = app.Store(self.home, self.db)
        service.address, service.port = "127.0.0.1", 0
        service.network = ipaddress.ip_network("127.0.0.1/32")
        self.server = self.enterContext(app.Server(service))
        worker = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)
        self.tls = ssl.create_default_context(cafile=str(self.home / "cert.pem"))
        # The trusted test certificate names the private LAN address, not loopback.
        self.tls.check_hostname = False

    def request(self, method, body=None, token=None, status=200, path=None, headers=None):
        if path is None:
            path = "/v2/pair" if method == "POST" else "/v2/ledger"
        if body is not None and not isinstance(body, bytes):
            body = app.http.encode(body)
        head = {"Content-Type": "application/json; charset=utf-8", **(headers or {})}
        if token is not None:
            head["Authorization"] = "Bearer " + token
        client = HTTPSConnection("127.0.0.1", self.server.server_port, timeout=5, context=self.tls)
        try:
            client.connect()
            if method == "POST":
                fingerprint = hashlib.sha256(client.sock.getpeercert(True)).hexdigest()
                self.assertEqual(fingerprint[:24], self.prefix)
            client.request(method, path, body, head)
            response = client.getresponse()
            payload = json.loads(response.read())
            self.assertEqual(response.status, status)
            self.assertEqual(response.headers.get_content_type(), "application/json")
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            if status != 200:
                self.assertEqual(set(payload), {"error"})
                self.assertRegex(payload["error"], "[一-龥]")
            return payload
        finally:
            client.close()

    def pairing(self, **changes):
        code = self.cli.new_code()
        self.assertRegex(code, r"^[0-9a-f]{48}$")
        self.prefix = code[:24]
        return {"code": code[24:], "empty": False, "heads": EMPTY, "inflight": EMPTY} | changes

    def pair(self):
        return self.request("POST", self.pairing())["token"]

    def test_byte_exact_upload_receipt_and_restore(self):
        token = self.pair()
        self.assertRegex(token, r"^[0-9a-f]{64}$")
        for _ in range(2):
            self.assertEqual(self.request("PUT", BATCH, token), ACK)
            self.db.apply.assert_called_with(BATCH)
        saved = self.db.restore.return_value
        saved["heads"] = EMPTY | {"p": ACK["batch"]}
        saved["syncedAt"] = ACK["syncedAt"]
        saved["books"][0]["categories"] = ROWS
        self.assertEqual(self.request("GET", token=token), saved)
        self.assertEqual(json.loads((self.home / "auth.json").read_text()),
                         {"token": hashlib.sha256(token.encode()).hexdigest()})
        self.assertFalse((self.home / "backups").exists())

    def test_single_use_expiry_rotation_and_revocation(self):
        with patch.object(app.time, "time", return_value=100):
            expired = self.pairing()
        with patch.object(app.time, "time", return_value=700):
            self.request("POST", expired, status=401)
        older, fresh = self.pairing(), self.pairing()
        self.request("POST", older, status=401)
        token = self.request("POST", fresh)["token"]
        self.request("POST", fresh, status=401)
        unused = self.pairing()
        self.request("GET", token=token)
        self.cli.revoke()
        self.request("POST", unused, status=401)
        self.request("GET", token=token, status=401)
        self.request("PUT", BATCH, token, 401)
        self.db.apply.assert_not_called()

    def test_conflict_keeps_previous_authorization_and_allows_recovery(self):
        old = self.pair()
        current = {"p": "1" * 64, "c": "2" * 64}
        self.db.heads.return_value = current
        for book in current:
            stale = self.pairing(heads=current | {book: "3" * 64})
            self.request("POST", stale, status=409)
            self.request("GET", token=old)
        # A commit with a lost reply can be recognized by the frozen batch hash.
        retry = self.pairing(heads=current | {"c": "3" * 64}, inflight=EMPTY | {"c": current["c"]})
        reply = self.request("POST", retry)
        self.assertEqual(reply["heads"], current)
        self.request("GET", token=old, status=401)
        self.request("PUT", BATCH, old, 401)
        self.request("GET", token=reply["token"])
        self.request("POST", self.pairing(heads=current))
        self.request("POST", self.pairing(empty=True))
        # A missing server head is not an acknowledgement of an absent in-flight batch.
        self.db.heads.return_value = EMPTY
        self.request("POST", self.pairing(heads=current), status=409)
        self.db.apply.assert_not_called()

    def test_bad_headers_paths_and_pairing_inputs(self):
        valid = self.pairing()
        for payload in (b"\xff", b"[]", b'{"empty":NaN}', b"{", {}, valid | {"empty": 1},
                        valid | {"code": "0" * 23}, valid | {"heads": {"p": None}},
                        valid | {"heads": EMPTY | {"other": None}},
                        valid | {"inflight": EMPTY | {"c": "bad"}}):
            self.request("POST", payload, status=400)
        self.request("POST", valid, status=415, headers={"Content-Type": "text/plain"})
        self.request("POST", b"", status=413, headers={"Content-Length": str(app.http.MAX_BODY + 1)})
        self.request("POST", b"", status=400, headers={"Transfer-Encoding": "chunked"})
        self.db.heads.assert_not_called()
        token = self.request("POST", valid)["token"]
        self.request("GET", path="/v1/ledger", status=404)
        self.request("PUT", BATCH, token, 404, path="/v2/pair")
        self.request("GET", status=401)
        self.request("GET", token=token, status=401, headers={"authorization": "Bearer " + token})
        self.request("PUT", BATCH, "f" * 64, 401)
        self.request("PUT", BATCH, token, 415, headers={"Content-Type": "text/plain"})
        self.db.apply.assert_not_called()
        self.db.restore.assert_not_called()

    def test_store_error_codes_and_private_diagnostics(self):
        token = self.pair()
        self.db.apply.side_effect = parse_batch
        self.request("PUT", b"invalid", token, 400)
        self.request("PUT", BATCH.replace(b'"out"', b'""'), token, 422)
        self.db.apply.side_effect = app.Problem(409, "两端进度不一致")
        self.request("PUT", BATCH, token, 409)
        self.db.apply.side_effect = RuntimeError("账单隐私 " + token)
        with patch("sys.stderr", new_callable=io.StringIO) as log:
            response = self.request("PUT", BATCH, token, 503)
        for private in (token, "账单隐私", "餐饮"):
            self.assertNotIn(private, response["error"] + log.getvalue())

    def test_revoke_waits_for_commit_and_blocks_later_writes(self):
        token = self.pair()
        entered, release = threading.Event(), threading.Event()

        def commit(body):
            entered.set()
            self.assertTrue(release.wait(5))
            return ACK

        self.db.apply.side_effect = commit
        with ThreadPoolExecutor(max_workers=2) as pool:
            upload = pool.submit(self.request, "PUT", BATCH, token)
            try:
                self.assertTrue(entered.wait(2))
                revoke = pool.submit(self.cli.revoke)
                with self.assertRaises(TimeoutError):
                    revoke.result(timeout=0.1)
            finally:
                release.set()
            self.assertEqual(upload.result(), ACK)
            revoke.result()
        self.request("PUT", BATCH, token, 401)
        self.db.apply.assert_called_once_with(BATCH)

    def test_home_network_scope(self):
        with patch.object(self.server, "store", self.cli):
            for ip in ("192.168.12.1", "192.168.12.200"):
                self.assertTrue(self.server.verify_request(None, (ip, 123)))
            for ip in ("192.168.11.200", "10.0.0.5", "203.0.113.2", "::1"):
                self.assertFalse(self.server.verify_request(None, (ip, 123)))
        for interface in ("127.0.0.1/8", "::1", "203.0.113.1/24", "192.168.12.90/8"):
            with self.assertRaises(ValueError):
                app.init(self.home.parent / "bad", interface, Path("unused"))


if __name__ == "__main__":
    unittest.main()
