-- 023: Remove the demo-only outbox exclusion from the worker database contract.
CREATE OR REPLACE FUNCTION app.claim_outbox_for_worker(
  p_worker_id text,
  p_limit int DEFAULT 20,
  p_exclude_topics text[] DEFAULT ARRAY[]::text[]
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
      AND NOT (o.topic = ANY(COALESCE(p_exclude_topics, ARRAY[]::text[])))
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

REVOKE ALL ON FUNCTION app.claim_outbox_for_worker(text, int, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_outbox_for_worker(text, int, text[]) TO notzara_system;
