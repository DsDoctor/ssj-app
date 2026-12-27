-- 停止旧服务后，在 004 迁移前手动执行。删除渠道值后无法从账本恢复。
-- 两列一起删除。若有外部依赖，整笔事务回滚，保留依赖对象。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
ALTER TABLE ledger.entries DROP COLUMN IF EXISTS channel RESTRICT;
ALTER TABLE ledger.refunds DROP COLUMN IF EXISTS channel RESTRICT;
COMMIT;
