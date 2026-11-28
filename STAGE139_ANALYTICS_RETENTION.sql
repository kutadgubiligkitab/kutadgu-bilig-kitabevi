-- Stage 139 — 12-calendar-month retention for the website's search and visit analytics records.
-- STATUS: PREPARED, NOT APPLIED. Do not run before review and the owner's approval. This file only CREATES functions and a
-- run-log table; it deletes nothing by itself and schedules nothing (scheduling is STAGE139_ANALYTICS_RETENTION_SCHEDULE.sql).
-- Owner decision (2026-11-28): website analytics records are kept for 12 calendar months, then deleted.
--
-- Cutoff: a record is expired when its creation time is AT OR BEFORE (run time minus 12 calendar months), computed in UTC
-- calendar arithmetic (independent of any session time zone; 2028-02-29 minus 12 months is 2027-02-28). A record exactly at the
-- cutoff is deleted; a record one microsecond newer is kept.
--
-- Tables in scope (each holds search text, a persistent visitor identifier or a country code):
--   public.analytics_events                    by created_at   (search_query, visitor_id, session_id, country)
--   private.analytics_visit_receipts           by counted_at, or, when counted_at is NULL, with its analytics_events row (event_id)
--   private.analytics_visit_gate               by last_counted_at   (visitor_id)
--   private.analytics_verified_receipts        by counted_at         (visitor_id, country)
--   private.analytics_verified_gate            by last_counted_at   (visitor_id)
--   private.analytics_action_attestations      by attested_at       (visitor_id)
-- NOT touched (by design, asserted by the tests): orders, member and auth accounts, books and catalog, moderation reports
-- and restrictions, public.member_last_visit (account-linked), private counters/signals/proofs (no personal data),
-- history snapshot tables (event ids only), every other table.
--
-- Known limit (reported, not hidden): private.analytics_verified_receipts rows with counted_at IS NULL carry no timestamp and
-- no matching analytics_events row, so their age cannot be proven; they are NEVER deleted by this job and are counted in
-- `undatable_remaining` of each run. A later, separately approved schema change (a creation timestamp) is needed for them.
-- Consequence for the admin screens: history older than 12 months disappears by design (the screens already cap windows at 365 days).
--
-- Behaviour: one call deletes at most p_limit expired rows PER TABLE, oldest first, inside one transaction (a failure rolls the whole
-- call back; the next scheduled call repeats it). Repeating a call is safe: it only ever deletes rows that are expired.
-- Failure visibility: cron.job_run_details (failed runs), private.analytics_retention_runs (one row per successful run), and
-- public.admin_analytics_retention_status() (administrators, AAL2): `overdue` is true when no successful run happened in 3 hours or
-- a record is more than 3 hours past its expiry.
-- Rollback: STAGE139_ANALYTICS_RETENTION_ROLLBACK.sql. Deleted rows cannot be restored by it.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.analytics_events') IS NULL
     OR to_regclass('private.analytics_visit_receipts') IS NULL
     OR to_regclass('private.analytics_visit_gate') IS NULL
     OR to_regclass('private.analytics_verified_receipts') IS NULL
     OR to_regclass('private.analytics_verified_gate') IS NULL
     OR to_regclass('private.analytics_action_attestations') IS NULL
     OR to_regprocedure('public.is_kutadgu_admin()') IS NULL THEN
    RAISE EXCEPTION 'Stage 139: the analytics tables are not all present; refusing to continue';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS private.analytics_retention_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ran_at timestamptz NOT NULL,
  cutoff timestamptz NOT NULL,
  batch_limit integer NOT NULL,
  deleted jsonb NOT NULL,
  remaining_expired jsonb NOT NULL,
  undatable_remaining integer NOT NULL
);
CREATE INDEX IF NOT EXISTS analytics_retention_runs_ran_idx ON private.analytics_retention_runs (ran_at DESC);
ALTER TABLE private.analytics_retention_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.analytics_retention_runs FROM PUBLIC, anon, authenticated, service_role;

-- 12 calendar months before p_now, UTC.
CREATE OR REPLACE FUNCTION private.analytics_retention_cutoff(p_now timestamptz)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT ((p_now AT TIME ZONE 'UTC') - interval '12 months') AT TIME ZONE 'UTC'
$$;
REVOKE ALL ON FUNCTION private.analytics_retention_cutoff(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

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

CREATE OR REPLACE FUNCTION public.admin_analytics_retention_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_cutoff timestamptz;
  v_last record;
  v_expired integer;
  v_late integer;
BEGIN
  IF coalesce(public.is_kutadgu_admin(), false) IS NOT TRUE
     OR (SELECT auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501';
  END IF;
  v_cutoff := private.analytics_retention_cutoff(v_now);
  SELECT ran_at, deleted, undatable_remaining INTO v_last
    FROM private.analytics_retention_runs ORDER BY ran_at DESC, id DESC LIMIT 1;
  SELECT count(*) INTO v_expired FROM public.analytics_events WHERE created_at <= v_cutoff;
  SELECT count(*) INTO v_late FROM public.analytics_events WHERE created_at <= v_cutoff - interval '3 hours';
  RETURN jsonb_build_object(
    'retention_months', 12,
    'last_run_at', v_last.ran_at,
    'last_run_deleted', v_last.deleted,
    'expired_waiting', v_expired,
    'undatable_remaining', v_last.undatable_remaining,
    'overdue', (v_last.ran_at IS NULL OR v_last.ran_at < v_now - interval '3 hours' OR v_late > 0)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_analytics_retention_status() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_analytics_retention_status() TO authenticated;

COMMIT;
