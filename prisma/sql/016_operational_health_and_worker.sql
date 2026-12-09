-- 016: Worker outbox SKIP LOCKED claiming, stale reclaim, and CU-24 operational health function.

CREATE OR REPLACE FUNCTION app.claim_outbox_for_worker(
  p_worker_id text,
  p_limit int DEFAULT 20,
  p_exclude_topics text[] DEFAULT ARRAY['test.retry']::text[]
)
RETURNS SETOF app.outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT o.id
    FROM app.outbox o
    WHERE o.status = 'pending'
      AND o.next_attempt_at <= now()
      AND o.attempts < o.max_attempts
      AND NOT (o.topic = ANY(COALESCE(p_exclude_topics, ARRAY[]::text[])))
    ORDER BY o.next_attempt_at ASC, o.created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT GREATEST(1, LEAST(p_limit, 100))
  )
  UPDATE app.outbox o
  SET
    status = 'processing',
    locked_by = p_worker_id,
    locked_at = now(),
    updated_at = now()
  FROM picked
  WHERE o.id = picked.id
  RETURNING o.*;
END;
$$;

REVOKE ALL ON FUNCTION app.claim_outbox_for_worker(text, int, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_outbox_for_worker(text, int, text[]) TO notzara_system;

CREATE OR REPLACE FUNCTION app.reclaim_stale_outbox(p_stale_seconds int DEFAULT 300)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_reclaimed int := 0;
BEGIN
  WITH reset_rows AS (
    UPDATE app.outbox o
    SET
      status = 'pending',
      locked_by = NULL,
      locked_at = NULL,
      updated_at = now()
    WHERE o.status = 'processing'
      AND o.locked_at IS NOT NULL
      AND o.locked_at <= now() - make_interval(secs => GREATEST(10, p_stale_seconds))
    RETURNING o.id
  )
  SELECT COUNT(*)::int INTO v_reclaimed FROM reset_rows;

  RETURN v_reclaimed;
END;
$$;

REVOKE ALL ON FUNCTION app.reclaim_stale_outbox(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reclaim_stale_outbox(int) TO notzara_system;

CREATE OR REPLACE FUNCTION app.get_operational_health(p_merchant_id uuid DEFAULT NULL)
RETURNS TABLE (
  merchant_id uuid,
  open_review_cases int,
  unknown_payment_requests int,
  outbox_pending int,
  outbox_processing int,
  outbox_dead int,
  webhooks_received int,
  webhooks_unmatched int,
  webhooks_invalid int,
  webhooks_failed int,
  webhooks_pending_purge int,
  audit_chain_valid boolean,
  audit_total_events bigint,
  audit_broken_seq bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant_id uuid := app.current_merchant_id();
  v_role app.member_role := app.current_role();
  v_merchant_id uuid;
  v_open_reviews int := 0;
  v_unknown_reqs int := 0;
  v_outbox_pending int := 0;
  v_outbox_processing int := 0;
  v_outbox_dead int := 0;
  v_wh_received int := 0;
  v_wh_unmatched int := 0;
  v_wh_invalid int := 0;
  v_wh_failed int := 0;
  v_wh_pending_purge int := 0;
  v_audit_valid boolean := true;
  v_audit_total bigint := 0;
  v_audit_broken bigint := NULL;
BEGIN
  IF current_user = 'notzara_app' THEN
    IF v_tenant_id IS NULL OR v_role IS NULL THEN
      RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
    END IF;
    IF v_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Forbidden: only owner or admin can inspect operational health'
        USING ERRCODE = '42501';
    END IF;
    IF p_merchant_id IS NOT NULL AND p_merchant_id <> v_tenant_id THEN
      RAISE EXCEPTION 'Forbidden: tenant mismatch' USING ERRCODE = '42501';
    END IF;
    v_merchant_id := v_tenant_id;
  ELSE
    IF p_merchant_id IS NULL THEN
      RAISE EXCEPTION 'p_merchant_id is required when invoked as system' USING ERRCODE = '22023';
    END IF;
    v_merchant_id := p_merchant_id;
  END IF;

  SELECT COUNT(*)::int INTO v_open_reviews
  FROM app.review_case rc
  WHERE rc.merchant_id = v_merchant_id
    AND rc.status = 'open';

  SELECT COUNT(*)::int INTO v_unknown_reqs
  FROM app.payment_request pr
  WHERE pr.merchant_id = v_merchant_id
    AND pr.status = 'creation_unknown';

  SELECT
    COUNT(*) FILTER (WHERE o.status = 'pending')::int,
    COUNT(*) FILTER (WHERE o.status = 'processing')::int,
    COUNT(*) FILTER (WHERE o.status = 'dead')::int
  INTO v_outbox_pending, v_outbox_processing, v_outbox_dead
  FROM app.outbox o
  WHERE o.merchant_id = v_merchant_id;

  SELECT
    COUNT(*) FILTER (WHERE we.status = 'received')::int,
    COUNT(*) FILTER (WHERE we.status = 'unmatched')::int,
    COUNT(*) FILTER (WHERE we.status = 'invalid')::int,
    COUNT(*) FILTER (WHERE we.status = 'failed')::int,
    COUNT(*) FILTER (WHERE we.raw_payload IS NOT NULL)::int
  INTO v_wh_received, v_wh_unmatched, v_wh_invalid, v_wh_failed, v_wh_pending_purge
  FROM app.webhook_event we
  WHERE we.merchant_id = v_merchant_id
     OR we.merchant_id IS NULL;

  SELECT vac.valid, vac.total_events, vac.broken_seq
  INTO v_audit_valid, v_audit_total, v_audit_broken
  FROM app.verify_audit_chain(v_merchant_id) vac;

  RETURN QUERY SELECT
    v_merchant_id,
    v_open_reviews,
    v_unknown_reqs,
    v_outbox_pending,
    v_outbox_processing,
    v_outbox_dead,
    v_wh_received,
    v_wh_unmatched,
    v_wh_invalid,
    v_wh_failed,
    v_wh_pending_purge,
    v_audit_valid,
    v_audit_total,
    v_audit_broken;
END;
$$;

REVOKE ALL ON FUNCTION app.get_operational_health(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_operational_health(uuid) TO notzara_app, notzara_system;
