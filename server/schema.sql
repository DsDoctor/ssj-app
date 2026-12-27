-- 「记账」单手机增量同步，PostgreSQL 18。正式目标为个人数据库 ds_db 下的 ledger 模式。
-- 仅用于首次初始化。若模式已经存在，CREATE SCHEMA 会报错并中止事务，不覆盖原有内容。
-- 共四张实体表。配对、批次先后判断及跨行校验由同步服务在同一写事务中处理。
BEGIN;
SET LOCAL search_path = pg_catalog;
CREATE SCHEMA ledger;
REVOKE ALL ON SCHEMA ledger FROM PUBLIC;
COMMENT ON SCHEMA ledger IS '记账 · 个人使用的收支账本';

CREATE TABLE ledger.books (
    id            text PRIMARY KEY CHECK (id IN ('p', 'c')),
    name          varchar(24) NOT NULL CHECK (btrim(name) <> ''),
    last_batch_id bytea CHECK (octet_length(last_batch_id) = 32),
    synced_at     timestamptz,
    CONSTRAINT books_sync_pair CHECK ((last_batch_id IS NULL) = (synced_at IS NULL))
);
COMMENT ON TABLE ledger.books IS '账本及各自最后一次成功同步的状态';
COMMENT ON COLUMN ledger.books.id IS 'p 个人账，c 公司账。';
COMMENT ON COLUMN ledger.books.name IS '账本显示名称。两本账均可直接使用。';
COMMENT ON COLUMN ledger.books.last_batch_id IS
    '最近成功提交的批次标识。首次为 NULL，清空流水后仍保留，不能当作流水笔数。';
INSERT INTO ledger.books(id, name) VALUES ('p', '个人账'), ('c', '公司账');

-- ID 沿用手机的预设或自定义字符串。图标、颜色等显示属性只在手机生成。
CREATE TABLE ledger.categories (
    category_id text PRIMARY KEY CHECK (category_id ~ '^[A-Za-z0-9_-]{1,80}$'),
    book_id     text NOT NULL REFERENCES ledger.books(id),
    kind        text NOT NULL CHECK (kind IN ('in', 'out')),
    parent_id   text,
    name        varchar(24) NOT NULL CHECK (btrim(name) <> ''),
    CHECK (parent_id IS NULL OR parent_id <> category_id),
    UNIQUE (book_id, kind, category_id),
    UNIQUE (category_id, parent_id),
    FOREIGN KEY (book_id, kind, parent_id)
        REFERENCES ledger.categories(book_id, kind, category_id)
        DEFERRABLE INITIALLY DEFERRED
);
COMMENT ON TABLE ledger.categories IS '收支分类，按账本和收支方向分组';
COMMENT ON COLUMN ledger.categories.parent_id IS '一级分类为空，二级分类关联所属一级分类。';

CREATE TABLE ledger.entries (
    entry_id       text PRIMARY KEY CHECK (entry_id ~ '^[A-Za-z0-9_-]{1,80}$'),
    book_id        text NOT NULL REFERENCES ledger.books(id),
    kind           text NOT NULL CHECK (kind IN ('in', 'out')),
    booked_on      date NOT NULL CHECK (booked_on BETWEEN DATE '1900-01-01' AND DATE '2199-12-31'),
    category_id    text NOT NULL,
    subcategory_id text,
    amount_cents   bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9999999999999),
    channel        text CHECK (channel IN ('wechat', 'alipay')),
    note           varchar(256) NOT NULL DEFAULT '',
    created_ms     bigint NOT NULL,
    updated_ms     bigint NOT NULL,
    FOREIGN KEY (book_id, kind, category_id)
        REFERENCES ledger.categories(book_id, kind, category_id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (subcategory_id, category_id)
        REFERENCES ledger.categories(category_id, parent_id)
        DEFERRABLE INITIALLY DEFERRED
);
COMMENT ON TABLE ledger.entries IS '收支流水，每笔原交易一行';
COMMENT ON COLUMN ledger.entries.kind IS 'in 收入，out 支出。';
COMMENT ON COLUMN ledger.entries.amount_cents IS '原始金额，单位为人民币分，未扣除退款。';
COMMENT ON COLUMN ledger.entries.booked_on IS '手机记账日期，用于月度和年度统计。';
CREATE INDEX entries_book_date_idx ON ledger.entries (book_id, booked_on DESC, created_ms DESC);
CREATE INDEX entries_category_idx ON ledger.entries (category_id, subcategory_id);

-- 保留原付款金额，每次退款单独一行。净支出查询时计算，不另存一份。
CREATE TABLE ledger.refunds (
    refund_id    text PRIMARY KEY CHECK (refund_id ~ '^[A-Za-z0-9_-]{1,80}$'),
    entry_id     text NOT NULL REFERENCES ledger.entries(entry_id) ON DELETE CASCADE,
    refunded_on  date NOT NULL CHECK (refunded_on BETWEEN DATE '1900-01-01' AND DATE '2199-12-31'),
    amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9999999999999),
    channel      text CHECK (channel IN ('wechat', 'alipay')),
    created_ms   bigint NOT NULL
);
COMMENT ON TABLE ledger.refunds IS '退款明细，一笔支出可对应多次退款';
COMMENT ON COLUMN ledger.refunds.amount_cents IS '本次退款金额，单位为人民币分。';
CREATE INDEX refunds_entry_idx ON ledger.refunds (entry_id);
COMMIT;
