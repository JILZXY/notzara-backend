-- 011: Payment request preparation/finalization functions (public & merchant) and bounded contribution reminders.

ALTER TABLE app.contribution
  ADD COLUMN IF NOT EXISTS reminder_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_contribution_reminder_count_range'
      AND conrelid = 'app.contribution'::regclass
  ) THEN
    ALTER TABLE app.contribution
      ADD CONSTRAINT chk_contribution_reminder_count_range
      CHECK (reminder_count >= 0 AND reminder_count <= 3);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app._generate_live_num_ref(p_merchant_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_num_ref text;
  v_attempt int := 0;
BEGIN
  LOOP
    v_attempt := v_attempt + 1;
    v_num_ref := lpad(((floor(random() * 9000000) + 1000000)::int)::text, 7, '0');

    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM app.payment_request pr
      WHERE pr.merchant_id = p_merchant_id
        AND pr.num_ref = v_num_ref
        AND pr.status IN ('pending', 'requested', 'creation_unknown')
    );

    IF v_attempt >= 50 THEN
      RAISE EXCEPTION 'NUM_REF_EXHAUSTED: unable to allocate unique num_ref'
        USING ERRCODE = '23505';
    END IF;
  END LOOP;

  RETURN v_num_ref;
END;
$$;

REVOKE ALL ON FUNCTION app._generate_live_num_ref(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.prepare_payment_request_from_link(
  p_token_hash text,
  p_channel app.payment_channel DEFAULT 'qr',
  p_expiration_seconds int DEFAULT 600
)
RETURNS TABLE (
  outcome text,
  payment_request_id uuid,
  merchant_id uuid,
  contribution_id uuid,
  bank_account_id uuid,
  pey_bank_account_id text,
  channel text,
  amount_centavos bigint,
  num_ref text,
  expiration_seconds int,
  concept text,
  payer_phone_e164 text,
  status text,
  qr_string text,
  payment_url text,
  expires_at timestamptz,
  requested_at timestamptz,
  unknown_reason text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_link app.payer_link%ROWTYPE;
  v_contrib app.contribution%ROWTYPE;
  v_purchase_status app.purchase_status;
  v_existing app.payment_request%ROWTYPE;
  v_bank app.merchant_bank_account%ROWTYPE;
  v_phone text;
  v_anonymized_at timestamptz;
  v_num_ref text;
  v_expires_at timestamptz;
  v_created app.payment_request%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_expiration_seconds IS NULL OR (p_expiration_seconds <> 0 AND p_expiration_seconds < 360) THEN
    RAISE EXCEPTION 'INVALID_EXPIRATION: expiration_seconds must be 0 or >= 360'
      USING ERRCODE = '23514';
  END IF;

  SELECT pl.* INTO v_link
  FROM app.payer_link pl
  WHERE pl.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_link.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'PAYER_LINK_REVOKED: payer link has been revoked' USING ERRCODE = '23514';
  END IF;

  IF v_link.expires_at <= v_now THEN
    RAISE EXCEPTION 'PAYER_LINK_EXPIRED: payer link has expired' USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_contrib
  FROM app.contribution c
  WHERE c.id = v_link.contribution_id
    AND c.merchant_id = v_link.merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.status INTO v_purchase_status
  FROM app.purchase p
  WHERE p.id = v_contrib.purchase_id
    AND p.merchant_id = v_contrib.merchant_id;

  IF v_contrib.status <> 'pending' THEN
    RAISE EXCEPTION 'CONTRIBUTION_NOT_PENDING: contribution must be pending to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  IF v_purchase_status NOT IN ('open', 'partial') THEN
    RAISE EXCEPTION 'PURCHASE_CLOSED: purchase must be open or partial to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.payer_link pl
  SET last_opened_at = v_now
  WHERE pl.id = v_link.id;

  UPDATE app.payment_request pr
  SET
    status = 'expired',
    updated_at = v_now
  WHERE pr.contribution_id = v_contrib.id
    AND pr.merchant_id = v_contrib.merchant_id
    AND pr.status IN ('pending', 'requested')
    AND pr.expires_at <= v_now;

  SELECT pr.* INTO v_existing
  FROM app.payment_request pr
  WHERE pr.contribution_id = v_contrib.id
    AND pr.merchant_id = v_contrib.merchant_id
    AND pr.status IN ('pending', 'requested', 'creation_unknown')
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'creation_unknown' THEN
      RETURN QUERY
      SELECT
        'conflict_unknown'::text,
        v_existing.id,
        v_existing.merchant_id,
        v_existing.contribution_id,
        v_existing.bank_account_id,
        NULL::text,
        v_existing.channel::text,
        v_existing.amount_centavos,
        v_existing.num_ref,
        v_existing.expiration_seconds,
        v_contrib.concept,
        NULL::text,
        v_existing.status::text,
        v_existing.qr_string,
        v_existing.payment_url,
        v_existing.expires_at,
        v_existing.requested_at,
        v_existing.unknown_reason,
        v_existing.created_at,
        v_existing.updated_at;
      RETURN;
    END IF;

    IF v_existing.status = 'requested' AND v_existing.channel = p_channel THEN
      RETURN QUERY
      SELECT
        'reuse_live'::text,
        v_existing.id,
        v_existing.merchant_id,
        v_existing.contribution_id,
        v_existing.bank_account_id,
        NULL::text,
        v_existing.channel::text,
        v_existing.amount_centavos,
        v_existing.num_ref,
        v_existing.expiration_seconds,
        v_contrib.concept,
        NULL::text,
        v_existing.status::text,
        v_existing.qr_string,
        v_existing.payment_url,
        v_existing.expires_at,
        v_existing.requested_at,
        v_existing.unknown_reason,
        v_existing.created_at,
        v_existing.updated_at;
      RETURN;
    END IF;

    RAISE EXCEPTION 'LIVE_REQUEST_EXISTS: a live payment request already exists for this contribution'
      USING ERRCODE = '23505';
  END IF;

  IF p_channel = 'push' THEN
    IF v_contrib.payer_person_id IS NULL THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: codi_push consent required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    SELECT pr.phone_e164, pr.anonymized_at
    INTO v_phone, v_anonymized_at
    FROM app.person pr
    WHERE pr.id = v_contrib.payer_person_id
      AND pr.merchant_id = v_contrib.merchant_id;

    IF NOT FOUND OR v_anonymized_at IS NOT NULL THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: active payer required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM app.consent cs
      WHERE cs.merchant_id = v_contrib.merchant_id
        AND cs.person_id = v_contrib.payer_person_id
        AND cs.purpose = 'codi_push'
        AND cs.revoked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: codi_push consent required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    IF v_phone IS NULL OR trim(v_phone) = '' THEN
      RAISE EXCEPTION 'PHONE_REQUIRED: payer phone_e164 required for push payment request'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT mba.* INTO v_bank
  FROM app.merchant_bank_account mba
  WHERE mba.merchant_id = v_contrib.merchant_id
    AND mba.status = 'active'
  ORDER BY mba.activated_at DESC NULLS LAST, mba.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: merchant must have an active receiving bank account'
      USING ERRCODE = '23514';
  END IF;

  v_num_ref := app._generate_live_num_ref(v_contrib.merchant_id);
  v_expires_at := CASE
    WHEN p_expiration_seconds = 0 THEN v_now + interval '365 days'
    ELSE v_now + make_interval(secs => p_expiration_seconds)
  END;

  INSERT INTO app.payment_request (
    merchant_id,
    contribution_id,
    bank_account_id,
    channel,
    amount_centavos,
    num_ref,
    expiration_seconds,
    status,
    expires_at
  ) VALUES (
    v_contrib.merchant_id,
    v_contrib.id,
    v_bank.id,
    p_channel,
    v_contrib.amount_centavos,
    v_num_ref,
    p_expiration_seconds,
    'pending',
    v_expires_at
  )
  RETURNING * INTO v_created;

  PERFORM app._append_audit(
    v_created.merchant_id,
    'payer_link',
    v_link.id,
    'payment_request.pending',
    'payment_request',
    v_created.id,
    jsonb_build_object(
      'contribution_id', v_created.contribution_id,
      'channel', v_created.channel::text,
      'num_ref', v_created.num_ref,
      'expiration_seconds', v_created.expiration_seconds
    )
  );

  RETURN QUERY
  SELECT
    'created'::text,
    v_created.id,
    v_created.merchant_id,
    v_created.contribution_id,
    v_created.bank_account_id,
    v_bank.pey_bank_account_id,
    v_created.channel::text,
    v_created.amount_centavos,
    v_created.num_ref,
    v_created.expiration_seconds,
    v_contrib.concept,
    v_phone,
    v_created.status::text,
    v_created.qr_string,
    v_created.payment_url,
    v_created.expires_at,
    v_created.requested_at,
    v_created.unknown_reason,
    v_created.created_at,
    v_created.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION app.prepare_payment_request_from_link(text, app.payment_channel, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_payment_request_from_link(text, app.payment_channel, int) TO notzara_app;

CREATE OR REPLACE FUNCTION app.finalize_payment_request_from_link(
  p_token_hash text,
  p_request_id uuid,
  p_outcome text,
  p_pey_resource_id text DEFAULT NULL,
  p_qr_string text DEFAULT NULL,
  p_payment_url text DEFAULT NULL,
  p_expires_at timestamptz DEFAULT NULL,
  p_unknown_reason text DEFAULT 'timeout'
)
RETURNS app.payment_request
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_link app.payer_link%ROWTYPE;
  v_req app.payment_request%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pl.* INTO v_link
  FROM app.payer_link pl
  WHERE pl.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pr.* INTO v_req
  FROM app.payment_request pr
  WHERE pr.id = p_request_id
    AND pr.merchant_id = v_link.merchant_id
    AND pr.contribution_id = v_link.contribution_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment request not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_outcome = 'requested' THEN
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
    WHERE id = v_req.id
    RETURNING * INTO v_req;

    PERFORM app._append_audit(
      v_req.merchant_id,
      'payer_link',
      v_link.id,
      'payment_request.requested',
      'payment_request',
      v_req.id,
      jsonb_build_object('pey_resource_id', p_pey_resource_id, 'num_ref', v_req.num_ref)
    );

    RETURN v_req;
  ELSIF p_outcome = 'creation_unknown' THEN
    IF v_req.status <> 'pending' THEN
      RAISE EXCEPTION 'Only pending payment requests can transition to creation_unknown'
        USING ERRCODE = '23514';
    END IF;

    UPDATE app.payment_request
    SET
      status = 'creation_unknown',
      unknown_reason = COALESCE(nullif(trim(p_unknown_reason), ''), 'timeout'),
      updated_at = now()
    WHERE id = v_req.id
    RETURNING * INTO v_req;

    PERFORM app._append_audit(
      v_req.merchant_id,
      'payer_link',
      v_link.id,
      'payment_request.creation_unknown',
      'payment_request',
      v_req.id,
      jsonb_build_object('reason', v_req.unknown_reason, 'num_ref', v_req.num_ref)
    );

    RETURN v_req;
  ELSE
    RAISE EXCEPTION 'Invalid finalize outcome: %', p_outcome USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.finalize_payment_request_from_link(text, uuid, text, text, text, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finalize_payment_request_from_link(text, uuid, text, text, text, text, timestamptz, text) TO notzara_app;

CREATE OR REPLACE FUNCTION app.prepare_merchant_payment_request(
  p_contribution_id uuid,
  p_channel app.payment_channel DEFAULT 'qr',
  p_expiration_seconds int DEFAULT 600
)
RETURNS TABLE (
  outcome text,
  payment_request_id uuid,
  merchant_id uuid,
  contribution_id uuid,
  bank_account_id uuid,
  pey_bank_account_id text,
  channel text,
  amount_centavos bigint,
  num_ref text,
  expiration_seconds int,
  concept text,
  payer_phone_e164 text,
  status text,
  qr_string text,
  payment_url text,
  expires_at timestamptz,
  requested_at timestamptz,
  unknown_reason text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_contrib app.contribution%ROWTYPE;
  v_purchase_status app.purchase_status;
  v_existing app.payment_request%ROWTYPE;
  v_bank app.merchant_bank_account%ROWTYPE;
  v_phone text;
  v_anonymized_at timestamptz;
  v_num_ref text;
  v_expires_at timestamptz;
  v_created app.payment_request%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF p_expiration_seconds IS NULL OR (p_expiration_seconds <> 0 AND p_expiration_seconds < 360) THEN
    RAISE EXCEPTION 'INVALID_EXPIRATION: expiration_seconds must be 0 or >= 360'
      USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_contrib
  FROM app.contribution c
  WHERE c.id = p_contribution_id
    AND c.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.status INTO v_purchase_status
  FROM app.purchase p
  WHERE p.id = v_contrib.purchase_id
    AND p.merchant_id = v_merchant_id;

  IF v_contrib.status <> 'pending' THEN
    RAISE EXCEPTION 'CONTRIBUTION_NOT_PENDING: contribution must be pending to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  IF v_purchase_status NOT IN ('open', 'partial') THEN
    RAISE EXCEPTION 'PURCHASE_CLOSED: purchase must be open or partial to create a payment request'
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.payment_request pr
  SET
    status = 'expired',
    updated_at = v_now
  WHERE pr.contribution_id = v_contrib.id
    AND pr.merchant_id = v_merchant_id
    AND pr.status IN ('pending', 'requested')
    AND pr.expires_at <= v_now;

  SELECT pr.* INTO v_existing
  FROM app.payment_request pr
  WHERE pr.contribution_id = v_contrib.id
    AND pr.merchant_id = v_merchant_id
    AND pr.status IN ('pending', 'requested', 'creation_unknown')
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'creation_unknown' THEN
      RETURN QUERY
      SELECT
        'conflict_unknown'::text,
        v_existing.id,
        v_existing.merchant_id,
        v_existing.contribution_id,
        v_existing.bank_account_id,
        NULL::text,
        v_existing.channel::text,
        v_existing.amount_centavos,
        v_existing.num_ref,
        v_existing.expiration_seconds,
        v_contrib.concept,
        NULL::text,
        v_existing.status::text,
        v_existing.qr_string,
        v_existing.payment_url,
        v_existing.expires_at,
        v_existing.requested_at,
        v_existing.unknown_reason,
        v_existing.created_at,
        v_existing.updated_at;
      RETURN;
    END IF;

    RAISE EXCEPTION 'LIVE_REQUEST_EXISTS: a live payment request already exists for this contribution'
      USING ERRCODE = '23505';
  END IF;

  IF p_channel = 'push' THEN
    IF v_contrib.payer_person_id IS NULL THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: codi_push consent required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    SELECT pr.phone_e164, pr.anonymized_at
    INTO v_phone, v_anonymized_at
    FROM app.person pr
    WHERE pr.id = v_contrib.payer_person_id
      AND pr.merchant_id = v_merchant_id;

    IF NOT FOUND OR v_anonymized_at IS NOT NULL THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: active payer required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM app.consent cs
      WHERE cs.merchant_id = v_merchant_id
        AND cs.person_id = v_contrib.payer_person_id
        AND cs.purpose = 'codi_push'
        AND cs.revoked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'CONSENT_REQUIRED: codi_push consent required for push payment request'
        USING ERRCODE = '23514';
    END IF;

    IF v_phone IS NULL OR trim(v_phone) = '' THEN
      RAISE EXCEPTION 'PHONE_REQUIRED: payer phone_e164 required for push payment request'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT mba.* INTO v_bank
  FROM app.merchant_bank_account mba
  WHERE mba.merchant_id = v_merchant_id
    AND mba.status = 'active'
  ORDER BY mba.activated_at DESC NULLS LAST, mba.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE: merchant must have an active receiving bank account'
      USING ERRCODE = '23514';
  END IF;

  v_num_ref := app._generate_live_num_ref(v_merchant_id);
  v_expires_at := CASE
    WHEN p_expiration_seconds = 0 THEN v_now + interval '365 days'
    ELSE v_now + make_interval(secs => p_expiration_seconds)
  END;

  INSERT INTO app.payment_request (
    merchant_id,
    contribution_id,
    bank_account_id,
    channel,
    amount_centavos,
    num_ref,
    expiration_seconds,
    status,
    expires_at
  ) VALUES (
    v_merchant_id,
    v_contrib.id,
    v_bank.id,
    p_channel,
    v_contrib.amount_centavos,
    v_num_ref,
    p_expiration_seconds,
    'pending',
    v_expires_at
  )
  RETURNING * INTO v_created;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'payment_request.pending',
    'payment_request',
    v_created.id,
    jsonb_build_object(
      'contribution_id', v_created.contribution_id,
      'channel', v_created.channel::text,
      'num_ref', v_created.num_ref,
      'expiration_seconds', v_created.expiration_seconds
    )
  );

  RETURN QUERY
  SELECT
    'created'::text,
    v_created.id,
    v_created.merchant_id,
    v_created.contribution_id,
    v_created.bank_account_id,
    v_bank.pey_bank_account_id,
    v_created.channel::text,
    v_created.amount_centavos,
    v_created.num_ref,
    v_created.expiration_seconds,
    v_contrib.concept,
    v_phone,
    v_created.status::text,
    v_created.qr_string,
    v_created.payment_url,
    v_created.expires_at,
    v_created.requested_at,
    v_created.unknown_reason,
    v_created.created_at,
    v_created.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION app.prepare_merchant_payment_request(uuid, app.payment_channel, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_merchant_payment_request(uuid, app.payment_channel, int) TO notzara_app;

CREATE OR REPLACE FUNCTION app.record_contribution_reminder(p_contribution_id uuid)
RETURNS TABLE (
  contribution_id uuid,
  reminder_count smallint,
  remaining_reminders smallint,
  last_reminded_at timestamptz,
  outbox_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_contrib app.contribution%ROWTYPE;
  v_purchase_status app.purchase_status;
  v_anonymized_at timestamptz;
  v_new_count smallint;
  v_outbox_id uuid;
  v_active_link_id uuid;
BEGIN
  IF v_merchant_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_contrib
  FROM app.contribution c
  WHERE c.id = p_contribution_id
    AND c.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.status INTO v_purchase_status
  FROM app.purchase p
  WHERE p.id = v_contrib.purchase_id
    AND p.merchant_id = v_merchant_id;

  IF v_contrib.status <> 'pending' THEN
    RAISE EXCEPTION 'CONTRIBUTION_NOT_PENDING: only pending contributions can be reminded'
      USING ERRCODE = '23514';
  END IF;

  IF v_purchase_status NOT IN ('open', 'partial') THEN
    RAISE EXCEPTION 'PURCHASE_CLOSED: purchase must be open or partial to send reminders'
      USING ERRCODE = '23514';
  END IF;

  IF v_contrib.reminder_count >= 3 THEN
    RAISE EXCEPTION 'REMINDER_LIMIT_REACHED: maximum of 3 reminders reached for this contribution'
      USING ERRCODE = '23514';
  END IF;

  IF v_contrib.payer_person_id IS NULL THEN
    RAISE EXCEPTION 'CONSENT_REQUIRED: payment_reminder consent required before reminding'
      USING ERRCODE = '23514';
  END IF;

  SELECT pr.anonymized_at INTO v_anonymized_at
  FROM app.person pr
  WHERE pr.id = v_contrib.payer_person_id
    AND pr.merchant_id = v_merchant_id;

  IF NOT FOUND OR v_anonymized_at IS NOT NULL THEN
    RAISE EXCEPTION 'CONSENT_REQUIRED: active payer required before reminding'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM app.consent cs
    WHERE cs.merchant_id = v_merchant_id
      AND cs.person_id = v_contrib.payer_person_id
      AND cs.purpose = 'payment_reminder'
      AND cs.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CONSENT_REQUIRED: payment_reminder consent required before reminding'
      USING ERRCODE = '23514';
  END IF;

  v_new_count := v_contrib.reminder_count + 1;

  UPDATE app.contribution c
  SET
    reminder_count = v_new_count,
    last_reminded_at = v_now,
    updated_at = v_now
  WHERE c.id = v_contrib.id;

  SELECT pl.id INTO v_active_link_id
  FROM app.payer_link pl
  WHERE pl.contribution_id = v_contrib.id
    AND pl.merchant_id = v_merchant_id
    AND pl.revoked_at IS NULL
    AND pl.expires_at > v_now
  ORDER BY pl.created_at DESC
  LIMIT 1;

  INSERT INTO app.outbox (
    merchant_id,
    event_key,
    topic,
    payload
  ) VALUES (
    v_merchant_id,
    'contribution.reminder:' || v_contrib.id::text || ':' || v_new_count::text,
    'contribution.reminder.requested',
    jsonb_build_object(
      'contribution_id', v_contrib.id,
      'purchase_id', v_contrib.purchase_id,
      'payer_person_id', v_contrib.payer_person_id,
      'reminder_count', v_new_count,
      'payer_link_id', v_active_link_id
    )
  )
  RETURNING id INTO v_outbox_id;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'contribution.reminded',
    'contribution',
    v_contrib.id,
    jsonb_build_object(
      'reminder_count', v_new_count,
      'outbox_id', v_outbox_id
    )
  );

  RETURN QUERY
  SELECT
    v_contrib.id,
    v_new_count,
    (3 - v_new_count)::smallint,
    v_now,
    v_outbox_id;
END;
$$;

REVOKE ALL ON FUNCTION app.record_contribution_reminder(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_contribution_reminder(uuid) TO notzara_app;
