-- 009: Add optimistic concurrency version column on app.person for ETag/If-Match 412.

ALTER TABLE app.person
  ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1 CHECK (version > 0);

GRANT INSERT (version), UPDATE (version) ON app.person TO notzara_app;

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
    version = version + 1,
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
