-- 008: User merchant discovery helper, bank account deactivation, merchant update policy, and owner-only bank account writes.

CREATE OR REPLACE FUNCTION app.list_user_merchants(p_user_id uuid)
RETURNS TABLE (
  merchant_id uuid,
  member_id uuid,
  name text,
  status app.merchant_status,
  timezone text,
  role app.member_role,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    m.id AS merchant_id,
    mm.id AS member_id,
    m.name,
    m.status,
    m.timezone,
    mm.role,
    m.created_at
  FROM app.merchant_member mm
  JOIN app.merchant m ON m.id = mm.merchant_id
  WHERE mm.user_id = p_user_id
    AND mm.status = 'active'
  ORDER BY m.created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION app.list_user_merchants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_user_merchants(uuid) TO notzara_app;

CREATE OR REPLACE FUNCTION app.deactivate_bank_account(p_bank_account_id uuid)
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
    RAISE EXCEPTION 'Forbidden: only owner can deactivate bank account' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_account
  FROM app.merchant_bank_account mba
  WHERE mba.id = p_bank_account_id
    AND mba.merchant_id = v_merchant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank account not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_account.status <> 'inactive' THEN
    UPDATE app.merchant_bank_account
    SET
      status = 'inactive',
      deactivated_at = COALESCE(deactivated_at, now()),
      updated_at = now()
    WHERE id = p_bank_account_id
    RETURNING * INTO v_account;

    PERFORM app._append_audit(
      v_merchant_id,
      'member',
      v_member_id,
      'bank_account.deactivated',
      'merchant_bank_account',
      v_account.id,
      jsonb_build_object('clabe_last4', v_account.clabe_last4, 'is_test_account', v_account.is_test_account)
    );
  END IF;

  RETURN v_account;
END;
$$;

REVOKE ALL ON FUNCTION app.deactivate_bank_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.deactivate_bank_account(uuid) TO notzara_app;

-- Merchant updates restricted to owner or admin
CREATE POLICY owner_admin_merchant_update ON app.merchant
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() IN ('owner', 'admin'))
  WITH CHECK (app.current_role() IN ('owner', 'admin'));

-- CU-20: only owner manages destination bank accounts
DROP POLICY IF EXISTS owner_admin_bank_account_insert ON app.merchant_bank_account;
DROP POLICY IF EXISTS owner_admin_bank_account_update ON app.merchant_bank_account;

CREATE POLICY owner_only_bank_account_insert ON app.merchant_bank_account
  AS RESTRICTIVE FOR INSERT TO notzara_app
  WITH CHECK (app.current_role() = 'owner');

CREATE POLICY owner_only_bank_account_update ON app.merchant_bank_account
  AS RESTRICTIVE FOR UPDATE TO notzara_app
  USING (app.current_role() = 'owner')
  WITH CHECK (app.current_role() = 'owner');
