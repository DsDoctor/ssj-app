"""Transactional v2 ledger store. The request bytes identify one immutable batch."""
from contextlib import contextmanager
from datetime import date
import hashlib
import json
import re

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


MAX_SAFE = 2**53 - 1
MAX_CENTS = 9_999_999_999_999
TABLES = ("categories", "entries", "refunds")
ID = re.compile(r"[A-Za-z0-9_-]{1,80}")
HASH = re.compile(r"[0-9a-f]{64}")


class Problem(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message
        super().__init__(message)


def require(condition, message="变更内容无效，请核对手机记录"):
    if not condition:
        raise Problem(422, message)


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value)


def integer(value, minimum=-MAX_SAFE, maximum=MAX_SAFE):
    return type(value) is int and minimum <= value <= maximum


def text(value, limit):
    # JavaScript measures UTF-16 code units. PostgreSQL text cannot contain NUL.
    return (isinstance(value, str) and "\x00" not in value
            and len(value.encode("utf-16-le")) <= 2 * limit)


def check_row(table, row, book):
    require(isinstance(row, dict) and valid_id(row.get("id")), "记录标识无效")
    if table != "refunds":
        require(row.get("kind") in ("in", "out"), "收支方向无效")
    if table == "categories":
        require(row.keys() <= {"id", "kind", "name", "parent"})
        require(text(row.get("name"), 24) and row["name"].strip(), "分类名称无效")
        if "parent" in row:
            require(valid_id(row["parent"]), "上级分类标识无效")
        return

    fields = {"id", "date", "cents", "channel", "created"}
    require(integer(row.get("cents"), 1, MAX_CENTS), "金额无效")
    require(integer(row.get("created")), "创建时间无效")
    if "channel" in row:
        require(row["channel"] in ("wechat", "alipay"), "支付渠道无效")
    day = row.get("date")
    try:
        valid_day = isinstance(day, str) and "1900-01-01" <= day <= "2199-12-31" and (
            date.fromisoformat(day).isoformat() == day)
    except ValueError:
        valid_day = False
    require(valid_day, "记账日期无效")
    if table == "entries":
        require(row.keys() <= fields | {"kind", "category", "subcategory", "note", "updated"})
        require(integer(row.get("updated")) and text(row.get("note"), 256), "流水备注或修改时间无效")
        require(valid_id(row.get("category")), "一级分类标识无效")
        if "subcategory" in row:
            require(valid_id(row["subcategory"]), "二级分类标识无效")
    else:
        require(row.keys() <= fields | {"entry"})
        require(book == "p" and valid_id(row.get("entry")) and row["created"] >= 0, "退款记录无效")


def parse_batch(body):
    try:
        data = json.loads(body.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Problem(400, "无法解析增量同步请求") from None
    if (not isinstance(data, dict) or data.keys() != {"book", "previous", "delete", *TABLES}
            or data["book"] not in ("p", "c") or not isinstance(data["delete"], dict)
            or data["delete"].keys() != set(TABLES)):
        raise Problem(400, "增量同步请求格式无效")
    previous = data["previous"]
    require(previous is None or isinstance(previous, str) and HASH.fullmatch(previous), "上次同步标识无效")
    for table in TABLES:
        rows, removed = data[table], data["delete"][table]
        require(isinstance(rows, list) and isinstance(removed, list))
        require(all(valid_id(value) for value in removed), "删除标识无效")
        try:
            for row in rows:
                check_row(table, row, data["book"])
        except UnicodeError:
            raise Problem(422, "记录中包含无效字符") from None
        ids = {row["id"] for row in rows}
        require(len(ids.union(removed)) == len(rows) + len(removed), "同一批中记录标识重复")
    require(any(data[t] or data["delete"][t] for t in TABLES), "本批没有变更")
    return data


def check_count(cursor, rows):
    require(cursor.rowcount == len(rows), "记录不存在或不属于当前账本和原单")


def write_changes(db, data):
    book = data["book"]
    # Bulk statements keep even the first full upload to a few database round trips.
    # The conflict predicates prevent an existing ID being moved into another book.
    if rows := data["categories"]:
        check_count(db.execute("""
            INSERT INTO ledger.categories AS current
              (category_id, book_id, kind, parent_id, name)
            SELECT id, %s, kind, parent, name
            FROM jsonb_to_recordset(%s) AS t(id text, kind text, parent text, name text)
            ON CONFLICT (category_id) DO UPDATE SET
              kind=excluded.kind, parent_id=excluded.parent_id, name=excluded.name
            WHERE current.book_id=excluded.book_id
        """, (book, Jsonb(rows))), rows)
    if rows := data["entries"]:
        check_count(db.execute("""
            INSERT INTO ledger.entries AS current
              (entry_id, book_id, kind, booked_on, category_id, subcategory_id, amount_cents,
               channel, note, created_ms, updated_ms)
            SELECT id, %s, kind, date, category, subcategory, cents, channel, note, created, updated
            FROM jsonb_to_recordset(%s) AS t(
              id text, kind text, date date, category text, subcategory text, cents bigint,
              channel text, note text, created bigint, updated bigint)
            ON CONFLICT (entry_id) DO UPDATE SET
              kind=excluded.kind, booked_on=excluded.booked_on, category_id=excluded.category_id,
              subcategory_id=excluded.subcategory_id, amount_cents=excluded.amount_cents,
              channel=excluded.channel, note=excluded.note, created_ms=excluded.created_ms,
              updated_ms=excluded.updated_ms
            WHERE current.book_id=excluded.book_id
        """, (book, Jsonb(rows))), rows)
    if rows := data["refunds"]:
        require(not set(data["delete"]["entries"]).intersection(r["entry"] for r in rows),
                "不能同时登记退款并删除原单")
        check_count(db.execute("""
            INSERT INTO ledger.refunds AS current
              (refund_id, entry_id, refunded_on, amount_cents, channel, created_ms)
            SELECT t.id, t.entry, t.date, t.cents, t.channel, t.created
            FROM jsonb_to_recordset(%s) AS t(
              id text, entry text, date date, cents bigint, channel text, created bigint)
            JOIN ledger.entries e ON e.entry_id=t.entry AND e.book_id=%s
            ON CONFLICT (refund_id) DO UPDATE SET
              refunded_on=excluded.refunded_on, amount_cents=excluded.amount_cents,
              channel=excluded.channel, created_ms=excluded.created_ms
            WHERE current.entry_id=excluded.entry_id
        """, (Jsonb(rows), book)), rows)

    removed = data["delete"]
    if ids := removed["refunds"]:
        check_count(db.execute("""
            DELETE FROM ledger.refunds r USING ledger.entries e
            WHERE r.entry_id=e.entry_id AND e.book_id=%s AND r.refund_id=ANY(%s)
        """, (book, ids)), ids)
    if ids := removed["entries"]:
        check_count(db.execute("DELETE FROM ledger.entries WHERE book_id=%s AND entry_id=ANY(%s)",
                               (book, ids)), ids)
    if ids := removed["categories"]:
        check_count(db.execute("DELETE FROM ledger.categories WHERE book_id=%s AND category_id=ANY(%s)",
                               (book, ids)), ids)


def validate_final(db, data):
    # Composite foreign keys check the final graph after all transfers and deletes.
    db.execute("SET CONSTRAINTS ALL IMMEDIATE")
    book = data["book"]
    if data["categories"] or data["delete"]["categories"]:
        require(db.execute("""
            SELECT count(DISTINCT kind) FROM ledger.categories
            WHERE book_id=%s AND parent_id IS NULL
        """, (book,)).fetchone()[0] == 2, "收入和支出各需至少一个一级分类")
        require(not db.execute("""
            SELECT 1 FROM ledger.categories child
            JOIN ledger.categories parent ON parent.category_id=child.parent_id
            WHERE child.book_id=%s AND parent.parent_id IS NOT NULL LIMIT 1
        """, (book,)).fetchone(), "只支持两级分类，不能循环引用")
        children = [c["id"] for c in data["categories"] if "parent" in c]
        if children:
            require(not db.execute("SELECT 1 FROM ledger.entries WHERE category_id=ANY(%s) LIMIT 1",
                                   (children,)).fetchone(), "已有流水引用了非一级分类")
    if data["entries"]:
        roots = list({e["category"] for e in data["entries"]})
        require(not db.execute("""
            SELECT 1 FROM ledger.categories WHERE category_id=ANY(%s) AND parent_id IS NOT NULL LIMIT 1
        """, (roots,)).fetchone(), "流水主分类必须是一级分类")
        # Only the book-wide safe integer limit needs a running total. No ledger
        # rows are sent back to the service during incremental writes.
        require(db.execute("SELECT sum(amount_cents) FROM ledger.entries WHERE book_id=%s",
                           (book,)).fetchone()[0] <= MAX_SAFE, "账本金额总和超出手机支持范围")
    entries = [e["id"] for e in data["entries"]]
    refunds = [r["id"] for r in data["refunds"]]
    if entries or refunds:
        require(not db.execute("""
            SELECT 1 FROM ledger.entries WHERE entry_id=ANY(%s::text[])
            UNION ALL SELECT 1 FROM ledger.refunds WHERE refund_id=ANY(%s::text[]) LIMIT 1
        """, (refunds, entries)).fetchone(), "退款与流水标识重复")
        affected = list(set(entries).union(r["entry"] for r in data["refunds"]))
        require(not db.execute("""
            SELECT 1 FROM ledger.entries e JOIN ledger.refunds r USING(entry_id)
            WHERE e.entry_id=ANY(%s) GROUP BY e.entry_id
            HAVING e.book_id<>'p' OR e.kind<>'out' OR min(r.refunded_on)<e.booked_on
                   OR sum(r.amount_cents)>e.amount_cents LIMIT 1
        """, (affected,)).fetchone(), "退款的原支出、到账日期或合计金额有误")


def read_heads(db):
    rows = db.execute("""
        SELECT id, encode(last_batch_id, 'hex'), (extract(epoch FROM synced_at)*1000)::bigint
        FROM ledger.books
    """).fetchall()
    heads = {book: head for book, head, _ in rows}
    if heads.keys() != {"p", "c"}:
        raise Problem(409, "服务器账本缺失，请检查数据库")
    for book, head in heads.items():
        if head is None:
            check_empty(db, book)
    return heads, max(stamp or 0 for _, _, stamp in rows)


def check_empty(db, book):
    # Refunds cannot exist independently of an entry.
    if db.execute("""
        SELECT 1 FROM ledger.categories WHERE book_id=%s
        UNION ALL SELECT 1 FROM ledger.entries WHERE book_id=%s LIMIT 1
    """, (book, book)).fetchone():
        raise Problem(409, "服务器已有未确认的数据，已停止覆盖")


class DeltaStore:
    def __init__(self, dsn: str):
        self.dsn = dsn

    @contextmanager
    def transaction(self, *, write=False):
        try:
            with psycopg.connect(self.dsn, connect_timeout=5) as db:
                if not write:
                    db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                db.execute("SET LOCAL search_path = pg_catalog")
                db.execute("SET LOCAL lock_timeout = '5s'")
                db.execute("SET LOCAL statement_timeout = '15s'")
                yield db
        except (psycopg.IntegrityError, psycopg.DataError):
            raise Problem(422, "分类、流水或退款的关联或内容无效") from None
        except psycopg.Error:
            # The outcome of a lost commit response is unknown. Retry the exact bytes.
            raise Problem(503, "数据库暂时不可用，请稍后重试") from None

    def heads(self):
        with self.transaction() as db:
            return read_heads(db)[0]

    def apply(self, body: bytes):
        data = parse_batch(body)
        book, batch = data["book"], hashlib.sha256(body).hexdigest()
        with self.transaction(write=True) as db:
            # The two books share one ID namespace across entries and refunds.
            # Lock in stable order to serialize that check, even across processes.
            heads = {row[0]: row[1:] for row in db.execute("""
                SELECT id, encode(last_batch_id, 'hex'), (extract(epoch FROM synced_at)*1000)::bigint
                FROM ledger.books ORDER BY id FOR UPDATE
            """)}
            if book not in heads:
                raise Problem(409, "服务器账本缺失，请检查数据库")
            previous, stamp = heads[book]
            if previous != batch:
                if data["previous"] != previous:
                    raise Problem(409, "两端同步进度不一致，已停止覆盖")
                if previous is None:
                    check_empty(db, book)
                write_changes(db, data)
                validate_final(db, data)
                stamp = db.execute("""
                    UPDATE ledger.books SET last_batch_id=decode(%s, 'hex'), synced_at=clock_timestamp()
                    WHERE id=%s RETURNING (extract(epoch FROM synced_at)*1000)::bigint
                """, (batch, book)).fetchone()[0]
        return {"book": book, "batch": batch, "syncedAt": stamp}

    def restore(self):
        with self.transaction() as db:
            heads, stamp = read_heads(db)
            books = {book: {"book": book, "categories": [], "entries": [], "refunds": []}
                     for book in ("p", "c")}
            with db.cursor(row_factory=dict_row) as cur:
                for table, sql in RESTORE_QUERIES.items():
                    for row in cur.execute(sql):
                        book = row.pop("book_id")
                        if "date" in row:
                            row["date"] = row["date"].isoformat()
                        books[book][table].append({k: v for k, v in row.items()
                                                  if v is not None})
        return {"heads": heads, "books": list(books.values()), "syncedAt": stamp}


RESTORE_QUERIES = {
    "categories": """
        SELECT book_id, category_id AS id, kind, name, parent_id AS parent
        FROM ledger.categories ORDER BY parent_id NULLS FIRST, category_id
    """,
    "entries": """
        SELECT book_id, entry_id AS id, kind, category_id AS category, subcategory_id AS subcategory,
               booked_on AS date, amount_cents AS cents, note, created_ms AS created, updated_ms AS updated, channel
        FROM ledger.entries ORDER BY created_ms, entry_id
    """,
    "refunds": """
        SELECT e.book_id, r.refund_id AS id, r.entry_id AS entry, r.refunded_on AS date,
               r.amount_cents AS cents, r.created_ms AS created, r.channel
        FROM ledger.refunds r JOIN ledger.entries e USING(entry_id) ORDER BY r.created_ms, r.refund_id
    """,
}
