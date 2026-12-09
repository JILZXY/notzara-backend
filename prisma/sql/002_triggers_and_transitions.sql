-- 002: Allowed state transitions, deferred sum triggers, guards, and immutability.

INSERT INTO app.status_transition (entity_type, from_status, to_status) VALUES
  -- purchase: paid -> delivered is the only exit from paid; no COVERED
  ('purchase', 'open', 'partial'),
  ('purchase', 'open', 'paid'),
  ('purchase', 'open', 'cancelled'),
  ('purchase', 'open', 'expired'),
  ('purchase', 'open', 'review'),
  ('purchase', 'partial', 'paid'),
  ('purchase', 'partial', 'review'),
  ('purchase', 'review', 'paid'),
  ('purchase', 'review', 'cancelled'),
  ('purchase', 'review', 'expired'),
  ('purchase', 'paid', 'delivered'),

  -- contribution
  ('contribution', 'pending', 'paid'),
  ('contribution', 'pending', 'review'),
  ('contribution', 'pending', 'cancelled'),
  ('contribution', 'review', 'paid'),
  ('contribution', 'review', 'cancelled'),

  -- payment_request (RN-23 allows expired -> paid on late exact confirmation)
  ('payment_request', 'pending', 'requested'),
  ('payment_request', 'pending', 'creation_unknown'),
  ('payment_request', 'pending', 'cancelled'),
  ('payment_request', 'pending', 'expired'),
  ('payment_request', 'requested', 'paid'),
  ('payment_request', 'requested', 'expired'),
  ('payment_request', 'requested', 'review'),
  ('payment_request', 'requested', 'cancelled'),
  ('payment_request', 'creation_unknown', 'requested'),
  ('payment_request', 'creation_unknown', 'paid'),
  ('payment_request', 'creation_unknown', 'expired'),
  ('payment_request', 'creation_unknown', 'review'),
  ('payment_request', 'creation_unknown', 'cancelled'),
  ('payment_request', 'expired', 'paid'),
  ('payment_request', 'review', 'paid'),

  -- solidary_unit
  ('solidary_unit', 'available', 'redeemed'),
  ('solidary_unit', 'available', 'void')
ON CONFLICT DO NOTHING;

-- Enforce status transitions via status_transition table
CREATE OR REPLACE FUNCTION app.enforce_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_entity text := TG_ARGV[0];
  v_old text := OLD.status::text;
  v_new text := NEW.status::text;
BEGIN
  IF v_old = v_new THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM app.status_transition st
    WHERE st.entity_type = v_entity
      AND st.from_status = v_old
      AND st.to_status = v_new
  ) THEN
    RAISE EXCEPTION 'Invalid % status transition: % -> %', v_entity, v_old, v_new
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_purchase_status_transition
  BEFORE UPDATE OF status ON app.purchase
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_status_transition('purchase');

CREATE TRIGGER trg_contribution_status_transition
  BEFORE UPDATE OF status ON app.contribution
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_status_transition('contribution');

CREATE TRIGGER trg_payment_request_status_transition
  BEFORE UPDATE OF status ON app.payment_request
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_status_transition('payment_request');

CREATE TRIGGER trg_solidary_unit_status_transition
  BEFORE UPDATE OF status ON app.solidary_unit
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_status_transition('solidary_unit');

-- Deferred sum checks for purchase_item and contribution
CREATE OR REPLACE FUNCTION app._verify_purchase_items_sum(p_purchase_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_total bigint;
  v_item_count bigint;
  v_item_sum bigint;
BEGIN
  IF p_purchase_id IS NULL THEN
    RETURN;
  END IF;

  SELECT total_centavos INTO v_total
  FROM app.purchase
  WHERE id = p_purchase_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(line_total_centavos), 0)
  INTO v_item_count, v_item_sum
  FROM app.purchase_item
  WHERE purchase_id = p_purchase_id;

  IF v_item_count > 0 AND v_item_sum <> v_total THEN
    RAISE EXCEPTION 'Purchase items sum (%) does not match purchase total (%)', v_item_sum, v_total
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.trg_check_items_sum_from_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app._verify_purchase_items_sum(OLD.purchase_id);
  ELSE
    PERFORM app._verify_purchase_items_sum(NEW.purchase_id);
    IF TG_OP = 'UPDATE' AND OLD.purchase_id IS DISTINCT FROM NEW.purchase_id THEN
      PERFORM app._verify_purchase_items_sum(OLD.purchase_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.trg_check_items_sum_from_purchase()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  PERFORM app._verify_purchase_items_sum(NEW.id);
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ctrg_purchase_items_sum_item
  AFTER INSERT OR UPDATE OR DELETE ON app.purchase_item
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app.trg_check_items_sum_from_item();

CREATE CONSTRAINT TRIGGER ctrg_purchase_items_sum_purchase
  AFTER UPDATE OF total_centavos ON app.purchase
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app.trg_check_items_sum_from_purchase();

CREATE OR REPLACE FUNCTION app._verify_purchase_contributions_sum(p_purchase_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_status app.purchase_status;
  v_total bigint;
  v_contrib_count bigint;
  v_contrib_sum bigint;
BEGIN
  IF p_purchase_id IS NULL THEN
    RETURN;
  END IF;

  SELECT status, total_centavos INTO v_status, v_total
  FROM app.purchase
  WHERE id = p_purchase_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_status IN ('cancelled', 'expired') THEN
    RETURN;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(amount_centavos), 0)
  INTO v_contrib_count, v_contrib_sum
  FROM app.contribution
  WHERE purchase_id = p_purchase_id
    AND status <> 'cancelled';

  IF v_contrib_count > 0 AND v_contrib_sum <> v_total THEN
    RAISE EXCEPTION 'Live contributions sum (%) does not match purchase total (%)', v_contrib_sum, v_total
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.trg_check_contributions_sum_from_contrib()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app._verify_purchase_contributions_sum(OLD.purchase_id);
  ELSE
    PERFORM app._verify_purchase_contributions_sum(NEW.purchase_id);
    IF TG_OP = 'UPDATE' AND OLD.purchase_id IS DISTINCT FROM NEW.purchase_id THEN
      PERFORM app._verify_purchase_contributions_sum(OLD.purchase_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.trg_check_contributions_sum_from_purchase()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  PERFORM app._verify_purchase_contributions_sum(NEW.id);
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ctrg_purchase_contributions_sum_contrib
  AFTER INSERT OR UPDATE OR DELETE ON app.contribution
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app.trg_check_contributions_sum_from_contrib();

CREATE CONSTRAINT TRIGGER ctrg_purchase_contributions_sum_purchase
  AFTER UPDATE OF total_centavos, status ON app.purchase
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION app.trg_check_contributions_sum_from_purchase();

-- RN-16 & amount/state guard on payment_request insert
CREATE OR REPLACE FUNCTION app.guard_payment_request_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_bank_status app.bank_account_status;
  v_contrib_status app.contribution_status;
  v_contrib_amount bigint;
  v_purchase_status app.purchase_status;
BEGIN
  SELECT mba.status INTO v_bank_status
  FROM app.merchant_bank_account mba
  WHERE mba.id = NEW.bank_account_id
    AND mba.merchant_id = NEW.merchant_id;

  IF NOT FOUND OR v_bank_status <> 'active' THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: destination bank account must be active'
      USING ERRCODE = '23514';
  END IF;

  SELECT c.status, c.amount_centavos, p.status
  INTO v_contrib_status, v_contrib_amount, v_purchase_status
  FROM app.contribution c
  JOIN app.purchase p ON p.id = c.purchase_id
  WHERE c.id = NEW.contribution_id
    AND c.merchant_id = NEW.merchant_id;

  IF NOT FOUND OR v_contrib_status <> 'pending' THEN
    RAISE EXCEPTION 'Contribution must be pending to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  IF v_purchase_status NOT IN ('open', 'partial') THEN
    RAISE EXCEPTION 'Purchase must be open or partial to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.amount_centavos <> v_contrib_amount THEN
    RAISE EXCEPTION 'Payment request amount (%) must equal contribution amount (%)', NEW.amount_centavos, v_contrib_amount
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_payment_request_insert
  BEFORE INSERT ON app.payment_request
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_payment_request_insert();

-- Immutability of audit_event
CREATE OR REPLACE FUNCTION app.prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_event is append-only and immutable'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_prevent_audit_mutation
  BEFORE UPDATE OR DELETE ON app.audit_event
  FOR EACH ROW
  EXECUTE FUNCTION app.prevent_audit_mutation();

-- RN-19: financial records are never deleted
CREATE OR REPLACE FUNCTION app.prevent_financial_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'RN-19: financial records in % cannot be deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_no_delete_purchase BEFORE DELETE ON app.purchase FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_purchase_item BEFORE DELETE ON app.purchase_item FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_contribution BEFORE DELETE ON app.contribution FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_payment_request BEFORE DELETE ON app.payment_request FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_webhook_event BEFORE DELETE ON app.webhook_event FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_payment_tx BEFORE DELETE ON app.payment_tx FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_review_case BEFORE DELETE ON app.review_case FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_delivery BEFORE DELETE ON app.delivery FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_solidary_unit BEFORE DELETE ON app.solidary_unit FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
CREATE TRIGGER trg_no_delete_outbox BEFORE DELETE ON app.outbox FOR EACH ROW EXECUTE FUNCTION app.prevent_financial_delete();
