-- 001: Schema `app`, 19 ENUMs (no COVERED), and 22 tables with composite tenant FKs.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

CREATE SCHEMA IF NOT EXISTS app;

-- 19 ENUMs (single canonical vocabulary; COVERED intentionally absent)
CREATE TYPE app.merchant_status AS ENUM ('incomplete', 'active', 'suspended');
CREATE TYPE app.member_role AS ENUM ('owner', 'admin', 'staff');
CREATE TYPE app.member_status AS ENUM ('active', 'revoked');
CREATE TYPE app.bank_account_status AS ENUM ('pending', 'active', 'inactive');
CREATE TYPE app.consent_purpose AS ENUM ('codi_push', 'payment_reminder', 'recurring_notice');
CREATE TYPE app.consent_channel AS ENUM ('payer_link', 'web', 'in_person');
CREATE TYPE app.subscription_status AS ENUM ('active', 'paused', 'cancelled');
CREATE TYPE app.purchase_kind AS ENUM ('standard', 'solidary', 'installment');
CREATE TYPE app.purchase_status AS ENUM ('open', 'partial', 'paid', 'delivered', 'cancelled', 'expired', 'review');
CREATE TYPE app.contribution_status AS ENUM ('pending', 'paid', 'review', 'cancelled');
CREATE TYPE app.payment_channel AS ENUM ('qr', 'push', 'link');
CREATE TYPE app.payment_request_status AS ENUM ('pending', 'requested', 'creation_unknown', 'paid', 'expired', 'review', 'cancelled');
CREATE TYPE app.webhook_event_status AS ENUM ('received', 'processed', 'duplicate', 'unmatched', 'invalid', 'failed');
CREATE TYPE app.payment_tx_classification AS ENUM ('applied', 'excess', 'orphan', 'discrepancy');
CREATE TYPE app.review_reason AS ENUM (
  'excess_payment',
  'discrepancy',
  'orphan_payment',
  'late_payment_closed',
  'cancelled_with_paid',
  'expired_with_paid',
  'creation_unknown_resolved'
);
CREATE TYPE app.review_status AS ENUM ('open', 'resolved');
CREATE TYPE app.review_resolution AS ENUM ('accepted_manual', 'refund_offline', 'ignored', 'reconciled');
CREATE TYPE app.solidary_unit_status AS ENUM ('available', 'redeemed', 'void');
CREATE TYPE app.outbox_status AS ENUM ('pending', 'processing', 'done', 'dead');

-- 1. merchant
CREATE TABLE app.merchant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  status app.merchant_status NOT NULL DEFAULT 'incomplete',
  timezone text NOT NULL DEFAULT 'America/Mexico_City',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. app_user
CREATE TABLE app.app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject text NOT NULL UNIQUE,
  email text,
  display_name text NOT NULL CHECK (char_length(trim(display_name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. merchant_member
CREATE TABLE app.merchant_member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  user_id uuid NOT NULL REFERENCES app.app_user(id),
  role app.member_role NOT NULL,
  status app.member_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, user_id),
  UNIQUE (id, merchant_id)
);

-- 4. merchant_bank_account
CREATE TABLE app.merchant_bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  pey_bank_account_id text NOT NULL UNIQUE,
  alias text NOT NULL CHECK (char_length(trim(alias)) > 0),
  clabe_last4 char(4) NOT NULL CHECK (clabe_last4 ~ '^[0-9]{4}$'),
  is_test_account boolean NOT NULL DEFAULT false,
  status app.bank_account_status NOT NULL DEFAULT 'pending',
  activated_at timestamptz,
  deactivated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

CREATE UNIQUE INDEX uq_bank_account_one_active_per_merchant
  ON app.merchant_bank_account (merchant_id)
  WHERE status = 'active';

-- 5. person
CREATE TABLE app.person (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) > 0),
  phone_e164 text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email text,
  anonymized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

CREATE UNIQUE INDEX uq_person_merchant_phone
  ON app.person (merchant_id, phone_e164)
  WHERE phone_e164 IS NOT NULL;

-- 6. consent
CREATE TABLE app.consent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  person_id uuid NOT NULL,
  purpose app.consent_purpose NOT NULL,
  channel app.consent_channel NOT NULL,
  policy_version text NOT NULL CHECK (char_length(trim(policy_version)) > 0),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (person_id, merchant_id) REFERENCES app.person(id, merchant_id)
);

CREATE UNIQUE INDEX uq_consent_active
  ON app.consent (merchant_id, person_id, purpose)
  WHERE revoked_at IS NULL;

-- 7. product
CREATE TABLE app.product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  description text,
  price_centavos bigint NOT NULL CHECK (price_centavos > 0),
  is_solidary_eligible boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

-- 8. plan
CREATE TABLE app.plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  amount_centavos bigint NOT NULL CHECK (amount_centavos > 0),
  billing_day smallint NOT NULL CHECK (billing_day BETWEEN 1 AND 28),
  active boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

-- 9. subscription
CREATE TABLE app.subscription (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  plan_id uuid NOT NULL,
  beneficiary_person_id uuid NOT NULL,
  payer_person_id uuid,
  status app.subscription_status NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (plan_id, merchant_id) REFERENCES app.plan(id, merchant_id),
  FOREIGN KEY (beneficiary_person_id, merchant_id) REFERENCES app.person(id, merchant_id),
  FOREIGN KEY (payer_person_id, merchant_id) REFERENCES app.person(id, merchant_id)
);

CREATE UNIQUE INDEX uq_subscription_live
  ON app.subscription (merchant_id, plan_id, beneficiary_person_id)
  WHERE status IN ('active', 'paused');

-- 10. purchase
CREATE TABLE app.purchase (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  kind app.purchase_kind NOT NULL DEFAULT 'standard',
  status app.purchase_status NOT NULL DEFAULT 'open',
  total_centavos bigint NOT NULL CHECK (total_centavos > 0),
  beneficiary_person_id uuid,
  subscription_id uuid,
  period_key text CHECK (period_key IS NULL OR period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  idempotency_key text,
  concept text NOT NULL CHECK (char_length(trim(concept)) > 0),
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  created_by_member_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (beneficiary_person_id, merchant_id) REFERENCES app.person(id, merchant_id),
  FOREIGN KEY (subscription_id, merchant_id) REFERENCES app.subscription(id, merchant_id),
  FOREIGN KEY (created_by_member_id, merchant_id) REFERENCES app.merchant_member(id, merchant_id)
);

CREATE UNIQUE INDEX uq_purchase_idempotency
  ON app.purchase (merchant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX uq_purchase_subscription_period
  ON app.purchase (subscription_id, period_key)
  WHERE subscription_id IS NOT NULL AND period_key IS NOT NULL;

-- 11. purchase_item
CREATE TABLE app.purchase_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  purchase_id uuid NOT NULL,
  product_id uuid,
  product_name text NOT NULL CHECK (char_length(trim(product_name)) > 0),
  quantity int NOT NULL CHECK (quantity > 0),
  unit_price_centavos bigint NOT NULL CHECK (unit_price_centavos > 0),
  line_total_centavos bigint NOT NULL CHECK (
    line_total_centavos > 0
    AND line_total_centavos = quantity::bigint * unit_price_centavos
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (product_id, merchant_id) REFERENCES app.product(id, merchant_id)
);

-- 12. contribution
CREATE TABLE app.contribution (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  purchase_id uuid NOT NULL,
  payer_person_id uuid,
  sequence_no smallint NOT NULL CHECK (sequence_no > 0),
  amount_centavos bigint NOT NULL CHECK (amount_centavos > 0),
  concept text NOT NULL CHECK (char_length(trim(concept)) > 0 AND char_length(concept) <= 40),
  status app.contribution_status NOT NULL DEFAULT 'pending',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  UNIQUE (purchase_id, sequence_no),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (payer_person_id, merchant_id) REFERENCES app.person(id, merchant_id)
);

-- 13. payment_request
CREATE TABLE app.payment_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  contribution_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  channel app.payment_channel NOT NULL DEFAULT 'qr',
  amount_centavos bigint NOT NULL CHECK (amount_centavos > 0),
  num_ref text NOT NULL CHECK (num_ref ~ '^[0-9]{1,7}$'),
  expiration_seconds int NOT NULL DEFAULT 600 CHECK (expiration_seconds = 0 OR expiration_seconds >= 360),
  status app.payment_request_status NOT NULL DEFAULT 'pending',
  pey_resource_id text UNIQUE,
  qr_string text,
  payment_url text,
  expires_at timestamptz NOT NULL,
  requested_at timestamptz,
  unknown_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (contribution_id, merchant_id) REFERENCES app.contribution(id, merchant_id),
  FOREIGN KEY (bank_account_id, merchant_id) REFERENCES app.merchant_bank_account(id, merchant_id)
);

CREATE UNIQUE INDEX uq_payment_request_live_contribution
  ON app.payment_request (contribution_id)
  WHERE status IN ('pending', 'requested', 'creation_unknown');

CREATE UNIQUE INDEX uq_payment_request_live_num_ref
  ON app.payment_request (merchant_id, num_ref)
  WHERE status IN ('pending', 'requested', 'creation_unknown');

-- 14. webhook_event
CREATE TABLE app.webhook_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES app.merchant(id),
  webhook_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  pey_resource_id text,
  pey_transaction_id text,
  status app.webhook_event_status NOT NULL DEFAULT 'received',
  raw_payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  payload_purged_at timestamptz
);

-- 15. payment_tx
CREATE TABLE app.payment_tx (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  webhook_event_id uuid NOT NULL REFERENCES app.webhook_event(id),
  payment_request_id uuid,
  contribution_id uuid,
  purchase_id uuid,
  bank_account_id uuid,
  pey_transaction_id text NOT NULL UNIQUE,
  amount_centavos bigint NOT NULL CHECK (amount_centavos > 0),
  classification app.payment_tx_classification NOT NULL,
  discrepancy_detail text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (payment_request_id, merchant_id) REFERENCES app.payment_request(id, merchant_id),
  FOREIGN KEY (contribution_id, merchant_id) REFERENCES app.contribution(id, merchant_id),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (bank_account_id, merchant_id) REFERENCES app.merchant_bank_account(id, merchant_id)
);

CREATE UNIQUE INDEX uq_payment_tx_one_applied_per_contribution
  ON app.payment_tx (contribution_id)
  WHERE classification = 'applied' AND contribution_id IS NOT NULL;

-- 16. review_case
CREATE TABLE app.review_case (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  purchase_id uuid,
  contribution_id uuid,
  payment_request_id uuid,
  payment_tx_id uuid,
  reason app.review_reason NOT NULL,
  status app.review_status NOT NULL DEFAULT 'open',
  detail text NOT NULL,
  resolution app.review_resolution,
  resolution_note text,
  resolved_by_member_id uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (contribution_id, merchant_id) REFERENCES app.contribution(id, merchant_id),
  FOREIGN KEY (payment_request_id, merchant_id) REFERENCES app.payment_request(id, merchant_id),
  FOREIGN KEY (payment_tx_id, merchant_id) REFERENCES app.payment_tx(id, merchant_id),
  FOREIGN KEY (resolved_by_member_id, merchant_id) REFERENCES app.merchant_member(id, merchant_id)
);

CREATE UNIQUE INDEX uq_review_case_open_tx_reason
  ON app.review_case (payment_tx_id, reason)
  WHERE status = 'open' AND payment_tx_id IS NOT NULL;

-- 17. delivery
CREATE TABLE app.delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  purchase_id uuid NOT NULL UNIQUE,
  delivered_by_member_id uuid NOT NULL,
  notes text,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  UNIQUE (purchase_id, merchant_id),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (delivered_by_member_id, merchant_id) REFERENCES app.merchant_member(id, merchant_id)
);

-- 18. solidary_unit
CREATE TABLE app.solidary_unit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  purchase_id uuid NOT NULL UNIQUE,
  code text NOT NULL UNIQUE,
  status app.solidary_unit_status NOT NULL DEFAULT 'available',
  redeemed_by_member_id uuid,
  redeemed_at timestamptz,
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  UNIQUE (purchase_id, merchant_id),
  FOREIGN KEY (purchase_id, merchant_id) REFERENCES app.purchase(id, merchant_id),
  FOREIGN KEY (redeemed_by_member_id, merchant_id) REFERENCES app.merchant_member(id, merchant_id)
);

-- 19. payer_link
CREATE TABLE app.payer_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  contribution_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_opened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (contribution_id, merchant_id) REFERENCES app.contribution(id, merchant_id)
);

-- 20. outbox
CREATE TABLE app.outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  event_key text NOT NULL UNIQUE,
  topic text NOT NULL,
  payload jsonb NOT NULL,
  status app.outbox_status NOT NULL DEFAULT 'pending',
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= max_attempts),
  max_attempts int NOT NULL DEFAULT 8 CHECK (max_attempts = 8),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_at timestamptz,
  last_error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_outbox_pending_due
  ON app.outbox (next_attempt_at)
  WHERE status = 'pending';

-- 21. audit_event
CREATE TABLE app.audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES app.merchant(id),
  seq bigint NOT NULL CHECK (seq > 0),
  actor_type text NOT NULL CHECK (actor_type IN ('member', 'system', 'payer_link')),
  actor_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash text NOT NULL,
  event_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, seq)
);

-- 22. status_transition
CREATE TABLE app.status_transition (
  entity_type text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  PRIMARY KEY (entity_type, from_status, to_status)
);
