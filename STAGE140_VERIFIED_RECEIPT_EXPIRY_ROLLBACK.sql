-- Rollback of Stage 140 only (Stage 139 stays). Restores the Stage 139 purge function, then removes the trigger, the constraint and both columns.
-- LIMITS: the stored retention deadlines and created_at values are LOST with the columns (existing uncounted verified receipts go back to
-- "no age, never deleted"); rows already deleted by earlier runs are NOT restored. Safe to run more than once.
BEGIN;
-- Stage 139 purge (verbatim copy of STAGE139_ANALYTICS_RETENTION.sql; a test asserts they are identical)
CREATE OR REPLACE FUNCTION public.purge_expired_analytics(
  p_now timestamptz DEFAULT clock_timestamp(),
  p_limit integer DEFAULT 5000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_cutoff timestamptz;
  v_events integer;
  v_ids bigint[];
  v_event_ids uuid[];
  v_visit_receipts integer := 0;
  v_visit_gate integer;
  v_verified_receipts integer;
  v_verified_gate integer;
  v_attestations integer;
  v_remaining jsonb;
  v_undatable integer;
BEGIN
  IF p_now IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 20000 THEN
    RAISE EXCEPTION 'Invalid retention run arguments' USING ERRCODE = '22023';
  END IF;
  v_cutoff := private.analytics_retention_cutoff(p_now);

  -- 1. Visit receipts that belong to the events about to be deleted (they may have no counted_at, so the event carries their age),
  --    then the events themselves. Same batch, same transaction: no receipt is left behind without its event.
  SELECT coalesce(array_agg(id), '{}'), coalesce(array_agg(event_id) FILTER (WHERE event_id IS NOT NULL), '{}')
    INTO v_ids, v_event_ids
    FROM (SELECT id, event_id FROM public.analytics_events
           WHERE created_at <= v_cutoff
           ORDER BY created_at, id
           LIMIT p_limit
             FOR UPDATE SKIP LOCKED) b;
  WITH d AS (
    DELETE FROM private.analytics_visit_receipts WHERE event_id = ANY (v_event_ids) RETURNING 1
  ) SELECT count(*) INTO v_visit_receipts FROM d;
  DELETE FROM public.analytics_events WHERE id = ANY (v_ids);
  GET DIAGNOSTICS v_events = ROW_COUNT;

  -- 2. Rows whose own timestamp has expired (oldest first, bounded).
  WITH d AS (
    DELETE FROM private.analytics_visit_receipts
     WHERE ctid IN (SELECT ctid FROM private.analytics_visit_receipts
                     WHERE counted_at IS NOT NULL AND counted_at <= v_cutoff
                     ORDER BY counted_at LIMIT p_limit)
    RETURNING 1
  ) SELECT v_visit_receipts + count(*) INTO v_visit_receipts FROM d;
  WITH d AS (
    DELETE FROM private.analytics_visit_gate
     WHERE ctid IN (SELECT ctid FROM private.analytics_visit_gate
                     WHERE last_counted_at <= v_cutoff ORDER BY last_counted_at LIMIT p_limit)
    RETURNING 1
  ) SELECT count(*) INTO v_visit_gate FROM d;
  WITH d AS (
    DELETE FROM private.analytics_verified_receipts
     WHERE ctid IN (SELECT ctid FROM private.analytics_verified_receipts
                     WHERE counted_at IS NOT NULL AND counted_at <= v_cutoff ORDER BY counted_at LIMIT p_limit)
    RETURNING 1
  ) SELECT count(*) INTO v_verified_receipts FROM d;
  WITH d AS (
    DELETE FROM private.analytics_verified_gate
     WHERE ctid IN (SELECT ctid FROM private.analytics_verified_gate
                     WHERE last_counted_at <= v_cutoff ORDER BY last_counted_at LIMIT p_limit)
    RETURNING 1
  ) SELECT count(*) INTO v_verified_gate FROM d;
  WITH d AS (
    DELETE FROM private.analytics_action_attestations
     WHERE ctid IN (SELECT ctid FROM private.analytics_action_attestations
                     WHERE attested_at <= v_cutoff ORDER BY attested_at LIMIT p_limit)
    RETURNING 1
  ) SELECT count(*) INTO v_attestations FROM d;

  v_remaining := jsonb_build_object(
    'analytics_events', (SELECT count(*) FROM public.analytics_events WHERE created_at <= v_cutoff),
    'visit_receipts', (SELECT count(*) FROM private.analytics_visit_receipts r
                        WHERE (r.counted_at IS NOT NULL AND r.counted_at <= v_cutoff)),
    'visit_gate', (SELECT count(*) FROM private.analytics_visit_gate WHERE last_counted_at <= v_cutoff),
    'verified_receipts', (SELECT count(*) FROM private.analytics_verified_receipts WHERE counted_at IS NOT NULL AND counted_at <= v_cutoff),
    'verified_gate', (SELECT count(*) FROM private.analytics_verified_gate WHERE last_counted_at <= v_cutoff),
    'attestations', (SELECT count(*) FROM private.analytics_action_attestations WHERE attested_at <= v_cutoff)
  );
  SELECT count(*) INTO v_undatable FROM private.analytics_verified_receipts WHERE counted_at IS NULL;

  INSERT INTO private.analytics_retention_runs (ran_at, cutoff, batch_limit, deleted, remaining_expired, undatable_remaining)
  VALUES (p_now, v_cutoff, p_limit,
          jsonb_build_object('analytics_events', v_events, 'visit_receipts', v_visit_receipts, 'visit_gate', v_visit_gate,
                             'verified_receipts', v_verified_receipts, 'verified_gate', v_verified_gate, 'attestations', v_attestations),
          v_remaining, v_undatable);
  DELETE FROM private.analytics_retention_runs WHERE ran_at < p_now - interval '90 days';

  RETURN jsonb_build_object('cutoff', v_cutoff, 'deleted_events', v_events, 'remaining_expired', v_remaining,
                            'undatable_remaining', v_undatable);
END;
$$;
REVOKE ALL ON FUNCTION public.purge_expired_analytics(timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS analytics_verified_receipts_keep_retention ON private.analytics_verified_receipts;
DROP FUNCTION IF EXISTS private.analytics_verified_receipts_keep_retention();
ALTER TABLE private.analytics_verified_receipts DROP CONSTRAINT IF EXISTS analytics_verified_receipts_datable;
ALTER TABLE private.analytics_verified_receipts DROP COLUMN IF EXISTS retention_expires_at;
ALTER TABLE private.analytics_verified_receipts DROP COLUMN IF EXISTS created_at;
DROP FUNCTION IF EXISTS private.analytics_retention_deadline(timestamptz);
COMMIT;
