-- Stage 140 — expiry coverage for the verified-visit receipts that carry no timestamp. PREPARED, NOT APPLIED.
-- Depends on STAGE139_ANALYTICS_RETENTION.sql (PR #357): apply Stage 139 FIRST, then this file, then (separately) the Stage 139 schedule.
-- This file refuses to run if Stage 139 is absent. It deletes nothing and schedules nothing.
--
-- Problem: private.analytics_verified_receipts.counted_at is NULL for every receipt that was NOT counted (a repeat visit inside the
-- 3-hour gate; the table's own CHECK forces counted_at NULL there). Those rows (1,770 of 2,256 on 2026-11-28) keep a visitor_id but have
-- no age, so Stage 139 could not expire them.
--
-- How the rows are created and changed (STAGE125_VERIFIED_VISITS.sql, kutadgu_accept_verified_visit): INSERT only, one row per event_id,
-- never updated, never deleted. Counted rows get counted_at; uncounted rows get neither a time nor a country. No report reads an uncounted
-- row: every counter and history query filters `counted AND counted_at ...`; uncounted rows only make a replayed event_id idempotent.
--
-- What this adds (columns are nullable, nothing is rewritten, no default is applied to old rows):
--   created_at            when the row was inserted. NEW rows get now() from a column default added AFTER the backfill. EXISTING rows keep
--                         created_at NULL: their real creation time is UNKNOWN and is NOT replaced by the migration date.
--   retention_expires_at  explicit deadline, set once for existing rows whose age is unknown (counted_at NULL and created_at NULL):
--                         (time this file was applied) + 12 calendar months (UTC). New rows leave it NULL and expire by created_at.
--   An immutability trigger refuses any UPDATE that changes either column, so updates and repeat visits can never extend a row's life
--   (the existing code never updates receipts; the trigger makes that a guarantee). A CHECK guarantees every row has at least one of
--   created_at, counted_at, retention_expires_at, so no row can be un-expirable.
-- The purge (replaced below) deletes a verified receipt when created_at <= cutoff, or counted_at <= cutoff, or retention_expires_at <= run time
-- (all "at or before"). Re-running this file does not move any deadline (only rows with none of the three are touched).
--
-- Unavoidable effects: (1) the uncounted receipts of existing visitors disappear on the stored deadline (12 months after application) instead of
-- never; (2) once an uncounted receipt is deleted, replaying that exact old event id would be treated as a new event; the id is a random
-- UUID and the ingest path only accepts fresh events, so this is theoretical. No counted visit, country total or history window changes.
-- Rollback limits: STAGE140_VERIFIED_RECEIPT_EXPIRY_ROLLBACK.sql drops the columns, the trigger and the constraint and restores the Stage 139
-- purge; the deadlines are LOST with the columns (the rows go back to "never expires"); rows already deleted cannot be restored.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.purge_expired_analytics(timestamptz,integer)') IS NULL
     OR to_regclass('private.analytics_retention_runs') IS NULL
     OR to_regprocedure('private.analytics_retention_cutoff(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Stage 140 requires Stage 139 (STAGE139_ANALYTICS_RETENTION.sql) to be applied first; refusing to continue';
  END IF;
  IF to_regclass('private.analytics_verified_receipts') IS NULL THEN
    RAISE EXCEPTION 'Stage 140: private.analytics_verified_receipts is missing';
  END IF;
END $$;

ALTER TABLE private.analytics_verified_receipts ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE private.analytics_verified_receipts ADD COLUMN IF NOT EXISTS retention_expires_at timestamptz;
COMMENT ON COLUMN private.analytics_verified_receipts.created_at IS
  'Insert time. NULL means the original creation time is unknown (row existed before Stage 140); it is never filled in retroactively.';
COMMENT ON COLUMN private.analytics_verified_receipts.retention_expires_at IS
  'Explicit deletion deadline for rows of unknown age: Stage 140 application time + 12 calendar months (UTC). NULL for rows that expire by created_at or counted_at.';

CREATE OR REPLACE FUNCTION private.analytics_retention_deadline(p_from timestamptz)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT ((p_from AT TIME ZONE 'UTC') + interval '12 months') AT TIME ZONE 'UTC'
$$;
REVOKE ALL ON FUNCTION private.analytics_retention_deadline(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- One-time deadline for existing rows of unknown age. Idempotent: rows that already have a deadline, a created_at or a counted_at are never touched.
UPDATE private.analytics_verified_receipts
   SET retention_expires_at = private.analytics_retention_deadline(now())
 WHERE created_at IS NULL AND counted_at IS NULL AND retention_expires_at IS NULL;

-- From now on new rows record their insert time. (Added after the backfill so existing rows are not stamped.)
ALTER TABLE private.analytics_verified_receipts ALTER COLUMN created_at SET DEFAULT now();

ALTER TABLE private.analytics_verified_receipts DROP CONSTRAINT IF EXISTS analytics_verified_receipts_datable;
ALTER TABLE private.analytics_verified_receipts
  ADD CONSTRAINT analytics_verified_receipts_datable
  CHECK (created_at IS NOT NULL OR counted_at IS NOT NULL OR retention_expires_at IS NOT NULL);

CREATE OR REPLACE FUNCTION private.analytics_verified_receipts_keep_retention()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.retention_expires_at IS DISTINCT FROM OLD.retention_expires_at THEN
    RAISE EXCEPTION 'verified receipt retention fields are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.analytics_verified_receipts_keep_retention() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS analytics_verified_receipts_keep_retention ON private.analytics_verified_receipts;
CREATE TRIGGER analytics_verified_receipts_keep_retention
  BEFORE UPDATE ON private.analytics_verified_receipts
  FOR EACH ROW EXECUTE FUNCTION private.analytics_verified_receipts_keep_retention();

-- Replaces the Stage 139 purge (same signature and privileges); only the verified-receipt predicate and counts differ.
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
  -- Verified receipts expire by whichever applies: recorded creation time, counted time, or (rows whose creation time is unknown)
  -- the explicit deadline stored when Stage 140 was applied. A row with none of the three cannot exist (CHECK constraint).
  WITH d AS (
    DELETE FROM private.analytics_verified_receipts
     WHERE ctid IN (SELECT ctid FROM private.analytics_verified_receipts
                     WHERE (created_at IS NOT NULL AND created_at <= v_cutoff)
                        OR (counted_at IS NOT NULL AND counted_at <= v_cutoff)
                        OR (retention_expires_at IS NOT NULL AND retention_expires_at <= p_now)
                     ORDER BY coalesce(created_at, counted_at, retention_expires_at) LIMIT p_limit)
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
    'verified_receipts', (SELECT count(*) FROM private.analytics_verified_receipts
                           WHERE (created_at IS NOT NULL AND created_at <= v_cutoff)
                              OR (counted_at IS NOT NULL AND counted_at <= v_cutoff)
                              OR (retention_expires_at IS NOT NULL AND retention_expires_at <= p_now)),
    'verified_gate', (SELECT count(*) FROM private.analytics_verified_gate WHERE last_counted_at <= v_cutoff),
    'attestations', (SELECT count(*) FROM private.analytics_action_attestations WHERE attested_at <= v_cutoff)
  );
  SELECT count(*) INTO v_undatable FROM private.analytics_verified_receipts
   WHERE created_at IS NULL AND counted_at IS NULL AND retention_expires_at IS NULL;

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

COMMIT;
