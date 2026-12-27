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


def batch(book="p", previous=None, *, categories=(), entries=(), refunds=(), removed=None):
    return encode({"book": book, "previous": previous, "categories": categories, "entries": entries,
                   "refunds": refunds, "delete": dict(categories=[], entries=[], refunds=[]) | (removed or {})})


def roots(book="p"):
    return [dict(id=book + "out", kind="out", name="支出"),
            dict(id=book + "in", kind="in", name="收入")]


def entry(key="meal", **changes):
    return dict(id=key, date="2026-12-01", kind="out", category="pout", note="测试午餐🍲",
                cents=2680, created=0, updated=1_800_000_000_000) | changes


def refund(key="first", **changes):
    return dict(id=key, date="2026-12-02", entry="meal", cents=300, created=123) | changes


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
            db.execute("TRUNCATE ledger.refunds, ledger.entries, ledger.categories")
            db.execute("UPDATE ledger.books SET last_batch_id=NULL, synced_at=NULL")

    def rejected(self, body, status=422):
        before = self.store.restore()
        with self.assertRaises(Problem) as error:
            self.store.apply(body)
        self.assertEqual(error.exception.status, status, str(error.exception))
        self.assertEqual(self.store.restore(), before)

    def test_restore_retry_and_delete(self):
        self.assertEqual(self.store.heads(), {"p": None, "c": None})
        self.assertEqual(self.store.restore()["syncedAt"], 0)
        cat = dict(id="lunch", name="午餐", kind="out", parent="pout")
        order = entry(subcategory="lunch", channel="alipay")
        partial = refund(channel="wechat")
        first = batch(categories=roots() + [cat], entries=[order], refunds=[partial])
        ack = self.store.apply(first)
        self.assertEqual(ack["batch"], hashlib.sha256(first).hexdigest())
        self.assertEqual(ack, self.store.apply(first))
        state = self.store.restore()
        self.assertEqual(state["heads"], {"p": ack["batch"], "c": None})
        self.assertEqual(state["syncedAt"], ack["syncedAt"])
        self.assertEqual(state["books"][1], {"book": "c", "categories": [], "entries": [], "refunds": []})
        personal = state["books"][0]
        self.assertEqual(personal["entries"], [order])
        self.assertEqual(personal["refunds"], [partial])
        self.assertCountEqual(personal["categories"], roots() + [cat])
        # A single transaction transfers an entry and drops the obsolete subcategory.
        change = batch(previous=ack["batch"], entries=[entry()], refunds=[refund("second")],
                       removed={"categories": ["lunch"]})
        next_ack = self.store.apply(change)
        self.rejected(first, 409)
        self.rejected(batch(previous=ack["batch"], entries=[entry(cents=1000)]), 409)
        self.assertEqual(next_ack, self.store.apply(change))
        result = self.store.apply(batch(previous=next_ack["batch"], removed={"refunds": ["first"]}))
        self.assertEqual(self.store.restore()["books"][0]["refunds"], [refund("second")])
        self.store.apply(batch(previous=result["batch"], removed={"entries": ["meal"]}))
        personal = self.store.restore()["books"][0]
        self.assertEqual(personal["entries"], [])
        self.assertEqual(personal["refunds"], [])
        self.assertCountEqual(personal["categories"], roots())

    def test_ownership_and_rollback(self):
        self.store.apply(batch(categories=roots(), entries=[entry()], refunds=[refund()]))
        co = self.store.apply(batch("c", categories=roots("c")))
        def company(**changes):
            return batch("c", co["batch"], **changes)
        for row in [entry(category="cout"), entry("first", category="cout"), entry("other")]:
            self.rejected(company(entries=[entry("allowed", category="cout"), row]))
        self.rejected(company(categories=[roots()[1]]))
        self.rejected(company(refunds=[refund()]))
        for table, key in [("categories", "pin"), ("entries", "meal"), ("refunds", "first")]:
            self.rejected(company(removed={table: [key]}))
        self.assertEqual(self.store.apply(batch("c", categories=roots("c"))), co)

    def test_check_existing_rows_and_refunds(self):
        self.store.apply(batch(categories=roots() + [dict(id="alt", kind="out", name="其它")],
                               entries=[entry(), entry("other")], refunds=[refund()]))
        def reject(**changes):
            self.rejected(batch(previous=self.store.heads()["p"], **changes))
        reject(refunds=[refund("more", cents=entry()["cents"] - refund()["cents"] + 1)])
        reject(refunds=[refund("meal")])
        reject(refunds=[refund(entry="other")])
        reject(refunds=[refund("tooEarly", date="2026-11-30")])
        reject(refunds=[refund("new")], removed={"entries": ["meal"]})
        reject(entries=[entry(cents=299)])
        reject(entries=[entry(kind="in", category="pin")])
        reject(entries=[entry(date="2026-12-03")])
        reject(entries=[entry("first")])
        reject(categories=[roots()[0] | {"parent": "alt"}])
        reject(categories=[roots()[0] | {"parent": "alt"}, dict(id="alt", kind="out", name="环", parent="pout")])
        reject(categories=[dict(id="second", name="二", kind="out", parent="pout"),
                           dict(id="third", name="三", kind="out", parent="second")])
        reject(removed={"categories": ["pout"]})
        reject(removed={"categories": ["pin"]})
        self.store.apply(batch(previous=self.store.heads()["p"], entries=[entry(cents=300)]))
        self.store.apply(batch(previous=self.store.heads()["p"], entries=[entry(cents=25)],
                               removed={"refunds": ["first"]}))

    def test_types_and_limits(self):
        self.rejected(b'{}', 400)
        self.rejected(b'{"book":"p","book":"c"}', 400)
        self.rejected(batch())
        self.rejected(batch(categories=roots()[:1]))
        self.rejected(batch(categories=roots() + roots()))
        self.rejected(batch(categories=roots() + [dict(id="aa", kind="out", name="午餐",
                                                       parent="pout", hidden=True)]))
        self.rejected(batch(categories=roots(), removed={"categories": ["pin"]}))
        self.rejected(batch(categories=roots() + [dict(id="aa", kind="out", name="😀" * 13)]))
        for changes in [dict(date="2026-02-29"), dict(cents=True), dict(cents=1.0), dict(cents=0),
                        dict(note="😀" * 129), dict(created=2**53), dict(channel=None), dict(raw="notice"),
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
