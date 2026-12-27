-- 先在手机上调整分类并完成同步。仍有旧分类时整笔迁移回滚。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
LOCK TABLE ledger.categories IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
    IF EXISTS (SELECT 1 FROM ledger.categories WHERE historical) THEN
        RAISE EXCEPTION '仍有旧分类，请先在手机上完成分类调整并同步';
    END IF;
END $check$;
ALTER TABLE ledger.categories DROP COLUMN historical RESTRICT;
COMMIT;
