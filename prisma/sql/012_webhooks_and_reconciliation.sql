-- 012: Webhook idempotency/concurrency/reprocessing and CU-17 creation_unknown reconciliation.

ALTER TABLE app.webhook_event
  ADD COLUMN IF NOT EXISTS retry_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz NOT NULL DEFAULT now();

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
  v_existing_we app.webhook_event%ROWTYPE;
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
    SELECT we.* INTO v_existing_we
    FROM app.webhook_event we
    WHERE we.webhook_id = p_webhook_id
    FOR UPDATE;

    IF v_existing_we.status NOT IN ('received', 'unmatched') THEN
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

    v_webhook_id := v_existing_we.id;
    UPDATE app.webhook_event
    SET
      pey_resource_id = COALESCE(NULLIF(trim(p_pey_resource_id), ''), pey_resource_id),
      pey_transaction_id = COALESCE(NULLIF(trim(p_pey_transaction_id), ''), pey_transaction_id),
      raw_payload = COALESCE(p_raw_payload, raw_payload)
    WHERE id = v_webhook_id;
  END IF;

  -- Serialize concurrent events referencing the same pey_transaction_id
  PERFORM pg_advisory_xact_lock(hashtext('pey_tx:' || p_pey_transaction_id));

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
    SELECT p.status INTO v_new_purchase_status
    FROM app.purchase p
    WHERE p.id = v_existing_tx.purchase_id;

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
      v_new_purchase_status;
    RETURN;
  END IF;

  -- Orphan / unmatched when no payment_request exists for pey_resource_id
  IF v_req_id IS NULL THEN
    SELECT mba.* INTO v_bank
    FROM app.merchant_bank_account mba
    WHERE mba.pey_bank_account_id = p_pey_bank_account_id;

    IF NOT FOUND THEN
      UPDATE app.webhook_event
      SET status = 'unmatched', processed_at = NULL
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
      VALUES (
        v_purchase.merchant_id,
        v_purchase.id,
        'SOL-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
        'available'
      )
      ON CONFLICT (purchase_id) DO NOTHING;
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

REVOKE ALL ON FUNCTION app.apply_payment_event(text, text, text, text, bigint, text, text, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_payment_event(text, text, text, text, bigint, text, text, jsonb, timestamptz) TO notzara_system;

CREATE OR REPLACE FUNCTION app.record_deferred_webhook(
  p_webhook_id text,
  p_event_type text,
  p_pey_resource_id text,
  p_pey_transaction_id text,
  p_status app.webhook_event_status,
  p_raw_payload jsonb,
  p_next_retry_seconds int DEFAULT 2
)
RETURNS TABLE (
  id uuid,
  webhook_status text,
  already_exists boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_existing app.webhook_event%ROWTYPE;
BEGIN
  IF p_status NOT IN ('received', 'processed') THEN
    RAISE EXCEPTION 'Invalid deferred webhook status: %', p_status USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.webhook_event (
    webhook_id,
    event_type,
    pey_resource_id,
    pey_transaction_id,
    status,
    raw_payload,
    processed_at,
    next_retry_at
  ) VALUES (
    p_webhook_id,
    p_event_type,
    p_pey_resource_id,
    p_pey_transaction_id,
    p_status,
    p_raw_payload,
    CASE WHEN p_status = 'processed' THEN now() ELSE NULL END,
    now() + make_interval(secs => GREATEST(0, COALESCE(p_next_retry_seconds, 2)))
  )
  ON CONFLICT (webhook_id) DO NOTHING
  RETURNING app.webhook_event.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT v_id, p_status::text, false;
    RETURN;
  END IF;

  SELECT we.* INTO v_existing
  FROM app.webhook_event we
  WHERE we.webhook_id = p_webhook_id;

  RETURN QUERY SELECT v_existing.id, v_existing.status::text, true;
END;
$$;

REVOKE ALL ON FUNCTION app.record_deferred_webhook(text, text, text, text, app.webhook_event_status, jsonb, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_deferred_webhook(text, text, text, text, app.webhook_event_status, jsonb, int) TO notzara_system;

CREATE OR REPLACE FUNCTION app.list_retryable_webhooks(p_limit int DEFAULT 20)
RETURNS TABLE (
  id uuid,
  webhook_id text,
  event_type text,
  pey_resource_id text,
  pey_transaction_id text,
  status text,
  raw_payload jsonb,
  retry_count smallint,
  received_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT
    we.id,
    we.webhook_id,
    we.event_type,
    we.pey_resource_id,
    we.pey_transaction_id,
    we.status::text AS status,
    we.raw_payload,
    we.retry_count,
    we.received_at
  FROM app.webhook_event we
  WHERE we.status IN ('received', 'unmatched')
    AND we.raw_payload IS NOT NULL
    AND we.next_retry_at <= now()
    AND we.retry_count < 12
  ORDER BY we.received_at ASC
  LIMIT GREATEST(1, LEAST(p_limit, 100));
$$;

REVOKE ALL ON FUNCTION app.list_retryable_webhooks(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_retryable_webhooks(int) TO notzara_system;

CREATE OR REPLACE FUNCTION app.bump_webhook_retry(
  p_webhook_event_id uuid,
  p_delay_seconds int DEFAULT 5,
  p_max_retries int DEFAULT 12
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_next_count int;
BEGIN
  SELECT retry_count + 1 INTO v_next_count
  FROM app.webhook_event
  WHERE id = p_webhook_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_next_count >= GREATEST(1, p_max_retries) THEN
    UPDATE app.webhook_event
    SET
      retry_count = v_next_count::smallint,
      status = 'failed',
      processed_at = now()
    WHERE id = p_webhook_event_id;
  ELSE
    UPDATE app.webhook_event
    SET
      retry_count = v_next_count::smallint,
      next_retry_at = now() + make_interval(secs => GREATEST(1, p_delay_seconds))
    WHERE id = p_webhook_event_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.bump_webhook_retry(uuid, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bump_webhook_retry(uuid, int, int) TO notzara_system;

CREATE OR REPLACE FUNCTION app.list_unknown_requests_for_reconciliation(
  p_older_than_seconds int DEFAULT 1,
  p_limit int DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  merchant_id uuid,
  contribution_id uuid,
  bank_account_id uuid,
  pey_bank_account_id text,
  channel text,
  amount_centavos bigint,
  num_ref text,
  concept text,
  expiration_seconds int,
  status text,
  unknown_reason text,
  expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT
    pr.id,
    pr.merchant_id,
    pr.contribution_id,
    pr.bank_account_id,
    mba.pey_bank_account_id,
    pr.channel::text AS channel,
    pr.amount_centavos,
    pr.num_ref,
    c.concept,
    pr.expiration_seconds,
    pr.status::text AS status,
    pr.unknown_reason,
    pr.expires_at,
    pr.created_at
  FROM app.payment_request pr
  JOIN app.merchant_bank_account mba
    ON mba.id = pr.bank_account_id
   AND mba.merchant_id = pr.merchant_id
  JOIN app.contribution c
    ON c.id = pr.contribution_id
   AND c.merchant_id = pr.merchant_id
  WHERE pr.status = 'creation_unknown'
    AND pr.created_at <= now() - make_interval(secs => GREATEST(0, p_older_than_seconds))
  ORDER BY pr.created_at ASC
  LIMIT GREATEST(1, LEAST(p_limit, 200));
$$;

REVOKE ALL ON FUNCTION app.list_unknown_requests_for_reconciliation(int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_unknown_requests_for_reconciliation(int, int) TO notzara_system;

CREATE OR REPLACE FUNCTION app.reconcile_unknown_request_cancel(
  p_request_id uuid,
  p_reason text DEFAULT 'not_found_at_provider'
)
RETURNS app.payment_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_req app.payment_request%ROWTYPE;
  v_tenant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
BEGIN
  SELECT pr.* INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF current_user = 'notzara_app' THEN
    IF v_tenant_id IS NULL OR v_tenant_id <> v_req.merchant_id THEN
      RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Forbidden: only owner or admin can reconcile unknown requests'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_req.status <> 'creation_unknown' THEN
    RAISE EXCEPTION 'Only creation_unknown payment requests can be reconciled as cancelled'
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.payment_request
  SET
    status = 'cancelled',
    unknown_reason = COALESCE(nullif(trim(p_reason), ''), 'not_found_at_provider'),
    updated_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  PERFORM app._append_audit(
    v_req.merchant_id,
    CASE WHEN v_member_id IS NOT NULL THEN 'member' ELSE 'system' END,
    v_member_id,
    'payment_request.reconciled_cancelled',
    'payment_request',
    v_req.id,
    jsonb_build_object('reason', v_req.unknown_reason, 'num_ref', v_req.num_ref)
  );

  RETURN v_req;
END;
$$;

REVOKE ALL ON FUNCTION app.reconcile_unknown_request_cancel(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reconcile_unknown_request_cancel(uuid, text) TO notzara_app, notzara_system;
