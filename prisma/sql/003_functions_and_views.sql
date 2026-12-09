-- 003: Context helpers, 19 DB API functions (SECURITY DEFINER), audit chain, and views.

CREATE OR REPLACE FUNCTION app.current_merchant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = app, public, pg_temp
AS $$
  SELECT nullif(current_setting('app.current_merchant_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = app, public, pg_temp
AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.current_member_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = app, public, pg_temp
AS $$
  SELECT nullif(current_setting('app.current_member_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.current_role()
RETURNS app.member_role
LANGUAGE sql
STABLE
SET search_path = app, public, pg_temp
AS $$
  SELECT nullif(current_setting('app.current_role', true), '')::app.member_role;
$$;

-- Internal immutable audit append with per-merchant advisory lock and SHA-256 hash chain
CREATE OR REPLACE FUNCTION app._append_audit(
  p_merchant_id uuid,
  p_actor_type text,
  p_actor_id uuid,
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_detail jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_last_seq bigint;
  v_last_hash text;
  v_seq bigint;
  v_prev_hash text;
  v_detail jsonb := COALESCE(p_detail, '{}'::jsonb);
  v_payload text;
  v_event_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || p_merchant_id::text));

  SELECT ae.seq, ae.event_hash
  INTO v_last_seq, v_last_hash
  FROM app.audit_event ae
  WHERE ae.merchant_id = p_merchant_id
  ORDER BY ae.seq DESC
  LIMIT 1;

  v_seq := COALESCE(v_last_seq, 0) + 1;
  v_prev_hash := COALESCE(v_last_hash, 'GENESIS');
  v_payload := v_prev_hash
    || '|' || p_merchant_id::text
    || '|' || v_seq::text
    || '|' || p_actor_type
    || '|' || COALESCE(p_actor_id::text, '')
    || '|' || p_action
    || '|' || p_entity_type
    || '|' || p_entity_id::text
    || '|' || v_detail::text;

  v_event_hash := encode(public.digest(v_payload, 'sha256'), 'hex');

  INSERT INTO app.audit_event (
    merchant_id,
    seq,
    actor_type,
    actor_id,
    action,
    entity_type,
    entity_id,
    detail,
    prev_hash,
    event_hash
  ) VALUES (
    p_merchant_id,
    v_seq,
    p_actor_type,
    p_actor_id,
    p_action,
    p_entity_type,
    p_entity_id,
    v_detail,
    v_prev_hash,
    v_event_hash
  );

  RETURN v_seq;
END;
$$;

-- 1. use_tenant
CREATE OR REPLACE FUNCTION app.use_tenant(p_user_id uuid, p_merchant_id uuid)
RETURNS TABLE (
  member_id uuid,
  user_id uuid,
  merchant_id uuid,
  role app.member_role
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_member app.merchant_member%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_merchant_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden: user_id and merchant_id are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT mm.* INTO v_member
  FROM app.merchant_member mm
  WHERE mm.user_id = p_user_id
    AND mm.merchant_id = p_merchant_id
    AND mm.status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Forbidden: active merchant membership not found'
      USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.current_user_id', p_user_id::text, true);
  PERFORM set_config('app.current_merchant_id', p_merchant_id::text, true);
  PERFORM set_config('app.current_role', v_member.role::text, true);
  PERFORM set_config('app.current_member_id', v_member.id::text, true);

  RETURN QUERY
  SELECT v_member.id, v_member.user_id, v_member.merchant_id, v_member.role;
END;
$$;

-- 2. ensure_user
CREATE OR REPLACE FUNCTION app.ensure_user(
  p_auth_subject text,
  p_email text DEFAULT NULL,
  p_display_name text DEFAULT 'Usuario Notzara'
)
RETURNS app.app_user
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_user app.app_user%ROWTYPE;
BEGIN
  IF p_auth_subject IS NULL OR char_length(trim(p_auth_subject)) = 0 THEN
    RAISE EXCEPTION 'auth_subject is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.app_user (auth_subject, email, display_name)
  VALUES (
    trim(p_auth_subject),
    nullif(trim(p_email), ''),
    COALESCE(nullif(trim(p_display_name), ''), 'Usuario Notzara')
  )
  ON CONFLICT (auth_subject) DO UPDATE
  SET
    email = COALESCE(EXCLUDED.email, app.app_user.email),
    display_name = COALESCE(nullif(trim(EXCLUDED.display_name), ''), app.app_user.display_name),
    updated_at = now()
  RETURNING * INTO v_user;

  RETURN v_user;
END;
$$;

-- 3. create_merchant
CREATE OR REPLACE FUNCTION app.create_merchant(
  p_owner_user_id uuid,
  p_name text,
  p_timezone text DEFAULT 'America/Mexico_City'
)
RETURNS TABLE (
  merchant_id uuid,
  member_id uuid,
  status app.merchant_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid;
  v_member_id uuid;
  v_status app.merchant_status;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.app_user u WHERE u.id = p_owner_user_id) THEN
    RAISE EXCEPTION 'Owner user not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO app.merchant (name, status, timezone)
  VALUES (
    trim(p_name),
    'incomplete',
    COALESCE(nullif(trim(p_timezone), ''), 'America/Mexico_City')
  )
  RETURNING id, app.merchant.status INTO v_merchant_id, v_status;

  INSERT INTO app.merchant_member (merchant_id, user_id, role, status)
  VALUES (v_merchant_id, p_owner_user_id, 'owner', 'active')
  RETURNING id INTO v_member_id;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'merchant.created',
    'merchant',
    v_merchant_id,
    jsonb_build_object('status', v_status::text)
  );

  RETURN QUERY SELECT v_merchant_id, v_member_id, v_status;
END;
$$;

-- 4. activate_bank_account
CREATE OR REPLACE FUNCTION app.activate_bank_account(p_bank_account_id uuid)
RETURNS app.merchant_bank_account
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_account app.merchant_bank_account%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role <> 'owner' THEN
    RAISE EXCEPTION 'Forbidden: only owner can activate bank account' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_account
  FROM app.merchant_bank_account mba
  WHERE mba.id = p_bank_account_id
    AND mba.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank account not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE app.merchant_bank_account
  SET
    status = 'inactive',
    deactivated_at = now(),
    updated_at = now()
  WHERE merchant_id = v_merchant_id
    AND status = 'active'
    AND id <> p_bank_account_id;

  UPDATE app.merchant_bank_account
  SET
    status = 'active',
    activated_at = now(),
    deactivated_at = NULL,
    updated_at = now()
  WHERE id = p_bank_account_id
  RETURNING * INTO v_account;

  UPDATE app.merchant
  SET
    status = 'active',
    updated_at = now()
  WHERE id = v_merchant_id
    AND status = 'incomplete';

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'bank_account.activated',
    'merchant_bank_account',
    v_account.id,
    jsonb_build_object('clabe_last4', v_account.clabe_last4, 'is_test_account', v_account.is_test_account)
  );

  RETURN v_account;
END;
$$;

-- 5. mark_request_requested
CREATE OR REPLACE FUNCTION app.mark_request_requested(
  p_request_id uuid,
  p_pey_resource_id text,
  p_qr_string text DEFAULT NULL,
  p_payment_url text DEFAULT NULL,
  p_expires_at timestamptz DEFAULT NULL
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
BEGIN
  SELECT * INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF current_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> v_req.merchant_id) THEN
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
$$;

-- 6. mark_request_unknown
CREATE OR REPLACE FUNCTION app.mark_request_unknown(
  p_request_id uuid,
  p_reason text DEFAULT 'timeout'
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
BEGIN
  SELECT * INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF current_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> v_req.merchant_id) THEN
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
$$;

-- 7. cancel_purchase (RN-03, RN-26)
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

  SELECT * INTO v_purchase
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
      UPDATE app.purchase
      SET status = 'review', updated_at = now()
      WHERE id = v_purchase.id;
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

  UPDATE app.payment_request
  SET status = 'cancelled', updated_at = now()
  WHERE contribution_id IN (
    SELECT c.id FROM app.contribution c WHERE c.purchase_id = v_purchase.id
  )
  AND status IN ('pending', 'requested', 'creation_unknown');

  UPDATE app.contribution
  SET status = 'cancelled', updated_at = now()
  WHERE purchase_id = v_purchase.id
    AND status = 'pending';

  UPDATE app.purchase
  SET
    status = 'cancelled',
    cancelled_at = now(),
    cancel_reason = COALESCE(nullif(trim(p_reason), ''), 'cancelled_by_merchant'),
    updated_at = now()
  WHERE id = v_purchase.id;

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

-- 8. register_delivery (RF-23, RF-24, RN-14)
CREATE OR REPLACE FUNCTION app.register_delivery(
  p_purchase_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS TABLE (
  delivery_id uuid,
  purchase_id uuid,
  status app.purchase_status,
  delivered_at timestamptz,
  created boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_purchase app.purchase%ROWTYPE;
  v_delivery app.delivery%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_purchase
  FROM app.purchase p
  WHERE p.id = p_purchase_id
    AND p.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_purchase.status = 'delivered' THEN
    SELECT * INTO v_delivery
    FROM app.delivery d
    WHERE d.purchase_id = v_purchase.id;

    RETURN QUERY SELECT v_delivery.id, v_purchase.id, v_purchase.status, v_delivery.delivered_at, false;
    RETURN;
  END IF;

  IF v_purchase.status <> 'paid' THEN
    RAISE EXCEPTION 'RF-23: purchase must be paid before delivery (current: %)', v_purchase.status
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO app.delivery (
    merchant_id,
    purchase_id,
    delivered_by_member_id,
    notes,
    delivered_at
  ) VALUES (
    v_merchant_id,
    v_purchase.id,
    v_member_id,
    nullif(trim(p_notes), ''),
    v_now
  )
  RETURNING * INTO v_delivery;

  UPDATE app.purchase
  SET
    status = 'delivered',
    delivered_at = v_now,
    updated_at = v_now
  WHERE id = v_purchase.id;

  INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
  VALUES (
    v_merchant_id,
    'purchase.delivered:' || v_purchase.id::text,
    'purchase.delivered',
    jsonb_build_object('purchase_id', v_purchase.id, 'delivery_id', v_delivery.id)
  )
  ON CONFLICT (event_key) DO NOTHING;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'delivery.registered',
    'delivery',
    v_delivery.id,
    jsonb_build_object('purchase_id', v_purchase.id)
  );

  PERFORM pg_notify(
    'notzara_progress',
    json_build_object('merchant_id', v_merchant_id, 'purchase_id', v_purchase.id, 'status', 'delivered')::text
  );

  RETURN QUERY SELECT v_delivery.id, v_purchase.id, 'delivered'::app.purchase_status, v_delivery.delivered_at, true;
END;
$$;

-- 9. redeem_unit (RF-26, RN-14)
CREATE OR REPLACE FUNCTION app.redeem_unit(p_code text)
RETURNS app.solidary_unit
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_unit app.solidary_unit%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_unit
  FROM app.solidary_unit su
  WHERE su.code = trim(p_code)
    AND su.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solidary unit not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_unit.status <> 'available' THEN
    RAISE EXCEPTION 'RN-14: solidary unit cannot be redeemed from status %', v_unit.status
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.solidary_unit
  SET
    status = 'redeemed',
    redeemed_by_member_id = v_member_id,
    redeemed_at = now(),
    updated_at = now()
  WHERE id = v_unit.id
  RETURNING * INTO v_unit;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'solidary_unit.redeemed',
    'solidary_unit',
    v_unit.id,
    jsonb_build_object('purchase_id', v_unit.purchase_id)
  );

  RETURN v_unit;
END;
$$;

-- 10. resolve_review (RF-30, owner/admin only)
CREATE OR REPLACE FUNCTION app.resolve_review(
  p_review_case_id uuid,
  p_resolution app.review_resolution,
  p_note text
)
RETURNS app.review_case
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_case app.review_case%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: only owner or admin can resolve review cases'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_case
  FROM app.review_case rc
  WHERE rc.id = p_review_case_id
    AND rc.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Review case not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_case.status <> 'open' THEN
    RAISE EXCEPTION 'Review case is already resolved' USING ERRCODE = '23514';
  END IF;

  UPDATE app.review_case
  SET
    status = 'resolved',
    resolution = p_resolution,
    resolution_note = COALESCE(nullif(trim(p_note), ''), 'resolved'),
    resolved_by_member_id = v_member_id,
    resolved_at = now(),
    updated_at = now()
  WHERE id = v_case.id
  RETURNING * INTO v_case;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'review_case.resolved',
    'review_case',
    v_case.id,
    jsonb_build_object('resolution', p_resolution::text)
  );

  RETURN v_case;
END;
$$;

-- 11. anonymize_person (RF-46, RN-24)
CREATE OR REPLACE FUNCTION app.anonymize_person(p_person_id uuid)
RETURNS app.person
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_person app.person%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: only owner or admin can anonymize a person'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_person
  FROM app.person p
  WHERE p.id = p_person_id
    AND p.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Person not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE app.person
  SET
    display_name = 'Anonimizado-' || substr(id::text, 1, 8),
    phone_e164 = NULL,
    email = NULL,
    anonymized_at = COALESCE(anonymized_at, now()),
    updated_at = now()
  WHERE id = p_person_id
  RETURNING * INTO v_person;

  UPDATE app.consent
  SET revoked_at = now()
  WHERE merchant_id = v_merchant_id
    AND person_id = p_person_id
    AND revoked_at IS NULL;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'person.anonymized',
    'person',
    v_person.id,
    jsonb_build_object('anonymized_at', v_person.anonymized_at)
  );

  RETURN v_person;
END;
$$;

-- 12. verify_audit_chain
CREATE OR REPLACE FUNCTION app.verify_audit_chain(p_merchant_id uuid)
RETURNS TABLE (
  valid boolean,
  total_events bigint,
  broken_seq bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_tenant_id uuid := app.current_merchant_id();
  v_rec app.audit_event%ROWTYPE;
  v_expected_seq bigint := 0;
  v_expected_prev text := 'GENESIS';
  v_payload text;
  v_calc_hash text;
BEGIN
  IF current_user = 'notzara_app' AND (v_tenant_id IS NULL OR v_tenant_id <> p_merchant_id) THEN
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
$$;

-- 13. apply_payment_event (system-only, fixed lock order purchase -> contribution -> payment_request)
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

-- 14. claim_outbox
CREATE OR REPLACE FUNCTION app.claim_outbox(
  p_worker_id text,
  p_limit int DEFAULT 10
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

-- 15. finish_outbox (exponential backoff, dead after 8 attempts)
CREATE OR REPLACE FUNCTION app.finish_outbox(
  p_outbox_id uuid,
  p_success boolean,
  p_error text DEFAULT NULL
)
RETURNS app.outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_row app.outbox%ROWTYPE;
  v_attempts int;
BEGIN
  SELECT * INTO v_row
  FROM app.outbox o
  WHERE o.id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Outbox item not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_success THEN
    UPDATE app.outbox
    SET
      status = 'done',
      processed_at = now(),
      locked_by = NULL,
      locked_at = NULL,
      last_error = NULL,
      updated_at = now()
    WHERE id = p_outbox_id
    RETURNING * INTO v_row;

    RETURN v_row;
  END IF;

  v_attempts := v_row.attempts + 1;

  IF v_attempts >= v_row.max_attempts THEN
    UPDATE app.outbox
    SET
      status = 'dead',
      attempts = v_attempts,
      last_error = left(COALESCE(p_error, 'failed'), 1000),
      locked_by = NULL,
      locked_at = NULL,
      updated_at = now()
    WHERE id = p_outbox_id
    RETURNING * INTO v_row;
  ELSE
    UPDATE app.outbox
    SET
      status = 'pending',
      attempts = v_attempts,
      last_error = left(COALESCE(p_error, 'failed'), 1000),
      next_attempt_at = now() + (power(2, v_attempts) * interval '1 second'),
      locked_by = NULL,
      locked_at = NULL,
      updated_at = now()
    WHERE id = p_outbox_id
    RETURNING * INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

-- 16. expire_due (RN-13, RN-26)
CREATE OR REPLACE FUNCTION app.expire_due(p_now timestamptz DEFAULT now())
RETURNS TABLE (
  expired_requests int,
  expired_purchases int,
  review_purchases int
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_req_count int := 0;
  v_pur_exp_count int := 0;
  v_pur_rev_count int := 0;
  v_purchase app.purchase%ROWTYPE;
  v_has_paid boolean;
  v_review_id uuid;
BEGIN
  WITH updated_reqs AS (
    UPDATE app.payment_request pr
    SET status = 'expired', updated_at = p_now
    WHERE pr.status IN ('pending', 'requested', 'creation_unknown')
      AND pr.expires_at <= p_now
    RETURNING pr.id
  )
  SELECT COUNT(*)::int INTO v_req_count FROM updated_reqs;

  FOR v_purchase IN
    SELECT p.*
    FROM app.purchase p
    WHERE p.status IN ('open', 'partial')
      AND p.expires_at <= p_now
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM app.contribution c
      WHERE c.purchase_id = v_purchase.id
        AND c.status = 'paid'
    ) INTO v_has_paid;

    IF v_has_paid THEN
      UPDATE app.purchase
      SET status = 'review', updated_at = p_now
      WHERE id = v_purchase.id;

      INSERT INTO app.review_case (
        merchant_id,
        purchase_id,
        reason,
        status,
        detail
      ) VALUES (
        v_purchase.merchant_id,
        v_purchase.id,
        'expired_with_paid',
        'open',
        'Purchase expired with confirmed partial contributions'
      )
      RETURNING id INTO v_review_id;

      INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
      VALUES (
        v_purchase.merchant_id,
        'review.opened:' || v_review_id::text,
        'review.opened',
        jsonb_build_object('purchase_id', v_purchase.id, 'review_case_id', v_review_id)
      )
      ON CONFLICT (event_key) DO NOTHING;

      PERFORM app._append_audit(
        v_purchase.merchant_id,
        'system',
        NULL,
        'purchase.expired_to_review',
        'purchase',
        v_purchase.id,
        jsonb_build_object('review_case_id', v_review_id)
      );

      PERFORM pg_notify(
        'notzara_progress',
        json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', 'review')::text
      );

      v_pur_rev_count := v_pur_rev_count + 1;
    ELSE
      UPDATE app.payment_request
      SET status = 'expired', updated_at = p_now
      WHERE contribution_id IN (
        SELECT c.id FROM app.contribution c WHERE c.purchase_id = v_purchase.id
      )
      AND status IN ('pending', 'requested', 'creation_unknown');

      UPDATE app.contribution
      SET status = 'cancelled', updated_at = p_now
      WHERE purchase_id = v_purchase.id
        AND status = 'pending';

      UPDATE app.purchase
      SET status = 'expired', updated_at = p_now
      WHERE id = v_purchase.id;

      PERFORM app._append_audit(
        v_purchase.merchant_id,
        'system',
        NULL,
        'purchase.expired',
        'purchase',
        v_purchase.id,
        '{}'::jsonb
      );

      PERFORM pg_notify(
        'notzara_progress',
        json_build_object('merchant_id', v_purchase.merchant_id, 'purchase_id', v_purchase.id, 'status', 'expired')::text
      );

      v_pur_exp_count := v_pur_exp_count + 1;
    END IF;
  END LOOP;

  RETURN QUERY SELECT v_req_count, v_pur_exp_count, v_pur_rev_count;
END;
$$;

-- 17. generate_installments (RN-09, RN-17)
CREATE OR REPLACE FUNCTION app.generate_installments(
  p_target_date date DEFAULT (now() AT TIME ZONE 'America/Mexico_City')::date
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_period_key text := to_char(p_target_date, 'YYYY-MM');
  v_day smallint := EXTRACT(DAY FROM p_target_date)::smallint;
  v_sub record;
  v_purchase_id uuid;
  v_created int := 0;
BEGIN
  FOR v_sub IN
    SELECT
      s.id AS subscription_id,
      s.merchant_id,
      s.beneficiary_person_id,
      COALESCE(s.payer_person_id, s.beneficiary_person_id) AS effective_payer_id,
      pl.name AS plan_name,
      pl.amount_centavos
    FROM app.subscription s
    JOIN app.plan pl
      ON pl.id = s.plan_id
     AND pl.merchant_id = s.merchant_id
    WHERE s.status = 'active'
      AND pl.active = true
      AND pl.billing_day = v_day
  LOOP
    v_purchase_id := NULL;

    INSERT INTO app.purchase (
      merchant_id,
      kind,
      status,
      total_centavos,
      beneficiary_person_id,
      subscription_id,
      period_key,
      concept,
      expires_at
    ) VALUES (
      v_sub.merchant_id,
      'installment',
      'open',
      v_sub.amount_centavos,
      v_sub.beneficiary_person_id,
      v_sub.subscription_id,
      v_period_key,
      left(v_sub.plan_name || ' ' || v_period_key, 80),
      (p_target_date::timestamp + interval '7 days') AT TIME ZONE 'America/Mexico_City'
    )
    ON CONFLICT (subscription_id, period_key)
    WHERE subscription_id IS NOT NULL AND period_key IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_purchase_id;

    IF v_purchase_id IS NOT NULL THEN
      INSERT INTO app.contribution (
        merchant_id,
        purchase_id,
        payer_person_id,
        sequence_no,
        amount_centavos,
        concept,
        status
      ) VALUES (
        v_sub.merchant_id,
        v_purchase_id,
        v_sub.effective_payer_id,
        1,
        v_sub.amount_centavos,
        left(v_sub.plan_name || ' ' || v_period_key, 40),
        'pending'
      );

      INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
      VALUES (
        v_sub.merchant_id,
        'installment.generated:' || v_purchase_id::text,
        'installment.generated',
        jsonb_build_object('purchase_id', v_purchase_id, 'subscription_id', v_sub.subscription_id, 'period_key', v_period_key)
      )
      ON CONFLICT (event_key) DO NOTHING;

      PERFORM app._append_audit(
        v_sub.merchant_id,
        'system',
        NULL,
        'installment.generated',
        'purchase',
        v_purchase_id,
        jsonb_build_object('subscription_id', v_sub.subscription_id, 'period_key', v_period_key)
      );

      v_created := v_created + 1;
    END IF;
  END LOOP;

  RETURN v_created;
END;
$$;

-- 18. list_unknown_requests
CREATE OR REPLACE FUNCTION app.list_unknown_requests(
  p_older_than_seconds int DEFAULT 30,
  p_limit int DEFAULT 50
)
RETURNS SETOF app.payment_request
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT pr.*
  FROM app.payment_request pr
  WHERE pr.status = 'creation_unknown'
    AND pr.created_at <= now() - make_interval(secs => GREATEST(0, p_older_than_seconds))
  ORDER BY pr.created_at ASC
  LIMIT GREATEST(1, LEAST(p_limit, 200));
$$;

-- 19. purge_webhook_payloads
CREATE OR REPLACE FUNCTION app.purge_webhook_payloads(p_older_than_days int DEFAULT 30)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_purged int := 0;
BEGIN
  WITH cleared AS (
    UPDATE app.webhook_event
    SET
      raw_payload = NULL,
      payload_purged_at = now()
    WHERE raw_payload IS NOT NULL
      AND received_at <= now() - make_interval(days => GREATEST(0, p_older_than_days))
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_purged FROM cleared;

  RETURN v_purged;
END;
$$;

-- Views with security_invoker = true (respect caller's RLS)
CREATE OR REPLACE VIEW app.v_purchase_progress
WITH (security_invoker = true)
AS
SELECT
  p.id AS purchase_id,
  p.merchant_id,
  p.kind,
  p.status,
  p.total_centavos,
  COALESCE(SUM(c.amount_centavos) FILTER (WHERE c.status = 'paid'), 0)::bigint AS confirmed_centavos,
  COALESCE((
    SELECT SUM(pr.amount_centavos)
    FROM app.payment_request pr
    JOIN app.contribution c2 ON c2.id = pr.contribution_id
    WHERE c2.purchase_id = p.id
      AND pr.status IN ('pending', 'requested', 'creation_unknown')
  ), 0)::bigint AS pending_requested_centavos,
  GREATEST(
    p.total_centavos - COALESCE(SUM(c.amount_centavos) FILTER (WHERE c.status = 'paid'), 0),
    0
  )::bigint AS remaining_centavos,
  COUNT(c.id)::int AS total_contributions,
  COUNT(c.id) FILTER (WHERE c.status = 'paid')::int AS paid_contributions,
  p.expires_at,
  p.paid_at,
  p.delivered_at,
  p.created_at
FROM app.purchase p
LEFT JOIN app.contribution c ON c.purchase_id = p.id AND c.status <> 'cancelled'
GROUP BY p.id;

CREATE OR REPLACE VIEW app.v_review_queue
WITH (security_invoker = true)
AS
SELECT
  rc.id AS review_case_id,
  rc.merchant_id,
  rc.purchase_id,
  rc.contribution_id,
  rc.payment_request_id,
  rc.payment_tx_id,
  rc.reason,
  rc.status,
  rc.detail,
  rc.resolution,
  rc.resolved_at,
  rc.created_at
FROM app.review_case rc;
