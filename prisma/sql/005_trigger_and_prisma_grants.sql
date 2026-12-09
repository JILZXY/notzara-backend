-- 005: Grant EXECUTE on trigger functions and allow non-money default timestamp/version columns on INSERT for Prisma Client.

-- Trigger functions executed by notzara_app
GRANT EXECUTE ON FUNCTION app.enforce_status_transition() TO notzara_app;
GRANT EXECUTE ON FUNCTION app._verify_purchase_items_sum(uuid) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.trg_check_items_sum_from_item() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.trg_check_items_sum_from_purchase() TO notzara_app;
GRANT EXECUTE ON FUNCTION app._verify_purchase_contributions_sum(uuid) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.trg_check_contributions_sum_from_contrib() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.trg_check_contributions_sum_from_purchase() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.guard_payment_request_insert() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.prevent_audit_mutation() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.prevent_financial_delete() TO notzara_app;

-- Non-money default columns (timestamps, version) needed by Prisma Client INSERTs
GRANT INSERT (created_at, updated_at) ON app.merchant_member TO notzara_app;
GRANT INSERT (created_at, updated_at) ON app.merchant_bank_account TO notzara_app;
GRANT INSERT (created_at, updated_at) ON app.person TO notzara_app;
GRANT INSERT (created_at) ON app.consent TO notzara_app;
GRANT INSERT (version, created_at, updated_at) ON app.product TO notzara_app;
GRANT INSERT (version, created_at, updated_at) ON app.plan TO notzara_app;
GRANT INSERT (started_at, created_at, updated_at) ON app.subscription TO notzara_app;
GRANT INSERT (created_at) ON app.payer_link TO notzara_app;
GRANT INSERT (created_at, updated_at) ON app.purchase TO notzara_app;
GRANT INSERT (created_at) ON app.purchase_item TO notzara_app;
GRANT INSERT (created_at, updated_at) ON app.contribution TO notzara_app;
GRANT INSERT (created_at, updated_at) ON app.payment_request TO notzara_app;
