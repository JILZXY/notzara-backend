-- 006: Make trigger functions SECURITY DEFINER (so deferred triggers succeed when invoked via notzara_system functions),
-- grant EXECUTE on trigger functions to notzara_system, and remove ambiguous purchase_id reference in apply_payment_event.

ALTER FUNCTION app.enforce_status_transition() SECURITY DEFINER;
ALTER FUNCTION app._verify_purchase_items_sum(uuid) SECURITY DEFINER;
ALTER FUNCTION app.trg_check_items_sum_from_item() SECURITY DEFINER;
ALTER FUNCTION app.trg_check_items_sum_from_purchase() SECURITY DEFINER;
ALTER FUNCTION app._verify_purchase_contributions_sum(uuid) SECURITY DEFINER;
ALTER FUNCTION app.trg_check_contributions_sum_from_contrib() SECURITY DEFINER;
ALTER FUNCTION app.trg_check_contributions_sum_from_purchase() SECURITY DEFINER;
ALTER FUNCTION app.guard_payment_request_insert() SECURITY DEFINER;
ALTER FUNCTION app.prevent_audit_mutation() SECURITY DEFINER;
ALTER FUNCTION app.prevent_financial_delete() SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION app.enforce_status_transition() TO notzara_system;
GRANT EXECUTE ON FUNCTION app._verify_purchase_items_sum(uuid) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.trg_check_items_sum_from_item() TO notzara_system;
GRANT EXECUTE ON FUNCTION app.trg_check_items_sum_from_purchase() TO notzara_system;
GRANT EXECUTE ON FUNCTION app._verify_purchase_contributions_sum(uuid) TO notzara_system;
GRANT EXECUTE ON FUNCTION app.trg_check_contributions_sum_from_contrib() TO notzara_system;
GRANT EXECUTE ON FUNCTION app.trg_check_contributions_sum_from_purchase() TO notzara_system;
GRANT EXECUTE ON FUNCTION app.guard_payment_request_insert() TO notzara_system;
GRANT EXECUTE ON FUNCTION app.prevent_audit_mutation() TO notzara_system;
GRANT EXECUTE ON FUNCTION app.prevent_financial_delete() TO notzara_system;

CREATE OR REPLACE FUNCTION app.apply_payment_event(
  p_webhook_id text,
  p_event_type text,
  p_pey_resource_id text,
  p_pey_transaction_id text,
  p_amount_centavos bigint,
  p_num_ref text,
  p_pey_bank_account_id text,
  p_raw_payload jsonb DEFAULT NULL,
  p_confirmed_at timestamptz DEFAULT now()
)
RETURNS TABLE (
  webhook_status app.webhook_event_status,
  classification app.payment_tx_classification,
  payment_tx_id uuid,
  purchase_id uuid,
  purchase_status app.purchase_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_webhook_id uuid;
  v_req_id uuid;
  v_req app.payment_request%ROWTYPE;
  v_contrib app.contribution%ROWTYPE;
  v_purchase app.purchase%ROWTYPE;
  v_bank app.merchant_bank_account%ROWTYPE;
  v_existing_tx app.payment_tx%ROWTYPE;
  v_tx_id uuid;
  v_review_id uuid;
  v_confirmed_sum bigint;
  v_new_purchase_status app.purchase_status;
  v_discrepancy_parts text[] := ARRAY[]::text[];
  v_now timestamptz := COALESCE(p_confirmed_at, now());
BEGIN
  IF p_amount_centavos IS NULL OR p_amount_centavos <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive integer centavos' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.webhook_event (
    webhook_id,
    event_type,
    pey_resource_id,
    pey_transaction_id,
    status,
    raw_payload
  ) VALUES (
    p_webhook_id,
    p_event_type,
    p_pey_resource_id,
    p_pey_transaction_id,
    'received',
    p_raw_payload
  )
  ON CONFLICT (webhook_id) DO NOTHING
  RETURNING id INTO v_webhook_id;

  IF v_webhook_id IS NULL THEN
    SELECT pt.* INTO v_existing_tx
    FROM app.payment_tx pt
    WHERE pt.pey_transaction_id = p_pey_transaction_id;

    IF FOUND THEN
      SELECT p.status INTO v_new_purchase_status
      FROM app.purchase p
      WHERE p.id = v_existing_tx.purchase_id;

      RETURN QUERY SELECT
        'duplicate'::app.webhook_event_status,
        v_existing_tx.classification,
        v_existing_tx.id,
        v_existing_tx.purchase_id,
        v_new_purchase_status;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      'duplicate'::app.webhook_event_status,
      NULL::app.payment_tx_classification,
      NULL::uuid,
      NULL::uuid,
      NULL::app.purchase_status;
    RETURN;
  END IF;

  SELECT pr.id INTO v_req_id
  FROM app.payment_request pr
  WHERE pr.pey_resource_id = p_pey_resource_id;

  IF v_req_id IS NOT NULL THEN
    -- Fixed lock order: purchase -> contribution -> payment_request
    SELECT p.* INTO v_purchase
    FROM app.purchase p
    JOIN app.contribution c ON c.purchase_id = p.id
    JOIN app.payment_request pr ON pr.contribution_id = c.id
    WHERE pr.id = v_req_id
    FOR UPDATE OF p;

    SELECT c.* INTO v_contrib
    FROM app.contribution c
    JOIN app.payment_request pr ON pr.contribution_id = c.id
    WHERE pr.id = v_req_id
    FOR UPDATE OF c;

    SELECT pr.* INTO v_req
    FROM app.payment_request pr
    WHERE pr.id = v_req_id
    FOR UPDATE;
  END IF;

  -- Deduplicate by pey_transaction_id
  SELECT pt.* INTO v_existing_tx
  FROM app.payment_tx pt
  WHERE pt.pey_transaction_id = p_pey_transaction_id;

  IF FOUND THEN
    UPDATE app.webhook_event
    SET
      merchant_id = v_existing_tx.merchant_id,
      status = 'duplicate',
      processed_at = now()
    WHERE id = v_webhook_id;

    RETURN QUERY SELECT
      'duplicate'::app.webhook_event_status,
      v_existing_tx.classification,
      v_existing_tx.id,
      v_existing_tx.purchase_id,
      v_purchase.status;
    RETURN;
  END IF;

  -- Orphan / unmatched when no payment_request exists for pey_resource_id
  IF v_req_id IS NULL THEN
    SELECT mba.* INTO v_bank
    FROM app.merchant_bank_account mba
    WHERE mba.pey_bank_account_id = p_pey_bank_account_id;

    IF NOT FOUND THEN
      UPDATE app.webhook_event
      SET status = 'unmatched', processed_at = now()
      WHERE id = v_webhook_id;

      RETURN QUERY SELECT
        'unmatched'::app.webhook_event_status,
        NULL::app.payment_tx_classification,
        NULL::uuid,
        NULL::uuid,
        NULL::app.purchase_status;
      RETURN;
    END IF;

    INSERT INTO app.payment_tx (
      merchant_id,
      webhook_event_id,
      bank_account_id,
      pey_transaction_id,
      amount_centavos,
      classification,
      discrepancy_detail,
      confirmed_at
    ) VALUES (
      v_bank.merchant_id,
      v_webhook_id,
      v_bank.id,
      p_pey_transaction_id,
      p_amount_centavos,
      'orphan',
      'No payment_request matched pey_resource_id',
      v_now
    )
    RETURNING id INTO v_tx_id;

    INSERT INTO app.review_case (
      merchant_id,
      payment_tx_id,
      reason,
      status,
      detail
    ) VALUES (
      v_bank.merchant_id,
      v_tx_id,
      'orphan_payment',
      'open',
      'Webhook payment did not match any payment_request'
    )
    RETURNING id INTO v_review_id;

    UPDATE app.webhook_event
    SET merchant_id = v_bank.merchant_id, status = 'processed', processed_at = now()
    WHERE id = v_webhook_id;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_bank.merchant_id,
      'review.opened:' || v_review_id::text,
      'review.opened',
      jsonb_build_object('review_case_id', v_review_id, 'payment_tx_id', v_tx_id)
    )
    ON CONFLICT (event_key) DO NOTHING;

    PERFORM app._append_audit(
      v_bank.merchant_id,
      'system',
      NULL,
      'payment.orphan',
      'payment_tx',
      v_tx_id,
      jsonb_build_object('review_case_id', v_review_id)
    );

    PERFORM pg_notify(
      'notzara_progress',
      json_build_object('merchant_id', v_bank.merchant_id, 'review_case_id', v_review_id, 'status', 'review_opened')::text
    );

    RETURN QUERY SELECT
      'processed'::app.webhook_event_status,
      'orphan'::app.payment_tx_classification,
      v_tx_id,
      NULL::uuid,
      NULL::app.purchase_status;
    RETURN;
  END IF;

  -- Check discrepancy against expected request + bank account
  SELECT * INTO v_bank
  FROM app.merchant_bank_account mba
  WHERE mba.id = v_req.bank_account_id;

  IF p_amount_centavos <> v_req.amount_centavos THEN
    v_discrepancy_parts := array_append(v_discrepancy_parts, 'amount_mismatch');
  END IF;
  IF p_num_ref IS DISTINCT FROM v_req.num_ref THEN
    v_discrepancy_parts := array_append(v_discrepancy_parts, 'num_ref_mismatch');
  END IF;
  IF p_pey_bank_account_id IS DISTINCT FROM v_bank.pey_bank_account_id THEN
    v_discrepancy_parts := array_append(v_discrepancy_parts, 'bank_account_mismatch');
  END IF;

  IF array_length(v_discrepancy_parts, 1) IS NOT NULL THEN
    INSERT INTO app.payment_tx (
      merchant_id,
      webhook_event_id,
      payment_request_id,
      contribution_id,
      purchase_id,
      bank_account_id,
      pey_transaction_id,
      amount_centavos,
      classification,
      discrepancy_detail,
      confirmed_at
    ) VALUES (
      v_purchase.merchant_id,
      v_webhook_id,
      v_req.id,
      v_contrib.id,
      v_purchase.id,
      v_bank.id,
      p_pey_transaction_id,
      p_amount_centavos,
      'discrepancy',
      array_to_string(v_discrepancy_parts, ','),
      v_now
    )
    RETURNING id INTO v_tx_id;

    INSERT INTO app.review_case (
      merchant_id,
      purchase_id,
      contribution_id,
      payment_request_id,
      payment_tx_id,
      reason,
      status,
      detail
    ) VALUES (
      v_purchase.merchant_id,
      v_purchase.id,
      v_contrib.id,
      v_req.id,
      v_tx_id,
      'discrepancy',
      'open',
      array_to_string(v_discrepancy_parts, ',')
    )
    RETURNING id INTO v_review_id;

    UPDATE app.webhook_event
    SET merchant_id = v_purchase.merchant_id, status = 'processed', processed_at = now()
    WHERE id = v_webhook_id;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_purchase.merchant_id,
      'review.opened:' || v_review_id::text,
      'review.opened',
      jsonb_build_object('purchase_id', v_purchase.id, 'review_case_id', v_review_id, 'payment_tx_id', v_tx_id)
    )
    ON CONFLICT (event_key) DO NOTHING;

    PERFORM app._append_audit(
      v_purchase.merchant_id,
      'system',
      NULL,
      'payment.discrepancy',
      'payment_tx',
      v_tx_id,
      jsonb_build_object('detail', array_to_string(v_discrepancy_parts, ','), 'review_case_id', v_review_id)
    );

    PERFORM pg_notify(
      'notzara_progress',
      json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', 'review_opened')::text
    );

    RETURN QUERY SELECT
      'processed'::app.webhook_event_status,
      'discrepancy'::app.payment_tx_classification,
      v_tx_id,
      v_purchase.id,
      v_purchase.status;
    RETURN;
  END IF;

  -- RN-23 / RN-26: Payment arriving on cancelled or expired purchase goes to Review and does NOT reopen
  IF v_purchase.status IN ('cancelled', 'expired') THEN
    INSERT INTO app.payment_tx (
      merchant_id,
      webhook_event_id,
      payment_request_id,
      contribution_id,
      purchase_id,
      bank_account_id,
      pey_transaction_id,
      amount_centavos,
      classification,
      discrepancy_detail,
      confirmed_at
    ) VALUES (
      v_purchase.merchant_id,
      v_webhook_id,
      v_req.id,
      v_contrib.id,
      v_purchase.id,
      v_bank.id,
      p_pey_transaction_id,
      p_amount_centavos,
      'orphan',
      'Purchase already ' || v_purchase.status::text,
      v_now
    )
    RETURNING id INTO v_tx_id;

    INSERT INTO app.review_case (
      merchant_id,
      purchase_id,
      contribution_id,
      payment_request_id,
      payment_tx_id,
      reason,
      status,
      detail
    ) VALUES (
      v_purchase.merchant_id,
      v_purchase.id,
      v_contrib.id,
      v_req.id,
      v_tx_id,
      'late_payment_closed',
      'open',
      'Payment received for closed purchase (' || v_purchase.status::text || ')'
    )
    RETURNING id INTO v_review_id;

    UPDATE app.webhook_event
    SET merchant_id = v_purchase.merchant_id, status = 'processed', processed_at = now()
    WHERE id = v_webhook_id;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_purchase.merchant_id,
      'review.opened:' || v_review_id::text,
      'review.opened',
      jsonb_build_object('purchase_id', v_purchase.id, 'review_case_id', v_review_id, 'payment_tx_id', v_tx_id)
    )
    ON CONFLICT (event_key) DO NOTHING;

    PERFORM app._append_audit(
      v_purchase.merchant_id,
      'system',
      NULL,
      'payment.late_closed',
      'payment_tx',
      v_tx_id,
      jsonb_build_object('purchase_status', v_purchase.status::text, 'review_case_id', v_review_id)
    );

    PERFORM pg_notify(
      'notzara_progress',
      json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', 'review_opened')::text
    );

    RETURN QUERY SELECT
      'processed'::app.webhook_event_status,
      'orphan'::app.payment_tx_classification,
      v_tx_id,
      v_purchase.id,
      v_purchase.status;
    RETURN;
  END IF;

  -- RN-05 / RN-03: Second real payment on same QR or already-paid contribution/purchase => excess to Review
  IF v_contrib.status = 'paid'
     OR v_purchase.status IN ('paid', 'delivered')
     OR EXISTS (
       SELECT 1 FROM app.payment_tx pt
       WHERE pt.contribution_id = v_contrib.id
         AND pt.classification = 'applied'
     ) THEN
    INSERT INTO app.payment_tx (
      merchant_id,
      webhook_event_id,
      payment_request_id,
      contribution_id,
      purchase_id,
      bank_account_id,
      pey_transaction_id,
      amount_centavos,
      classification,
      discrepancy_detail,
      confirmed_at
    ) VALUES (
      v_purchase.merchant_id,
      v_webhook_id,
      v_req.id,
      v_contrib.id,
      v_purchase.id,
      v_bank.id,
      p_pey_transaction_id,
      p_amount_centavos,
      'excess',
      'Second or excess payment on already paid contribution',
      v_now
    )
    RETURNING id INTO v_tx_id;

    INSERT INTO app.review_case (
      merchant_id,
      purchase_id,
      contribution_id,
      payment_request_id,
      payment_tx_id,
      reason,
      status,
      detail
    ) VALUES (
      v_purchase.merchant_id,
      v_purchase.id,
      v_contrib.id,
      v_req.id,
      v_tx_id,
      'excess_payment',
      'open',
      'Excess payment received for contribution ' || v_contrib.id::text
    )
    RETURNING id INTO v_review_id;

    UPDATE app.webhook_event
    SET merchant_id = v_purchase.merchant_id, status = 'processed', processed_at = now()
    WHERE id = v_webhook_id;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_purchase.merchant_id,
      'review.opened:' || v_review_id::text,
      'review.opened',
      jsonb_build_object('purchase_id', v_purchase.id, 'review_case_id', v_review_id, 'payment_tx_id', v_tx_id)
    )
    ON CONFLICT (event_key) DO NOTHING;

    PERFORM app._append_audit(
      v_purchase.merchant_id,
      'system',
      NULL,
      'payment.excess',
      'payment_tx',
      v_tx_id,
      jsonb_build_object('review_case_id', v_review_id)
    );

    PERFORM pg_notify(
      'notzara_progress',
      json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', 'review_opened')::text
    );

    RETURN QUERY SELECT
      'processed'::app.webhook_event_status,
      'excess'::app.payment_tx_classification,
      v_tx_id,
      v_purchase.id,
      v_purchase.status;
    RETURN;
  END IF;

  -- Valid applied payment (including RN-23 late exact payment when request expired but contribution pending)
  INSERT INTO app.payment_tx (
    merchant_id,
    webhook_event_id,
    payment_request_id,
    contribution_id,
    purchase_id,
    bank_account_id,
    pey_transaction_id,
    amount_centavos,
    classification,
    confirmed_at
  ) VALUES (
    v_purchase.merchant_id,
    v_webhook_id,
    v_req.id,
    v_contrib.id,
    v_purchase.id,
    v_bank.id,
    p_pey_transaction_id,
    p_amount_centavos,
    'applied',
    v_now
  )
  RETURNING id INTO v_tx_id;

  IF v_req.status <> 'paid' THEN
    UPDATE app.payment_request
    SET status = 'paid', updated_at = now()
    WHERE id = v_req.id;
  END IF;

  UPDATE app.contribution
  SET status = 'paid', paid_at = v_now, updated_at = now()
  WHERE id = v_contrib.id;

  SELECT COALESCE(SUM(c.amount_centavos), 0) INTO v_confirmed_sum
  FROM app.contribution c
  WHERE c.purchase_id = v_purchase.id
    AND c.status = 'paid';

  IF v_confirmed_sum = v_purchase.total_centavos THEN
    v_new_purchase_status := 'paid';

    UPDATE app.purchase
    SET status = 'paid', paid_at = v_now, updated_at = now()
    WHERE id = v_purchase.id;

    IF v_purchase.kind = 'solidary' THEN
      INSERT INTO app.solidary_unit (merchant_id, purchase_id, code, status)
      SELECT
        v_purchase.merchant_id,
        v_purchase.id,
        'SOL-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
        'available'
      WHERE NOT EXISTS (
        SELECT 1 FROM app.solidary_unit su WHERE su.purchase_id = v_purchase.id
      );
    END IF;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_purchase.merchant_id,
      'purchase.paid:' || v_purchase.id::text || ':' || v_tx_id::text,
      'purchase.paid',
      jsonb_build_object('purchase_id', v_purchase.id, 'payment_tx_id', v_tx_id)
    )
    ON CONFLICT (event_key) DO NOTHING;
  ELSE
    v_new_purchase_status := CASE WHEN v_purchase.status = 'open' THEN 'partial'::app.purchase_status ELSE v_purchase.status END;

    IF v_purchase.status = 'open' THEN
      UPDATE app.purchase
      SET status = 'partial', updated_at = now()
      WHERE id = v_purchase.id;
    END IF;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_purchase.merchant_id,
      'purchase.progress:' || v_purchase.id::text || ':' || v_tx_id::text,
      'purchase.progress',
      jsonb_build_object('purchase_id', v_purchase.id, 'payment_tx_id', v_tx_id, 'confirmed_centavos', v_confirmed_sum)
    )
    ON CONFLICT (event_key) DO NOTHING;
  END IF;

  UPDATE app.webhook_event
  SET merchant_id = v_purchase.merchant_id, status = 'processed', processed_at = now()
  WHERE id = v_webhook_id;

  PERFORM app._append_audit(
    v_purchase.merchant_id,
    'system',
    NULL,
    'payment.applied',
    'payment_tx',
    v_tx_id,
    jsonb_build_object(
      'purchase_id', v_purchase.id,
      'contribution_id', v_contrib.id,
      'purchase_status', v_new_purchase_status::text,
      'amount_centavos', p_amount_centavos
    )
  );

  PERFORM pg_notify(
    'notzara_progress',
    json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', v_new_purchase_status::text)::text
  );

  RETURN QUERY SELECT
    'processed'::app.webhook_event_status,
    'applied'::app.payment_tx_classification,
    v_tx_id,
    v_purchase.id,
    v_new_purchase_status;
END;
$$;
