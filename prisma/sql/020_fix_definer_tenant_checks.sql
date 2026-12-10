CREATE OR REPLACE FUNCTION app.mark_request_requested(p_request_id uuid, p_pey_resource_id text, p_qr_string text DEFAULT NULL::text, p_payment_url text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS app.payment_request
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE
  v_req app.payment_request%ROWTYPE;
  v_tenant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
BEGIN
  SELECT * INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF session_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> v_req.merchant_id) THEN
    RAISE EXCEPTION 'Forbidden: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  IF v_req.status NOT IN ('pending', 'creation_unknown') THEN
    RAISE EXCEPTION 'Payment request in status % cannot be marked requested', v_req.status
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.payment_request
  SET
    status = 'requested',
    pey_resource_id = p_pey_resource_id,
    qr_string = COALESCE(p_qr_string, qr_string),
    payment_url = COALESCE(p_payment_url, payment_url),
    expires_at = COALESCE(p_expires_at, expires_at),
    requested_at = now(),
    updated_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  PERFORM app._append_audit(
    v_req.merchant_id,
    CASE WHEN v_member_id IS NOT NULL THEN 'member' ELSE 'system' END,
    v_member_id,
    'payment_request.requested',
    'payment_request',
    v_req.id,
    jsonb_build_object('pey_resource_id', p_pey_resource_id, 'num_ref', v_req.num_ref)
  );

  RETURN v_req;
END;
$function$;

CREATE OR REPLACE FUNCTION app.mark_request_unknown(p_request_id uuid, p_reason text DEFAULT 'timeout'::text)
 RETURNS app.payment_request
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE
  v_req app.payment_request%ROWTYPE;
  v_tenant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
BEGIN
  SELECT * INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF session_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> v_req.merchant_id) THEN
    RAISE EXCEPTION 'Forbidden: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending payment requests can transition to creation_unknown'
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.payment_request
  SET
    status = 'creation_unknown',
    unknown_reason = COALESCE(nullif(trim(p_reason), ''), 'timeout'),
    updated_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  PERFORM app._append_audit(
    v_req.merchant_id,
    CASE WHEN v_member_id IS NOT NULL THEN 'member' ELSE 'system' END,
    v_member_id,
    'payment_request.creation_unknown',
    'payment_request',
    v_req.id,
    jsonb_build_object('reason', v_req.unknown_reason)
  );

  RETURN v_req;
END;
$function$;

CREATE OR REPLACE FUNCTION app.verify_audit_chain(p_merchant_id uuid)
 RETURNS TABLE(valid boolean, total_events bigint, broken_seq bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE
  v_tenant_id uuid := app.current_merchant_id();
  v_rec app.audit_event%ROWTYPE;
  v_expected_seq bigint := 0;
  v_expected_prev text := 'GENESIS';
  v_payload text;
  v_calc_hash text;
BEGIN
  IF session_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> p_merchant_id) THEN
    RAISE EXCEPTION 'Forbidden: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  FOR v_rec IN
    SELECT *
    FROM app.audit_event ae
    WHERE ae.merchant_id = p_merchant_id
    ORDER BY ae.seq ASC
  LOOP
    v_expected_seq := v_expected_seq + 1;

    IF v_rec.seq <> v_expected_seq OR v_rec.prev_hash <> v_expected_prev THEN
      RETURN QUERY SELECT false, v_expected_seq, v_rec.seq;
      RETURN;
    END IF;

    v_payload := v_rec.prev_hash
      || '|' || v_rec.merchant_id::text
      || '|' || v_rec.seq::text
      || '|' || v_rec.actor_type
      || '|' || COALESCE(v_rec.actor_id::text, '')
      || '|' || v_rec.action
      || '|' || v_rec.entity_type
      || '|' || v_rec.entity_id::text
      || '|' || v_rec.detail::text;

    v_calc_hash := encode(public.digest(v_payload, 'sha256'), 'hex');
    IF v_calc_hash <> v_rec.event_hash THEN
      RETURN QUERY SELECT false, v_expected_seq, v_rec.seq;
      RETURN;
    END IF;

    v_expected_prev := v_rec.event_hash;
  END LOOP;

  RETURN QUERY SELECT true, v_expected_seq, NULL::bigint;
END;
$function$;

CREATE OR REPLACE FUNCTION app.reconcile_unknown_request_cancel(p_request_id uuid, p_reason text DEFAULT 'not_found_at_provider'::text)
 RETURNS app.payment_request
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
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

  IF session_user = 'notzara_app' THEN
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
$function$;
