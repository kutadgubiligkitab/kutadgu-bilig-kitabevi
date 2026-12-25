-- Stage 188: finishing a prepared reading book. Function changes only: no table, row, store book, price, order, payment or
-- member data is touched.
--
-- On 2026-12-25 a 540-page book failed twice at the very last step: the database was busy, and reading_runner_complete was
-- cancelled by the 8 second statement limit, so the whole book was rendered again.
--
--   1. reading_runner_complete checks and writes the page list in one pass each instead of one insert per page, and has its
--      own 45 second limit (the API applies a function's statement_timeout to the call). It only ever touches reading tables.
--   2. reading_admin_pending_jobs also counts a job whose runner stopped responding, so the admin page starts a new run that
--      marks it failed or queues it again, instead of showing it as being prepared until the backup schedule runs.
--
-- Safe to run again. Rollback: STAGE188_READING_COMPLETE_STEADY_ROLLBACK.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.reading_runner_complete(p_token text, p_job_id uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public SET statement_timeout = '45s'
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; bad record; n integer; v_prefix text; v_cover text;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  SELECT * INTO j FROM public.reading_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RAISE EXCEPTION 'Job is not running' USING errcode = '55006'; END IF;
  -- same lock order as publishing (edition, then version), so an automatic publish cannot deadlock with a staff action
  PERFORM 1 FROM public.reading_editions WHERE id = (SELECT edition_id FROM public.reading_versions WHERE id = j.version_id) FOR UPDATE;
  SELECT * INTO v FROM public.reading_versions WHERE id = j.version_id FOR UPDATE;
  IF jsonb_typeof(p_result->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(p_result->'pages') = 0 OR jsonb_array_length(p_result->'pages') > 5000 THEN
    RAISE EXCEPTION 'Result has no usable page list' USING errcode = '22023';
  END IF;
  n := jsonb_array_length(p_result->'pages');
  IF (p_result->>'sourcePages')::integer IS DISTINCT FROM n THEN RAISE EXCEPTION 'Page count does not match the source page count' USING errcode = '22023'; END IF;
  v_prefix := 'reading-pages/' || v.id || '/';
  v_cover := CASE WHEN jsonb_typeof(p_result->'cover') = 'object' THEN nullif(p_result#>>'{cover,key}', '') ELSE NULL END;
  IF v_cover IS NOT NULL AND left(v_cover, char_length(v_prefix)) <> v_prefix THEN RAISE EXCEPTION 'Cover image key outside the version prefix' USING errcode = '22023'; END IF;
  DELETE FROM public.reading_pages WHERE version_id = v.id;
  -- The whole list is checked and written in one pass each (a 500-page book was 500 single inserts). The first faulty page in
  -- source order is reported, with the same messages as before.
  SELECT c.i, c.ord_text, c.page_id, c.why INTO bad FROM (
    SELECT t.i, t.pg->>'ord' AS ord_text, t.pg->>'id' AS page_id,
      CASE WHEN (t.pg->>'ord')::integer <> t.i THEN 'order'
           WHEN t.pg->>'id' IS NOT NULL AND row_number() OVER (PARTITION BY t.pg->>'id' ORDER BY t.i) > 1 THEN 'duplicate'
           WHEN left(t.pg#>>'{fit,key}', char_length(v_prefix)) <> v_prefix THEN 'fit'
           WHEN jsonb_typeof(t.pg->'zoom') = 'object' AND left(t.pg#>>'{zoom,key}', char_length(v_prefix)) <> v_prefix THEN 'zoom' END AS why
    FROM jsonb_array_elements(p_result->'pages') WITH ORDINALITY AS t(pg, i)) c
  WHERE c.why IS NOT NULL ORDER BY c.i LIMIT 1;
  IF FOUND THEN
    IF bad.why = 'order' THEN RAISE EXCEPTION 'Pages must be in source order without gaps (expected %, got %)', bad.i, bad.ord_text USING errcode = '22023'; END IF;
    IF bad.why = 'duplicate' THEN RAISE EXCEPTION 'Duplicate page identity %', bad.page_id USING errcode = '22023'; END IF;
    IF bad.why = 'fit' THEN RAISE EXCEPTION 'Page image key outside the version prefix' USING errcode = '22023'; END IF;
    RAISE EXCEPTION 'Zoom image key outside the version prefix' USING errcode = '22023';
  END IF;
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, blank, fit_key, fit_width, fit_height, zoom_key, zoom_width, zoom_height, fingerprint, fit_bytes, zoom_bytes)
  SELECT v.id, t.pg->>'id', t.i, t.i, coalesce((t.pg->>'blank')::boolean, false), t.pg#>>'{fit,key}', (t.pg#>>'{fit,w}')::integer, (t.pg#>>'{fit,h}')::integer,
         z.zoom->>'key', (z.zoom->>'w')::integer, (z.zoom->>'h')::integer, t.pg->>'fp', (t.pg#>>'{fit,bytes}')::integer, (z.zoom->>'bytes')::integer
  FROM jsonb_array_elements(p_result->'pages') WITH ORDINALITY AS t(pg, i)
  CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(t.pg->'zoom') = 'object' THEN t.pg->'zoom' END AS zoom) z
  ORDER BY t.i;
  UPDATE public.reading_versions SET status = 'prepared', page_count = n, source_page_count = n, source_sha256 = nullif(p_result->>'sourceSha256', ''),
    prep_report = p_result->'report', prep_error = NULL, prepared_at = now(), cover_key = v_cover,
    superseded_at = CASE WHEN pages_purged_at IS NOT NULL THEN NULL ELSE superseded_at END,   -- re-preparing a purged version restarts its retention clock
    pages_purged_at = NULL,
    verified_at = CASE WHEN coalesce((p_result->'report'->>'verified')::boolean, false) THEN now() END, updated_at = now() WHERE id = v.id;
  UPDATE public.reading_jobs SET status = 'succeeded', finished_at = now() WHERE id = j.id;
  PERFORM public._reading_event(v.edition_id, v.id, 'prepared', jsonb_build_object('pages', n));
  -- Preparation never changes what customers see. Only a preview edition (customers cannot see it) is marked published
  -- internally; for a public book, hidden or not, the new version waits until staff press publish.
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  IF e.audience = 'public' THEN
    IF e.publish_intent_at IS NOT NULL THEN
      UPDATE public.reading_editions SET publish_intent_at = NULL, publish_intent_by = NULL, updated_at = now() WHERE id = e.id;
      PERFORM public._reading_event(e.id, v.id, 'waits_for_publish', NULL);
    END IF;
  ELSIF e.publish_intent_at IS NOT NULL AND coalesce((p_result->'report'->>'verified')::boolean, false) THEN
    BEGIN
      IF v.seq IS DISTINCT FROM (SELECT max(seq) FROM public.reading_versions WHERE edition_id = e.id AND status <> 'discarded') THEN RAISE EXCEPTION 'not the newest version'; END IF;
      PERFORM public._reading_publish_core(e.id, v.id);
      PERFORM public._reading_event(e.id, v.id, 'auto_published', NULL);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public._reading_event(e.id, v.id, 'auto_publish_blocked', jsonb_build_object('reason', left(SQLERRM, 200)));
    END;
  END IF;
  RETURN jsonb_build_object('versionId', v.id, 'pages', n);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_pending_jobs()
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN (SELECT count(*)::integer FROM public.reading_jobs
    WHERE status = 'queued' OR (status = 'running' AND lease_until < now()));
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
