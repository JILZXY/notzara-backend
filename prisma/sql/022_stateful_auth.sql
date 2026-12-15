-- 022: Local password identity, WebAuthn credentials, and security audit events.

ALTER TABLE app.app_user
  ADD COLUMN password_hash text,
  ADD COLUMN email_verified_at timestamptz;

CREATE UNIQUE INDEX app_user_local_email_uq
  ON app.app_user (lower(email))
  WHERE password_hash IS NOT NULL AND email IS NOT NULL;

CREATE TABLE app.auth_passkey (
  credential_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.app_user(id) ON DELETE CASCADE,
  public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  transports text[] NOT NULL DEFAULT '{}',
  device_type text NOT NULL CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX auth_passkey_user_idx ON app.auth_passkey(user_id);

CREATE TABLE app.auth_audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES app.app_user(id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event IN (
    'registration.succeeded', 'registration.duplicate', 'email.verified',
    'login.succeeded', 'login.failed', 'login.blocked', 'session.revoked',
    'sessions.revoked_all', 'step_up.succeeded', 'step_up.failed',
    'passkey.registered', 'passkey.login.succeeded', 'suspicious.context_change'
  )),
  ip inet,
  user_agent text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX auth_audit_user_created_idx ON app.auth_audit_event(user_id, created_at DESC);

REVOKE ALL ON TABLE app.auth_passkey, app.auth_audit_event FROM PUBLIC, notzara_app, notzara_system;

CREATE OR REPLACE FUNCTION app.auth_register_user(
  p_auth_subject text,
  p_email text,
  p_password_hash text,
  p_display_name text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  IF p_auth_subject IS NULL OR p_auth_subject !~ '^password:[0-9a-f-]{36}$'
     OR p_email IS NULL OR p_email <> lower(trim(p_email))
     OR p_password_hash IS NULL OR length(p_password_hash) < 40
     OR p_display_name IS NULL OR length(trim(p_display_name)) = 0 THEN
    RAISE EXCEPTION 'Invalid auth registration input' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM app.app_user WHERE lower(email) = p_email) THEN
    RETURN NULL;
  END IF;

  INSERT INTO app.app_user (auth_subject, email, password_hash, display_name)
  VALUES (p_auth_subject, p_email, p_password_hash, trim(p_display_name))
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_user_id;

  RETURN v_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION app.auth_find_user_by_email(p_email text)
RETURNS TABLE (
  id uuid, auth_subject text, email text, password_hash text,
  email_verified_at timestamptz, display_name text, created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT u.id, u.auth_subject, u.email, u.password_hash,
         u.email_verified_at, u.display_name, u.created_at
  FROM app.app_user u
  WHERE lower(u.email) = lower(trim(p_email))
  ORDER BY (u.password_hash IS NOT NULL) DESC, u.created_at ASC
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION app.auth_find_user_by_id(p_user_id uuid)
RETURNS TABLE (id uuid, auth_subject text, email text, display_name text, created_at timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT u.id, u.auth_subject, u.email, u.display_name, u.created_at
  FROM app.app_user u WHERE u.id = p_user_id
$$;

CREATE OR REPLACE FUNCTION app.auth_mark_email_verified(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
BEGIN
  UPDATE app.app_user SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now()
  WHERE id = p_user_id AND password_hash IS NOT NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION app.auth_list_passkeys(p_user_id uuid)
RETURNS TABLE (
  credential_id text, public_key bytea, sign_count bigint, transports text[],
  device_type text, backed_up boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT p.credential_id, p.public_key, p.sign_count, p.transports, p.device_type, p.backed_up
  FROM app.auth_passkey p WHERE p.user_id = p_user_id
$$;

CREATE OR REPLACE FUNCTION app.auth_find_passkey_by_credential(p_credential_id text)
RETURNS TABLE (
  user_id uuid, credential_id text, public_key bytea, sign_count bigint,
  transports text[], device_type text, backed_up boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  SELECT p.user_id, p.credential_id, p.public_key, p.sign_count, p.transports, p.device_type, p.backed_up
  FROM app.auth_passkey p WHERE p.credential_id = p_credential_id
$$;

CREATE OR REPLACE FUNCTION app.auth_save_passkey(
  p_user_id uuid, p_credential_id text, p_public_key bytea, p_sign_count bigint,
  p_transports text[], p_device_type text, p_backed_up boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
BEGIN
  INSERT INTO app.auth_passkey
    (user_id, credential_id, public_key, sign_count, transports, device_type, backed_up)
  VALUES
    (p_user_id, p_credential_id, p_public_key, p_sign_count, COALESCE(p_transports, '{}'), p_device_type, p_backed_up);
END;
$$;

CREATE OR REPLACE FUNCTION app.auth_update_passkey_counter(p_credential_id text, p_sign_count bigint)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  UPDATE app.auth_passkey SET sign_count = p_sign_count, last_used_at = now()
  WHERE credential_id = p_credential_id
$$;

CREATE OR REPLACE FUNCTION app.auth_log_event(
  p_user_id uuid, p_event text, p_ip inet, p_user_agent text, p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
  INSERT INTO app.auth_audit_event(user_id, event, ip, user_agent, metadata)
  VALUES (p_user_id, p_event, p_ip, left(p_user_agent, 512), COALESCE(p_metadata, '{}'::jsonb))
$$;

DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'app.auth_register_user(text,text,text,text)',
    'app.auth_find_user_by_email(text)',
    'app.auth_find_user_by_id(uuid)',
    'app.auth_mark_email_verified(uuid)',
    'app.auth_list_passkeys(uuid)',
    'app.auth_find_passkey_by_credential(text)',
    'app.auth_save_passkey(uuid,text,bytea,bigint,text[],text,boolean)',
    'app.auth_update_passkey_counter(text,bigint)',
    'app.auth_log_event(uuid,text,inet,text,jsonb)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO notzara_app', signature);
  END LOOP;
END;
$$;
