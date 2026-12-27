-- 停止旧服务后执行一次。只转换已存在的原单，不修改账本同步进度。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
LOCK TABLE ledger.entries, ledger.refunds IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
    IF EXISTS (
        SELECT 1 FROM ledger.refunds r
        LEFT JOIN ledger.entries e ON e.entry_id = r.entry_id
        WHERE e.entry_id IS NULL OR e.book_id <> 'p' OR e.kind <> 'out'
           OR r.refunded_on < e.booked_on OR r.amount_cents <= 0
           OR r.created_ms NOT BETWEEN 0 AND 9007199254740991
           OR EXISTS (SELECT 1 FROM ledger.entries x WHERE x.entry_id = r.refund_id)
    ) OR EXISTS (
        SELECT 1 FROM ledger.refunds r JOIN ledger.entries e USING (entry_id)
        GROUP BY e.entry_id HAVING sum(r.amount_cents) > e.amount_cents
    ) THEN
        RAISE EXCEPTION '退款记录无效，已停止迁移。请先核对原单、日期和退款合计';
    END IF;
END $check$;

-- 先删全退原单，随后仅扣减仍在账本里的部分退款，避免二次扣减。
DELETE FROM ledger.entries e USING (
    SELECT entry_id, sum(amount_cents) AS total FROM ledger.refunds GROUP BY entry_id
) r WHERE e.entry_id = r.entry_id AND e.amount_cents = r.total;

UPDATE ledger.entries e SET amount_cents = e.amount_cents - r.total
FROM (
    SELECT entry_id, sum(amount_cents) AS total FROM ledger.refunds GROUP BY entry_id
) r WHERE e.entry_id = r.entry_id;

DROP TABLE ledger.refunds RESTRICT;
COMMENT ON TABLE ledger.entries IS '收支流水，每笔按最终金额记一行';
COMMENT ON COLUMN ledger.entries.amount_cents IS '最终收支金额，单位为人民币分。';
COMMIT;
