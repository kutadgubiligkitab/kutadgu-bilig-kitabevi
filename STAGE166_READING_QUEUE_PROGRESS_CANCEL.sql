-- Stage 166: page progress in the admin reading list, and «cancel» for a book that is waiting or being prepared.
-- Touches only reading objects: no store book, price, order, payment or member data.
--
--   1. _reading_progress_json also returns version.job {status, done, total} while a version is queued or being prepared, so
--      every row of the list can show "120 / 300".
--   2. reading_admin_cancel_preparation(edition): stops the newest version when it is waiting or being prepared. The version is
--      discarded, its jobs end, and the runner is told on its next report. What customers see never changes: a prepared or
--      published version is left alone (state "prepared"), and an unfinished upload is only reported (state "uploading").
--   3. reading_runner_job_state(token, job): lets the runner notice that its job was stopped.
-- Safe to run again. Rollback: STAGE166_READING_QUEUE_PROGRESS_CANCEL_ROLLBACK.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public._reading_progress_json(p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'editionId', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience,
    'title', coalesce(public._reading_meta(e)->>'title', e.title, (SELECT b.title FROM public.books b WHERE b.id = e.book_id)),
    'author', coalesce(public._reading_meta(e)->>'author', e.author, (SELECT b.author FROM public.books b WHERE b.id = e.book_id)),
    'cover', public._reading_meta(e)->>'cover',
    'intent', e.publish_intent_at IS NOT NULL,
    'permissionConfirmed', coalesce((SELECT p.confirmed_at IS NOT NULL FROM public.reading_permissions p WHERE p.edition_id = e.id), false),
    'published', e.status = 'published' AND e.published_version_id IS NOT NULL,
    'locked', e.locked, 'lockedNote', e.locked_note,
    'publishedVersionId', e.published_version_id,
    'totalReaders', coalesce((SELECT s.total_readers FROM public.reading_view_stats s WHERE s.edition_id = e.id), 0),
    'version', (SELECT jsonb_build_object('id', v.id, 'version', v.version, 'seq', v.seq, 'status', v.status, 'pageCount', v.page_count,
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id,
                  'fileId', v.prep_params->>'fileId', 'excludePages', coalesce(v.prep_params->'excludePages', '[]'::jsonb), 'coverPage', v.prep_params->'coverPage',
                  'ownCover', coalesce((v.prep_params->>'useOwnCover')::boolean, false), 'sourceKept', v.source_purged_at IS NULL,
                  'job', CASE WHEN v.status IN ('queued', 'preparing') THEN (SELECT jsonb_build_object('status', q.status, 'done', q.pages_done, 'total', q.pages_total)
                         FROM public.reading_jobs q WHERE q.version_id = v.id ORDER BY q.attempt DESC, q.created_at DESC LIMIT 1) END,
                  'retryable', CASE WHEN v.status = 'failed' THEN (SELECT q.retryable FROM public.reading_jobs q WHERE q.version_id = v.id ORDER BY q.attempt DESC, q.created_at DESC LIMIT 1) END)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_cancel_preparation(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; v_id uuid; v_running boolean;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT id INTO v_id FROM public.reading_versions WHERE edition_id = p_edition_id AND status <> 'discarded' ORDER BY seq DESC LIMIT 1;
  IF v_id IS NULL THEN RETURN jsonb_build_object('state', 'nothing'); END IF;
  -- the runner's lock order: job, then edition, then version
  PERFORM 1 FROM public.reading_jobs WHERE version_id = v_id FOR UPDATE;
  PERFORM 1 FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  SELECT * INTO v FROM public.reading_versions WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'nothing'); END IF;
  IF v.status = 'uploading' THEN RETURN jsonb_build_object('state', 'uploading'); END IF;
  IF v.status NOT IN ('uploaded', 'queued', 'preparing') THEN RETURN jsonb_build_object('state', v.status); END IF;
  v_running := EXISTS (SELECT 1 FROM public.reading_jobs WHERE version_id = v.id AND status = 'running');
  UPDATE public.reading_jobs SET status = 'failed', error = 'Cancelled by staff', retryable = false, finished_at = now()
   WHERE version_id = v.id AND status IN ('queued', 'running');
  UPDATE public.reading_versions SET status = 'discarded', updated_at = now() WHERE id = v.id;
  UPDATE public.reading_editions SET publish_intent_at = NULL, publish_intent_by = NULL, updated_at = now() WHERE id = p_edition_id;
  PERFORM public._reading_event(p_edition_id, v.id, 'preparation_cancelled', NULL);
  RETURN jsonb_build_object('state', 'cancelled', 'wasRunning', v_running, 'versionId', v.id, 'sourceKey', v.source_key);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_cancel_preparation(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_cancel_preparation(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.reading_runner_job_state(p_token text, p_job_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  -- stopped: cancelled by staff, or the whole book was deleted. replaced: this attempt ended, but the book is still wanted
  -- (another attempt may be reading the same PDF).
  RETURN coalesce((SELECT CASE WHEN j.status IN ('running', 'succeeded') THEN j.status WHEN v.status = 'discarded' THEN 'stopped' ELSE 'replaced' END
                   FROM public.reading_jobs j JOIN public.reading_versions v ON v.id = j.version_id WHERE j.id = p_job_id), 'stopped');
END
$$;
REVOKE ALL ON FUNCTION public.reading_runner_job_state(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_runner_job_state(text, uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
