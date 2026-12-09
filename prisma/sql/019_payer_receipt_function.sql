-- 019: Public payer-link receipt function (RF-44 / CU-21) with SECURITY DEFINER and zero PII/pey_* leakage.

CREATE OR REPLACE FUNCTION app.get_payer_link_receipt(p_token_hash text)
RETURNS TABLE (
  link_status text,
  merchant_name text,
  purchase_id uuid,
  purchase_concept text,
  contribution_id uuid,
  sequence_no smallint,
  amount_centavos bigint,
  contribution_status text,
  paid_at timestamptz,
  payment_tx_id uuid,
  confirmed_at timestamptz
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
  WHERE pl.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_link.revoked_at IS NOT NULL THEN
    v_link_status := 'revoked';
  ELSIF v_link.expires_at <= v_now THEN
    v_link_status := 'expired';
  ELSE
    v_link_status := 'active';
  END IF;

  RETURN QUERY
  SELECT
    v_link_status,
    m.name,
    p.id,
    p.concept,
    c.id,
    c.sequence_no,
    c.amount_centavos,
    c.status::text,
    c.paid_at,
    pt.id,
    pt.confirmed_at
  FROM app.contribution c
  JOIN app.purchase p
    ON p.id = c.purchase_id
   AND p.merchant_id = c.merchant_id
  JOIN app.merchant m
    ON m.id = c.merchant_id
  LEFT JOIN LATERAL (
    SELECT t.id, t.confirmed_at
    FROM app.payment_tx t
    WHERE t.contribution_id = c.id
      AND t.merchant_id = c.merchant_id
      AND t.classification = 'applied'
    ORDER BY t.confirmed_at DESC
    LIMIT 1
  ) pt ON true
  WHERE c.id = v_link.contribution_id
    AND c.merchant_id = v_link.merchant_id;
END;
$$;

REVOKE ALL ON FUNCTION app.get_payer_link_receipt(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_payer_link_receipt(text) TO notzara_app;
