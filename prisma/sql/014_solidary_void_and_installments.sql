-- 014: Solidary unit voiding (CU-26) and idempotent installment generation (CU-11).

CREATE OR REPLACE FUNCTION app.void_solidary_unit(
  p_unit_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS app.solidary_unit
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_unit app.solidary_unit%ROWTYPE;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: only owner or admin can void solidary units'
      USING ERRCODE = '42501';
  END IF;

  SELECT su.* INTO v_unit
  FROM app.solidary_unit su
  WHERE su.id = p_unit_id
    AND su.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solidary unit not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_unit.status <> 'available' THEN
    RAISE EXCEPTION 'SOLIDARY_UNIT_NOT_AVAILABLE: solidary unit cannot be voided from status %', v_unit.status
      USING ERRCODE = '23514';
  END IF;

  UPDATE app.solidary_unit
  SET
    status = 'void',
    voided_at = now(),
    updated_at = now()
  WHERE id = v_unit.id
  RETURNING * INTO v_unit;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'solidary_unit.voided',
    'solidary_unit',
    v_unit.id,
    jsonb_build_object(
      'purchase_id', v_unit.purchase_id,
      'reason', COALESCE(nullif(trim(p_reason), ''), 'voided_by_merchant')
    )
  );

  RETURN v_unit;
END;
$$;

REVOKE ALL ON FUNCTION app.void_solidary_unit(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.void_solidary_unit(uuid, text) TO notzara_app;

CREATE OR REPLACE FUNCTION app.generate_subscription_installment(
  p_subscription_id uuid,
  p_period_key text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE (
  purchase_id uuid,
  period_key text,
  created boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_period_key text := COALESCE(
    nullif(trim(p_period_key), ''),
    to_char((now() AT TIME ZONE 'America/Mexico_City')::date, 'YYYY-MM')
  );
  v_clean_idem text := nullif(trim(p_idempotency_key), '');
  v_sub app.subscription%ROWTYPE;
  v_plan app.plan%ROWTYPE;
  v_existing_id uuid;
  v_existing_period text;
  v_purchase_id uuid;
  v_expires_at timestamptz;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: only owner or admin can generate installments'
      USING ERRCODE = '42501';
  END IF;

  IF v_period_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'INVALID_PERIOD_KEY: period_key must match YYYY-MM'
      USING ERRCODE = '23514';
  END IF;

  SELECT s.* INTO v_sub
  FROM app.subscription s
  WHERE s.id = p_subscription_id
    AND s.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pl.* INTO v_plan
  FROM app.plan pl
  WHERE pl.id = v_sub.plan_id
    AND pl.merchant_id = v_merchant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plan not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_clean_idem IS NOT NULL THEN
    SELECT p.id, p.period_key INTO v_existing_id, v_existing_period
    FROM app.purchase p
    WHERE p.merchant_id = v_merchant_id
      AND p.idempotency_key = v_clean_idem;

    IF FOUND THEN
      RETURN QUERY SELECT v_existing_id, COALESCE(v_existing_period, v_period_key), false;
      RETURN;
    END IF;
  END IF;

  SELECT p.id INTO v_existing_id
  FROM app.purchase p
  WHERE p.subscription_id = v_sub.id
    AND p.period_key = v_period_key;

  IF FOUND THEN
    RETURN QUERY SELECT v_existing_id, v_period_key, false;
    RETURN;
  END IF;

  IF v_sub.status <> 'active' THEN
    RAISE EXCEPTION 'SUBSCRIPTION_NOT_ACTIVE: subscription must be active to generate installment'
      USING ERRCODE = '23514';
  END IF;

  IF NOT v_plan.active THEN
    RAISE EXCEPTION 'PLAN_INACTIVE: plan must be active to generate installment'
      USING ERRCODE = '23514';
  END IF;

  v_expires_at := ((v_period_key || '-' || lpad(v_plan.billing_day::text, 2, '0'))::date::timestamp + interval '7 days')
    AT TIME ZONE 'America/Mexico_City';

  INSERT INTO app.purchase (
    merchant_id,
    kind,
    status,
    total_centavos,
    beneficiary_person_id,
    subscription_id,
    period_key,
    idempotency_key,
    concept,
    expires_at
  ) VALUES (
    v_merchant_id,
    'installment',
    'open',
    v_plan.amount_centavos,
    v_sub.beneficiary_person_id,
    v_sub.id,
    v_period_key,
    v_clean_idem,
    left(v_plan.name || ' ' || v_period_key, 80),
    v_expires_at
  )
  ON CONFLICT (subscription_id, period_key)
  WHERE subscription_id IS NOT NULL AND period_key IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_purchase_id;

  IF v_purchase_id IS NULL THEN
    SELECT p.id INTO v_existing_id
    FROM app.purchase p
    WHERE p.subscription_id = v_sub.id
      AND p.period_key = v_period_key;

    RETURN QUERY SELECT v_existing_id, v_period_key, false;
    RETURN;
  END IF;

  INSERT INTO app.contribution (
    merchant_id,
    purchase_id,
    payer_person_id,
    sequence_no,
    amount_centavos,
    concept,
    status
  ) VALUES (
    v_merchant_id,
    v_purchase_id,
    COALESCE(v_sub.payer_person_id, v_sub.beneficiary_person_id),
    1,
    v_plan.amount_centavos,
    left(v_plan.name || ' ' || v_period_key, 40),
    'pending'
  );

  INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
  VALUES (
    v_merchant_id,
    'installment.generated:' || v_purchase_id::text,
    'installment.generated',
    jsonb_build_object(
      'purchase_id', v_purchase_id,
      'subscription_id', v_sub.id,
      'period_key', v_period_key
    )
  )
  ON CONFLICT (event_key) DO NOTHING;

  PERFORM app._append_audit(
    v_merchant_id,
    'member',
    v_member_id,
    'installment.generated',
    'purchase',
    v_purchase_id,
    jsonb_build_object('subscription_id', v_sub.id, 'period_key', v_period_key)
  );

  RETURN QUERY SELECT v_purchase_id, v_period_key, true;
END;
$$;

REVOKE ALL ON FUNCTION app.generate_subscription_installment(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.generate_subscription_installment(uuid, text, text) TO notzara_app;

CREATE OR REPLACE FUNCTION app.generate_merchant_installments(
  p_target_date date DEFAULT (now() AT TIME ZONE 'America/Mexico_City')::date
)
RETURNS TABLE (
  created_count int,
  period_key text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_merchant_id uuid := app.current_merchant_id();
  v_member_id uuid := app.current_member_id();
  v_role app.member_role := app.current_role();
  v_target_date date := COALESCE(p_target_date, (now() AT TIME ZONE 'America/Mexico_City')::date);
  v_period_key text := to_char(v_target_date, 'YYYY-MM');
  v_day smallint := EXTRACT(DAY FROM v_target_date)::smallint;
  v_sub record;
  v_purchase_id uuid;
  v_created int := 0;
BEGIN
  IF v_merchant_id IS NULL OR v_member_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Tenant context required' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: only owner or admin can generate installments'
      USING ERRCODE = '42501';
  END IF;

  FOR v_sub IN
    SELECT
      s.id AS subscription_id,
      s.beneficiary_person_id,
      COALESCE(s.payer_person_id, s.beneficiary_person_id) AS effective_payer_id,
      pl.name AS plan_name,
      pl.amount_centavos
    FROM app.subscription s
    JOIN app.plan pl
      ON pl.id = s.plan_id
     AND pl.merchant_id = s.merchant_id
    WHERE s.merchant_id = v_merchant_id
      AND s.status = 'active'
      AND pl.active = true
      AND pl.billing_day = v_day
    FOR UPDATE OF s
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
      v_merchant_id,
      'installment',
      'open',
      v_sub.amount_centavos,
      v_sub.beneficiary_person_id,
      v_sub.subscription_id,
      v_period_key,
      left(v_sub.plan_name || ' ' || v_period_key, 80),
      (v_target_date::timestamp + interval '7 days') AT TIME ZONE 'America/Mexico_City'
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
        v_merchant_id,
        v_purchase_id,
        v_sub.effective_payer_id,
        1,
        v_sub.amount_centavos,
        left(v_sub.plan_name || ' ' || v_period_key, 40),
        'pending'
      );

      INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
      VALUES (
        v_merchant_id,
        'installment.generated:' || v_purchase_id::text,
        'installment.generated',
        jsonb_build_object(
          'purchase_id', v_purchase_id,
          'subscription_id', v_sub.subscription_id,
          'period_key', v_period_key
        )
      )
      ON CONFLICT (event_key) DO NOTHING;

      PERFORM app._append_audit(
        v_merchant_id,
        'member',
        v_member_id,
        'installment.generated',
        'purchase',
        v_purchase_id,
        jsonb_build_object('subscription_id', v_sub.subscription_id, 'period_key', v_period_key)
      );

      v_created := v_created + 1;
    END IF;
  END LOOP;

  RETURN QUERY SELECT v_created, v_period_key;
END;
$$;

REVOKE ALL ON FUNCTION app.generate_merchant_installments(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.generate_merchant_installments(date) TO notzara_app;
