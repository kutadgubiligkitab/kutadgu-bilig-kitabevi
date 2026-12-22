-- Stage 155: page-count progress while a reading book is being prepared.
-- Two nullable columns on reading_jobs and two NEW functions; no existing function changes.
-- Apply in ONE transaction (this file is BEGIN ... COMMIT). Rollback: STAGE155_READING_PAGE_PROGRESS_ROLLBACK.sql (it drops the
-- two live page counters, which only matter while a book is being prepared). Safe to run again.
--
-- reading_runner_progress is called by the preparation runner (same token check as its other calls) and also renews the
-- job lease. reading_admin_job_progress shows the newest job of an edition's newest version to an admin.

BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE public.reading_jobs ADD COLUMN IF NOT EXISTS pages_done integer, ADD COLUMN IF NOT EXISTS pages_total integer;

CREATE OR REPLACE FUNCTION public.reading_runner_progress(p_token text, p_job_id uuid, p_done integer, p_total integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  IF p_done IS NULL OR p_total IS NULL OR p_total < 1 OR p_total > 5000 OR p_done < 0 OR p_done > p_total THEN
    RAISE EXCEPTION 'Invalid progress' USING errcode = '22023';
  END IF;
  UPDATE public.reading_jobs SET pages_done = p_done, pages_total = p_total, heartbeat_at = now(), lease_until = now() + interval '15 minutes'
  WHERE id = p_job_id AND status = 'running';
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_job_progress(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_build_object('status', j.status, 'done', j.pages_done, 'total', j.pages_total)
    FROM public.reading_jobs j
    WHERE j.version_id = (SELECT v.id FROM public.reading_versions v WHERE v.edition_id = p_edition_id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1)
    ORDER BY j.attempt DESC, j.created_at DESC LIMIT 1), '{}'::jsonb);
END
$$;

REVOKE ALL ON FUNCTION public.reading_runner_progress(text, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_job_progress(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_runner_progress(text, uuid, integer, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_admin_job_progress(uuid) TO authenticated;

COMMIT;
