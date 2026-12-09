-- 007: Qualify column references in app.cancel_purchase to avoid RETURNS TABLE OUT-parameter ambiguity.

CREATE OR REPLACE FUNCTION app.cancel_purchase(
  p_purchase_id uuid,
  p_reason text DEFAULT 'cancelled_by_merchant'
)
RETURNS TABLE (
  purchase_id uuid,
  status app.purchase_status,
  review_case_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_purchase app.purchase%ROWTYPE;
  v_has_paid boolean := false;
  v_review_id uuid;
BEGIN
  IF v_merchant_id IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_purchase
  FROM app.purchase p
  WHERE p.id = p_purchase_id
    AND p.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_purchase.status IN ('paid', 'delivered') THEN
    RAISE EXCEPTION 'RN-03: paid or delivered purchase cannot be cancelled'
      USING ERRCODE = '23514';
  END IF;

  IF v_purchase.status IN ('cancelled', 'expired') THEN
    RETURN QUERY SELECT v_purchase.id, v_purchase.status, NULL::uuid;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM app.contribution c
    WHERE c.purchase_id = v_purchase.id
      AND c.status = 'paid'
  ) INTO v_has_paid;

  IF v_has_paid THEN
    IF v_purchase.status <> 'review' THEN
      UPDATE app.purchase p
      SET status = 'review', updated_at = now()
      WHERE p.id = v_purchase.id;
    END IF;

    INSERT INTO app.review_case (
      merchant_id,
      purchase_id,
      reason,
      status,
      detail
    ) VALUES (
      v_merchant_id,
      v_purchase.id,
      'cancelled_with_paid',
      'open',
      COALESCE(nullif(trim(p_reason), ''), 'Cancel requested with confirmed contributions')
    )
    RETURNING id INTO v_review_id;

    INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
    VALUES (
      v_merchant_id,
      'review.opened:' || v_review_id::text,
      'review.opened',
      jsonb_build_object('purchase_id', v_purchase.id, 'review_case_id', v_review_id)
    )
    ON CONFLICT (event_key) DO NOTHING;

    PERFORM app._append_audit(
      v_merchant_id,
      'member',
      v_member_id,
      'purchase.review_on_cancel',
      'purchase',
      v_purchase.id,
      jsonb_build_object('review_case_id', v_review_id)
    );

    PERFORM pg_notify(
      'notzara_progress',
      json_build_object('merchant_id', v_merchant_id, 'purchase_id', v_purchase.id, 'status', 'review')::text
    );

    RETURN QUERY SELECT v_purchase.id, 'review'::app.purchase_status, v_review_id;
    RETURN;
  END IF;

  UPDATE app.payment_request pr
  SET status = 'cancelled', updated_at = now()
  WHERE pr.contribution_id IN (
    SELECT c.id FROM app.contribution c WHERE c.purchase_id = v_purchase.id
  )
  AND pr.status IN ('pending', 'requested', 'creation_unknown');

  UPDATE app.contribution c
  SET status = 'cancelled', updated_at = now()
  WHERE c.purchase_id = v_purchase.id
    AND c.status = 'pending';

  UPDATE app.purchase p
  SET
    status = 'cancelled',
    cancelled_at = now(),
    cancel_reason = COALESCE(nullif(trim(p_reason), ''), 'cancelled_by_merchant'),
    updated_at = now()
  WHERE p.id = v_purchase.id;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'purchase.cancelled',
    'purchase',
    v_purchase.id,
    jsonb_build_object('reason', COALESCE(nullif(trim(p_reason), ''), 'cancelled_by_merchant'))
  );

  PERFORM pg_notify(
    'notzara_progress',
    json_build_object('merchant_id', v_merchant_id, 'purchase_id', v_purchase.id, 'status', 'cancelled')::text
  );

  RETURN QUERY SELECT v_purchase.id, 'cancelled'::app.purchase_status, NULL::uuid;
END;
$$;
