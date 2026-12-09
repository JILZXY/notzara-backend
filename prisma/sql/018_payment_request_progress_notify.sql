-- 018: Notify notzara_progress (IDs and status only) when payment_request status enters pending/requested/creation_unknown/expired/cancelled.

CREATE OR REPLACE FUNCTION app.trg_notify_payment_request_progress()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_purchase_id uuid;
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status)
     AND NEW.status IN ('pending', 'requested', 'creation_unknown', 'expired', 'cancelled') THEN
    SELECT c.purchase_id
    INTO v_purchase_id
    FROM app.contribution c
    WHERE c.id = NEW.contribution_id;

    IF v_purchase_id IS NOT NULL THEN
      PERFORM pg_catalog.pg_notify(
        'notzara_progress',
        pg_catalog.json_build_object(
          'merchant_id', NEW.merchant_id,
          'purchase_id', v_purchase_id,
          'status', 'progress'
        )::text
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_request_progress_notify ON app.payment_request;

CREATE TRIGGER trg_payment_request_progress_notify
AFTER INSERT OR UPDATE OF status ON app.payment_request
FOR EACH ROW
EXECUTE FUNCTION app.trg_notify_payment_request_progress();

REVOKE ALL ON FUNCTION app.trg_notify_payment_request_progress() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.trg_notify_payment_request_progress() TO notzara_app, notzara_system;
