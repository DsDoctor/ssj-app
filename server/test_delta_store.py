"""Set LEDGER_TEST_DSN to a local disposable PostgreSQL cluster with CREATEDB."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import secrets
import unittest

if os.getenv("LEDGER_TEST_DSN"):
    import psycopg
    from psycopg import sql
    if __package__:
        from .delta_store import DeltaStore, Problem
    else:
        from delta_store import DeltaStore, Problem


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def batch(book="p", previous=None, *, categories=(), entries=(), removed=None):
    return encode({"book": book, "previous": previous, "categories": categories, "entries": entries,
                   "delete": dict(categories=[], entries=[]) | (removed or {})})


def roots(book="p"):
    return [dict(id=book + "out", kind="out", name="支出"),
            dict(id=book + "in", kind="in", name="收入")]


def entry(key="meal", **changes):
    return dict(id=key, date="2026-12-01", kind="out", category="pout", note="测试午餐🍲",
                cents=2680, created=0, updated=1_800_000_000_000) | changes


def old_batch(*, refunds=(), **changes):
    old = json.loads(batch(**changes))
    old["refunds"] = refunds
    old["delete"]["refunds"] = []
    return encode(old)


MIGRATIONS = Path(__file__).parent / "migrations"


@unittest.skipUnless(os.getenv("LEDGER_TEST_DSN"), "需在本机临时 PostgreSQL 集群上运行")
class DeltaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Never operate on any existing ledger, including a developer's local copy.
        admin = psycopg.connect(os.environ["LEDGER_TEST_DSN"], autocommit=True)
        cls.addClassCleanup(admin.close)
        if not (admin.info.host.startswith("/") or admin.info.host in ("127.0.0.1", "::1")):
            raise RuntimeError("测试仅允许连接本机数据库")
        name = "ledger_test_" + secrets.token_hex(8)
        ident = sql.Identifier(name)
        admin.execute(sql.SQL("CREATE DATABASE {}").format(ident))
        cls.addClassCleanup(admin.execute, sql.SQL("DROP DATABASE {}").format(ident))
        cls.dsn = psycopg.conninfo.make_conninfo(os.environ["LEDGER_TEST_DSN"], dbname=name)
        with psycopg.connect(cls.dsn, autocommit=True) as db:
            db.execute(Path(__file__).with_name("schema.sql").read_text())
        cls.store = DeltaStore(cls.dsn)

    def setUp(self):
        with psycopg.connect(self.dsn) as db:
            db.execute("TRUNCATE ledger.entries, ledger.categories")
            db.execute("UPDATE ledger.books SET last_batch_id=NULL, synced_at=NULL")

    def rejected(self, body, status=422):
        before = self.store.restore()
        with self.assertRaises(Problem) as error:
            self.store.apply(body)
        self.assertEqual(error.exception.status, status, str(error.exception))
        self.assertEqual(self.store.restore(), before)

    def test_restore_retry_and_delete(self):
        self.assertEqual(self.store.heads(), {"p": None, "c": None})
        self.assertEqual(self.store.restore(), {
            "heads": {"p": None, "c": None}, "syncedAt": 0,
            "books": [{"book": b, "categories": [], "entries": []} for b in ("p", "c")]})
        cat = dict(id="lunch", name="午餐", kind="out", parent="pout")
        order = entry(subcategory="lunch")
        first = batch(categories=roots() + [cat], entries=[order])
        ack = self.store.apply(first)
        self.assertEqual(ack["batch"], hashlib.sha256(first).hexdigest())
        self.assertEqual(ack, self.store.apply(first))
        state = self.store.restore()
        self.assertEqual(state["heads"], {"p": ack["batch"], "c": None})
        self.assertEqual(state["syncedAt"], ack["syncedAt"])
        self.assertEqual(state["books"][1], {"book": "c", "categories": [], "entries": []})
        personal = state["books"][0]
        self.assertEqual(personal["entries"], [order])
        self.assertEqual(set(personal), {"book", "categories", "entries"})
        self.assertCountEqual(personal["categories"], roots() + [cat])
        # A single transaction transfers an entry and drops the obsolete subcategory.
        change = batch(previous=ack["batch"], entries=[entry(cents=1400)],
                       removed={"categories": ["lunch"]})
        next_ack = self.store.apply(change)
        self.rejected(first, 409)
        self.rejected(batch(previous=ack["batch"], entries=[entry(cents=1000)]), 409)
        self.assertEqual(next_ack, self.store.apply(change))
        self.assertEqual(self.store.restore()["books"][0]["entries"], [entry(cents=1400)])
        self.store.apply(batch(previous=next_ack["batch"], removed={"entries": ["meal"]}))
        personal = self.store.restore()["books"][0]
        self.assertEqual(personal["entries"], [])
        self.assertCountEqual(personal["categories"], roots())

    def test_old_batch_can_only_repeat_its_receipt(self):
        legacy = old_batch(categories=roots(), entries=[entry(channel="alipay")],
                           refunds=[dict(id="first", entry="meal", cents=300, created=123,
                                         date="2026-12-02", channel="wechat")])
        self.rejected(legacy)
        # Simulate a committed 1.19 batch whose reply the phone never received.
        self.store.apply(batch(categories=roots(), entries=[entry(cents=2380)]))
        with psycopg.connect(self.dsn) as db:
            digest = hashlib.sha256(legacy).digest()
            db.execute("UPDATE ledger.books SET last_batch_id=%s WHERE id='p'", (digest,))
        before = self.store.restore()
        head = digest.hex()
        self.assertEqual(self.store.apply(legacy), {
            "book": "p", "batch": head, "syncedAt": before["syncedAt"]})
        self.assertEqual(self.store.restore(), before)
        self.rejected(old_batch(entries=[entry()]), 409)
        uncommitted = old_batch(previous=head, entries=[entry()])
        with self.assertRaisesRegex(Problem, "^请升级记账应用后重试$") as error:
            self.store.apply(uncommitted)
        self.assertEqual(error.exception.status, 422)
        self.assertEqual(self.store.restore(), before)
        self.store.apply(batch(previous=head, entries=[entry(cents=2200)]))
        self.rejected(legacy, 409)

    def test_final_amount_migration(self):
        # Synthetic pre-1.21 data includes a partial refund, a full refund,
        # an unchanged expense, income, and the other book.
        personal = [entry(), entry("full"), entry("other"), entry("income", kind="in", category="pin")]
        self.store.apply(batch(categories=roots(), entries=personal))
        self.store.apply(batch("c", categories=roots("c"), entries=[entry("company", category="cout")]))
        expected = self.store.restore()
        expected["books"][0]["entries"] = [
            {**row, "cents": 1780} if row["id"] == "meal" else row
            for row in expected["books"][0]["entries"] if row["id"] != "full"]
        with psycopg.connect(self.dsn, autocommit=True) as db:
            db.execute("""
                ALTER TABLE ledger.entries ADD COLUMN channel text;
                UPDATE ledger.entries SET channel='wechat';
                CREATE TABLE ledger.refunds (
                    refund_id text PRIMARY KEY,
                    entry_id text NOT NULL REFERENCES ledger.entries(entry_id) ON DELETE CASCADE,
                    refunded_on date NOT NULL, amount_cents bigint NOT NULL,
                    created_ms bigint NOT NULL, channel text
                );
                INSERT INTO ledger.refunds VALUES
                    ('a','meal','2026-12-03',300,4,'wechat'),
                    ('b','meal','2027-01-01',600,5,'wechat'),
                    ('c','full','2026-12-04',500,6,'alipay'),
                    ('d','full','2026-12-05',2180,7,'alipay')
            """)
            db.execute((MIGRATIONS / "003_drop_channel.sql").read_text())
            self.assertEqual(db.execute("""
                SELECT table_name FROM information_schema.columns
                WHERE table_schema='ledger' AND column_name='channel'
            """).fetchall(), [])
            for operation in (self.store.heads, self.store.restore,
                              lambda: self.store.apply(batch(categories=roots()))):
                with self.assertRaises(Problem) as error:
                    operation()
                self.assertEqual(error.exception.status, 503)
            migrate = (MIGRATIONS / "004_final_amount.sql").read_text()
            for invalid in [("income", "2026-12-02", 10), ("company", "2026-12-02", 10),
                            ("meal", "2026-11-30", 10), ("meal", "2026-12-02", 1781)]:
                db.execute("INSERT INTO ledger.refunds VALUES ('bad',%s,%s,%s,8)", invalid)
                with self.assertRaises(psycopg.errors.RaiseException):
                    db.execute(migrate)
                db.execute("ROLLBACK")
                db.execute("DELETE FROM ledger.refunds WHERE refund_id='bad'")
            # An external dependency must roll back both the delete and update.
            db.execute("CREATE VIEW ledger.refs AS SELECT entry_id FROM ledger.refunds")
            with self.assertRaises(psycopg.errors.DependentObjectsStillExist):
                db.execute(migrate)
            db.execute("ROLLBACK")
            db.execute("DROP VIEW ledger.refs")
            self.assertEqual(db.execute("SELECT count(*) FROM ledger.refunds").fetchone(), (4,))
            db.execute(migrate)
            self.assertEqual(db.execute("SELECT to_regclass('ledger.refunds')").fetchone(), (None,))
        self.assertEqual(self.store.restore(), expected)

    def test_ownership_and_rollback(self):
        self.store.apply(batch(categories=roots(), entries=[entry()]))
        co = self.store.apply(batch("c", categories=roots("c")))
        def company(**changes):
            return batch("c", co["batch"], **changes)
        for row in [entry(category="cout"), entry("other")]:
            self.rejected(company(entries=[entry("allowed", category="cout"), row]))
        self.rejected(company(categories=[roots()[1]]))
        for table, key in [("categories", "pin"), ("entries", "meal")]:
            self.rejected(company(removed={table: [key]}))
        self.assertEqual(self.store.apply(batch("c", categories=roots("c"))), co)

    def test_check_existing_rows(self):
        self.store.apply(batch(categories=roots() + [dict(id="alt", kind="out", name="其它")],
                               entries=[entry(), entry("other")]))
        def reject(**changes):
            self.rejected(batch(previous=self.store.heads()["p"], **changes))
        reject(entries=[entry(kind="in")])
        reject(removed={"entries": ["missing"]})
        reject(categories=[roots()[0] | {"parent": "alt"}])
        reject(categories=[roots()[0] | {"parent": "alt"}, dict(id="alt", kind="out", name="环", parent="pout")])
        reject(categories=[dict(id="second", name="二", kind="out", parent="pout"),
                           dict(id="third", name="三", kind="out", parent="second")])
        reject(removed={"categories": ["pout"]})
        reject(removed={"categories": ["pin"]})
        self.store.apply(batch(previous=self.store.heads()["p"], entries=[entry(cents=300)]))
        self.store.apply(batch(previous=self.store.heads()["p"], entries=[entry(cents=25)]))

    def test_types_and_limits(self):
        self.rejected(b'{}', 400)
        self.rejected(b'{"book":"p","book":"c"}', 400)
        self.rejected(batch(removed={"refunds": []}), 400)
        self.rejected(encode(json.loads(batch()) | {"refunds": []}), 400)
        self.rejected(batch())
        self.rejected(batch(categories=roots()[:1]))
        self.rejected(batch(categories=roots() + roots()))
        self.rejected(batch(categories=roots() + [dict(id="aa", kind="out", name="午餐",
                                                       parent="pout", hidden=True)]))
        self.rejected(batch(categories=roots(), removed={"categories": ["pin"]}))
        self.rejected(batch(categories=roots() + [dict(id="aa", kind="out", name="😀" * 13)]))
        for changes in [dict(date="2026-02-29"), dict(cents=True), dict(cents=1.0), dict(cents=0),
                        dict(channel="alipay"), dict(refunds=[]), dict(note="😀" * 129),
                        dict(created=2**53), dict(channel=None), dict(raw="notice"),
                        dict(note="\x00"), dict(note=0), dict(category="invalid!"), dict(channel="unknown")]:
            self.rejected(batch(categories=roots(), entries=[entry(**changes)]))
        self.rejected(batch(categories=roots(), entries=[entry(str(i), cents=9_999_999_999_999)
                                                        for i in range(901)]))

    def test_no_first_upload_over_existing_data(self):
        with psycopg.connect(self.dsn) as db:
            db.execute("INSERT INTO ledger.categories(category_id,book_id,kind,name) VALUES('id','p','in','工资')")
        for read in (self.store.heads, self.store.restore, lambda: self.store.apply(batch(categories=roots()))):
            with self.assertRaises(Problem) as error:
                read()
            self.assertEqual(error.exception.status, 409)
        self.store.apply(batch("c", categories=roots("c")))

    def test_concurrent_writers(self):
        previous = self.store.apply(batch(categories=roots()))["batch"]
        def write(key):
            try:
                return self.store.apply(batch(previous=previous, entries=[entry(key)]))["book"]
            except Problem as exc:
                return exc.status
        with ThreadPoolExecutor(2) as workers:
            self.assertCountEqual(workers.map(write, ["one", "two"]), ["p", 409])
        self.assertEqual(len(self.store.restore()["books"][0]["entries"]), 1)

    def test_year_of_data_then_five_edits(self):
        initial = batch(categories=roots(), entries=[entry(str(i)) for i in range(5800)])
        head = self.store.apply(initial)["batch"]
        with psycopg.connect(self.dsn) as db:
            first = db.execute("SELECT xmin::text FROM ledger.entries WHERE entry_id='0'").fetchone()[0]
        update = batch(previous=head, entries=[entry("0", cents=3700), entry("a"), entry("b"), entry("c")],
                       removed={"entries": ["1"]})
        self.assertLess(len(update), len(initial) // 100)
        self.store.apply(update)
        with psycopg.connect(self.dsn) as db:
            self.assertEqual(db.execute("""
                SELECT count(*), count(*) FILTER(WHERE xmin::text=%s) FROM ledger.entries
            """, (first,)).fetchone(), (5802, 5798))


if __name__ == "__main__":
    unittest.main()
