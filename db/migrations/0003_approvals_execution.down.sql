REVOKE ALL ON refund_requests_demo FROM pgg_app;
DROP TABLE IF EXISTS operation_receipts, execution_attempts, approvals, approval_tasks CASCADE;
DROP FUNCTION IF EXISTS guard_approval_insert(), guard_task_update(), guard_approval_update() CASCADE;
