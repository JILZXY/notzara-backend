-- 004: Row-Level Security (18 business tables + merchant/user/webhook), restrictive role policies, and least-privilege grants.

-- Clean baseline revokes
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA app FROM notzara_app;
REVOKE ALL ON SCHEMA app FROM notzara_system;

REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM notzara_app;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM notzara_system;

REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM notzara_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM notzara_system;

-- Enable & force RLS on all 18 business tables + merchant, app_user, webhook_event
ALTER TABLE app.merchant ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.merchant FORCE ROW LEVEL SECURITY;

ALTER TABLE app.app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.app_user FORCE ROW LEVEL SECURITY;

ALTER TABLE app.merchant_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.merchant_member FORCE ROW LEVEL SECURITY;

ALTER TABLE app.merchant_bank_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.merchant_bank_account FORCE ROW LEVEL SECURITY;

ALTER TABLE app.person ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.person FORCE ROW LEVEL SECURITY;

ALTER TABLE app.consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.consent FORCE ROW LEVEL SECURITY;

ALTER TABLE app.product ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.product FORCE ROW LEVEL SECURITY;

ALTER TABLE app.plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.plan FORCE ROW LEVEL SECURITY;

ALTER TABLE app.subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.subscription FORCE ROW LEVEL SECURITY;

ALTER TABLE app.purchase ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase FORCE ROW LEVEL SECURITY;

ALTER TABLE app.purchase_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_item FORCE ROW LEVEL SECURITY;

ALTER TABLE app.contribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.contribution FORCE ROW LEVEL SECURITY;

ALTER TABLE app.payment_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payment_request FORCE ROW LEVEL SECURITY;

ALTER TABLE app.webhook_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.webhook_event FORCE ROW LEVEL SECURITY;

ALTER TABLE app.payment_tx ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payment_tx FORCE ROW LEVEL SECURITY;

ALTER TABLE app.review_case ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.review_case FORCE ROW LEVEL SECURITY;

ALTER TABLE app.delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.delivery FORCE ROW LEVEL SECURITY;

ALTER TABLE app.solidary_unit ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.solidary_unit FORCE ROW LEVEL SECURITY;

ALTER TABLE app.payer_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payer_link FORCE ROW LEVEL SECURITY;

ALTER TABLE app.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.outbox FORCE ROW LEVEL SECURITY;

ALTER TABLE app.audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_event FORCE ROW LEVEL SECURITY;

-- merchant & app_user policies
CREATE POLICY merchant_self_isolation ON app.merchant
  FOR ALL
  TO notzara_app
  USING (id = app.current_merchant_id())
  WITH CHECK (id = app.current_merchant_id());

CREATE POLICY app_user_self_isolation ON app.app_user
  FOR SELECT
  TO notzara_app
  USING (
    id = app.current_user_id()
    OR EXISTS (
      SELECT 1
      FROM app.merchant_member mm
      WHERE mm.user_id = app.app_user.id
        AND mm.merchant_id = app.current_merchant_id()
    )
  );

-- 18 business tables: permissive tenant_isolation policies
CREATE POLICY tenant_isolation ON app.merchant_member
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.merchant_bank_account
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.person
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.consent
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.product
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.plan
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.subscription
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.purchase
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.purchase_item
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.contribution
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.payment_request
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.payment_tx
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.review_case
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.delivery
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.solidary_unit
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.payer_link
  FOR ALL TO notzara_app
  USING (merchant_id = app.current_merchant_id())
  WITH CHECK (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.outbox
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

CREATE POLICY tenant_isolation ON app.audit_event
  FOR SELECT TO notzara_app
  USING (merchant_id = app.current_merchant_id());

-- Restrictive policies for owner/admin write operations (RF-36)
CREATE POLICY owner_only_member_insert ON app.merchant_member
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() = 'owner');

CREATE POLICY owner_only_member_update ON app.merchant_member
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() = 'owner')
  WITH CHECK (app.current_role() = 'owner');

CREATE POLICY owner_admin_bank_account_insert ON app.merchant_bank_account
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_bank_account_update ON app.merchant_bank_account
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() IN ('owner', 'admin'))
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_product_insert ON app.product
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_product_update ON app.product
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() IN ('owner', 'admin'))
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_plan_insert ON app.plan
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_plan_update ON app.plan
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() IN ('owner', 'admin'))
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_subscription_insert ON app.subscription
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

CREATE POLICY owner_admin_subscription_update ON app.subscription
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() IN ('owner', 'admin'))
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

-- RF-41: only unpaid (pending) contributions can be reassigned
CREATE POLICY contribution_reassign_pending_only ON app.contribution
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (status = 'pending')
  WITH CHECK (status = 'pending');

-- Least-privilege schema & table grants for notzara_app
GRANT USAGE ON SCHEMA app TO notzara_app;

-- Non-financial / configuration tables
GRANT SELECT, INSERT (id, merchant_id, user_id, role, status), UPDATE (role, status, updated_at)
  ON app.merchant_member TO notzara_app;
GRANT SELECT, UPDATE (name, timezone, updated_at)
  ON app.merchant TO notzara_app;
GRANT SELECT
  ON app.app_user TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, pey_bank_account_id, alias, clabe_last4, is_test_account), UPDATE (alias, updated_at)
  ON app.merchant_bank_account TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, display_name, phone_e164, email), UPDATE (display_name, phone_e164, email, updated_at)
  ON app.person TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, person_id, purpose, channel, policy_version, granted_at), UPDATE (revoked_at)
  ON app.consent TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, name, description, price_centavos, is_solidary_eligible, active), UPDATE (name, description, price_centavos, is_solidary_eligible, active, version, updated_at)
  ON app.product TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, name, amount_centavos, billing_day, active), UPDATE (name, amount_centavos, billing_day, active, version, updated_at)
  ON app.plan TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, plan_id, beneficiary_person_id, payer_person_id, status), UPDATE (payer_person_id, status, paused_at, cancelled_at, updated_at)
  ON app.subscription TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, contribution_id, token_hash, expires_at), UPDATE (revoked_at, last_opened_at)
  ON app.payer_link TO notzara_app;

-- Column-restricted financial tables: notzara_app CANNOT write status/paid_at/delivered_at/cancelled_at
GRANT SELECT, INSERT (id, merchant_id, kind, total_centavos, beneficiary_person_id, subscription_id, period_key, idempotency_key, concept, expires_at, created_by_member_id)
  ON app.purchase TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, purchase_id, product_id, product_name, quantity, unit_price_centavos, line_total_centavos)
  ON app.purchase_item TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, purchase_id, payer_person_id, sequence_no, amount_centavos, concept), UPDATE (payer_person_id, updated_at)
  ON app.contribution TO notzara_app;

GRANT SELECT, INSERT (id, merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
  ON app.payment_request TO notzara_app;

-- Read-only tables for notzara_app (zero access to webhook_event; zero DELETE anywhere)
GRANT SELECT ON app.payment_tx TO notzara_app;
GRANT SELECT ON app.review_case TO notzara_app;
GRANT SELECT ON app.delivery TO notzara_app;
GRANT SELECT ON app.solidary_unit TO notzara_app;
GRANT SELECT ON app.audit_event TO notzara_app;
GRANT SELECT ON app.status_transition TO notzara_app;
GRANT SELECT ON app.outbox TO notzara_app;

-- Views (security_invoker = true)
GRANT SELECT ON app.v_purchase_progress TO notzara_app;
GRANT SELECT ON app.v_review_queue TO notzara_app;

-- App-facing functions
GRANT EXECUTE ON FUNCTION app.current_merchant_id() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.current_member_id() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.current_role() TO notzara_app;
GRANT EXECUTE ON FUNCTION app.use_tenant(uuid, uuid) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.ensure_user(text, text, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.create_merchant(uuid, text, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.activate_bank_account(uuid) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.mark_request_requested(uuid, text, text, text, timestamptz) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.mark_request_unknown(uuid, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.cancel_purchase(uuid, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.register_delivery(uuid, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.redeem_unit(text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.resolve_review(uuid, app.review_resolution, text) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.anonymize_person(uuid) TO notzara_app;
GRANT EXECUTE ON FUNCTION app.verify_audit_chain(uuid) TO notzara_app;

-- Least-privilege grants for notzara_system: USAGE on schema + EXECUTE ONLY on system functions, ZERO table/view access
GRANT USAGE ON SCHEMA app TO notzara_system;
GRANT EXECUTE ON FUNCTION app.mark_request_requested(uuid, text, text, text, timestamptz) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.mark_request_unknown(uuid, text) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.apply_payment_event(text, text, text, text, bigint, text, text, jsonb, timestamptz) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.claim_outbox(text, int) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.finish_outbox(uuid, boolean, text) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.expire_due(timestamptz) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.generate_installments(date) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.list_unknown_requests(int, int) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.purge_webhook_payloads(int) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.verify_audit_chain(uuid) TO notzara_system;
