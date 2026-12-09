-- 010: Public payer-link functions (SECURITY DEFINER) for unauthenticated open and consent.

CREATE OR REPLACE FUNCTION app.open_payer_link(p_token_hash text)
RETURNS TABLE (
  link_status text,
  payer_link_id uuid,
  merchant_name text,
  purchase_id uuid,
  purchase_kind text,
  purchase_status text,
  purchase_concept text,
  purchase_expires_at timestamptz,
  contribution_id uuid,
  contribution_sequence_no smallint,
  contribution_amount_centavos bigint,
  contribution_concept text,
  contribution_status text,
  contribution_paid_at timestamptz,
  has_codi_push_consent boolean,
  link_expires_at timestamptz,
  revoked_at timestamptz,
  last_opened_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_link app.payer_link%ROWTYPE;
  v_link_status text;
  v_now timestamptz := now();
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT pl.* INTO v_link
  FROM app.payer_link pl
  WHERE pl.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_link.revoked_at IS NOT NULL THEN
    v_link_status := 'revoked';
  ELSIF v_link.expires_at <= v_now THEN
    v_link_status := 'expired';
  ELSE
    v_link_status := 'active';
    UPDATE app.payer_link pl
    SET last_opened_at = v_now
    WHERE pl.id = v_link.id;
    v_link.last_opened_at := v_now;
  END IF;

  RETURN QUERY
  SELECT
    v_link_status,
    v_link.id,
    m.name,
    p.id,
    p.kind::text,
    p.status::text,
    p.concept,
    p.expires_at,
    c.id,
    c.sequence_no,
    c.amount_centavos,
    c.concept,
    c.status::text,
    c.paid_at,
    (
      c.payer_person_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM app.consent cs
        WHERE cs.merchant_id = v_link.merchant_id
          AND cs.person_id = c.payer_person_id
          AND cs.purpose = 'codi_push'
          AND cs.revoked_at IS NULL
      )
    ) AS has_codi_push_consent,
    v_link.expires_at,
    v_link.revoked_at,
    v_link.last_opened_at
  FROM app.contribution c
  JOIN app.purchase p
    ON p.id = c.purchase_id
   AND p.merchant_id = c.merchant_id
  JOIN app.merchant m
    ON m.id = c.merchant_id
  WHERE c.id = v_link.contribution_id
    AND c.merchant_id = v_link.merchant_id;
END;
$$;

REVOKE ALL ON FUNCTION app.open_payer_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_payer_link(text) TO notzara_app;

CREATE OR REPLACE FUNCTION app.grant_consent_via_payer_link(
  p_token_hash text,
  p_purpose app.consent_purpose,
  p_policy_version text,
  p_display_name text DEFAULT NULL,
  p_phone_e164 text DEFAULT NULL
)
RETURNS app.consent
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_link app.payer_link%ROWTYPE;
  v_contrib app.contribution%ROWTYPE;
  v_person_id uuid;
  v_consent app.consent%ROWTYPE;
  v_clean_phone text := nullif(trim(p_phone_e164), '');
  v_clean_name text := COALESCE(nullif(trim(p_display_name), ''), 'Pagador CoDi');
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pl.* INTO v_link
  FROM app.payer_link pl
  WHERE pl.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payer link not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_link.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'PAYER_LINK_REVOKED' USING ERRCODE = '23514';
  END IF;

  IF v_link.expires_at <= now() THEN
    RAISE EXCEPTION 'PAYER_LINK_EXPIRED' USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_contrib
  FROM app.contribution c
  WHERE c.id = v_link.contribution_id
    AND c.merchant_id = v_link.merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_contrib.payer_person_id IS NOT NULL THEN
    v_person_id := v_contrib.payer_person_id;
  ELSE
    IF v_clean_phone IS NOT NULL THEN
      SELECT pr.id INTO v_person_id
      FROM app.person pr
      WHERE pr.merchant_id = v_contrib.merchant_id
        AND pr.phone_e164 = v_clean_phone;
    END IF;

    IF v_person_id IS NULL THEN
      INSERT INTO app.person (merchant_id, display_name, phone_e164)
      VALUES (v_contrib.merchant_id, v_clean_name, v_clean_phone)
      RETURNING id INTO v_person_id;
    END IF;

    IF v_contrib.status = 'pending' THEN
      UPDATE app.contribution c
      SET payer_person_id = v_person_id, updated_at = now()
      WHERE c.id = v_contrib.id;
    END IF;
  END IF;

  SELECT cs.* INTO v_consent
  FROM app.consent cs
  WHERE cs.merchant_id = v_contrib.merchant_id
    AND cs.person_id = v_person_id
    AND cs.purpose = p_purpose
    AND cs.revoked_at IS NULL;

  IF NOT FOUND THEN
    INSERT INTO app.consent (
      merchant_id,
      person_id,
      purpose,
      channel,
      policy_version
    ) VALUES (
      v_contrib.merchant_id,
      v_person_id,
      p_purpose,
      'payer_link',
      trim(p_policy_version)
    )
    RETURNING * INTO v_consent;

    PERFORM app._append_audit(
      v_contrib.merchant_id,
      'payer_link',
      v_link.id,
      'consent.granted_via_link',
      'consent',
      v_consent.id,
      jsonb_build_object('purpose', p_purpose::text, 'contribution_id', v_contrib.id)
    );
  END IF;

  RETURN v_consent;
END;
$$;

REVOKE ALL ON FUNCTION app.grant_consent_via_payer_link(text, app.consent_purpose, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.grant_consent_via_payer_link(text, app.consent_purpose, text, text, text) TO notzara_app;
