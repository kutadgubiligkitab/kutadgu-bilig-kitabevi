-- Stage 144 rollback: restores the Stage 141 bodies of reading_admin_publish, reading_runner_complete and _reading_meta and removes the
-- intent/idempotency columns and the new functions. Touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
-- WARNING: a digital-only edition that relied on the derived first-page cover shows no cover afterwards.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')), 'cover', nullif(btrim(coalesce(b.image_url, '')), ''), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')), 'cover', p_edition.cover_url, 'bookId', NULL)
  END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_publish(p_edition_id uuid, p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; perm public.reading_permissions; v_pages integer; v_old uuid; v_action text;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id AND edition_id = e.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found for this edition' USING errcode = 'P0002'; END IF;
  IF v.status <> 'prepared' OR v.verified_at IS NULL OR v.page_count IS NULL THEN
    RAISE EXCEPTION 'Only a completely prepared and verified version can be published' USING errcode = '55006';
  END IF;
  SELECT count(*) INTO v_pages FROM public.reading_pages WHERE version_id = v.id;
  IF v_pages <> v.page_count OR v_pages = 0 THEN RAISE EXCEPTION 'The prepared page list is incomplete' USING errcode = '55006'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id;
  IF NOT FOUND OR perm.confirmed_at IS NULL THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
  IF public._reading_meta(e) IS NULL THEN RAISE EXCEPTION 'The edition has no publishable title (book not approved or title missing)' USING errcode = '55006'; END IF;

  v_old := e.published_version_id;
  IF v_old IS NOT DISTINCT FROM v.id THEN
    v_action := CASE WHEN e.status = 'published' THEN 'publish_noop' ELSE 'unhidden' END;
    UPDATE public.reading_editions SET status = 'published', hidden_at = NULL, published_at = coalesce(published_at, now()), updated_at = now() WHERE id = e.id;
  ELSE
    IF v_old IS NOT NULL THEN
      UPDATE public.reading_versions SET superseded_at = now(), updated_at = now() WHERE id = v_old;
    END IF;
    UPDATE public.reading_versions SET superseded_at = NULL, updated_at = now() WHERE id = v.id;
    v_action := CASE WHEN v_old IS NULL THEN 'published' WHEN e.previous_version_id = v.id THEN 'rolled_back' ELSE 'replaced' END;
    UPDATE public.reading_editions SET status = 'published', published_version_id = v.id, previous_version_id = v_old, published_at = now(), hidden_at = NULL, updated_at = now() WHERE id = e.id;
  END IF;
  PERFORM public._reading_event(e.id, v.id, v_action, jsonb_build_object('from', v_old));
  RETURN public.reading_admin_get(e.id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_runner_complete(p_token text, p_job_id uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; pg jsonb; n integer; i integer := 0; v_prefix text; v_zoom jsonb; v_ids text[] := ARRAY[]::text[];
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  SELECT * INTO j FROM public.reading_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RAISE EXCEPTION 'Job is not running' USING errcode = '55006'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = j.version_id FOR UPDATE;
  IF jsonb_typeof(p_result->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(p_result->'pages') = 0 OR jsonb_array_length(p_result->'pages') > 5000 THEN
    RAISE EXCEPTION 'Result has no usable page list' USING errcode = '22023';
  END IF;
  n := jsonb_array_length(p_result->'pages');
  IF (p_result->>'sourcePages')::integer IS DISTINCT FROM n THEN RAISE EXCEPTION 'Page count does not match the source page count' USING errcode = '22023'; END IF;
  v_prefix := 'reading-pages/' || v.id || '/';
  DELETE FROM public.reading_pages WHERE version_id = v.id;
  FOR pg IN SELECT * FROM jsonb_array_elements(p_result->'pages') LOOP
    i := i + 1;
    IF (pg->>'ord')::integer <> i THEN RAISE EXCEPTION 'Pages must be in source order without gaps (expected %, got %)', i, pg->>'ord' USING errcode = '22023'; END IF;
    IF (pg->>'id') = ANY (v_ids) THEN RAISE EXCEPTION 'Duplicate page identity %', pg->>'id' USING errcode = '22023'; END IF;
    v_ids := v_ids || (pg->>'id');
    IF left(pg#>>'{fit,key}', char_length(v_prefix)) <> v_prefix THEN RAISE EXCEPTION 'Page image key outside the version prefix' USING errcode = '22023'; END IF;
    v_zoom := CASE WHEN jsonb_typeof(pg->'zoom') = 'object' THEN pg->'zoom' ELSE NULL END;
    IF v_zoom IS NOT NULL AND left(v_zoom->>'key', char_length(v_prefix)) <> v_prefix THEN RAISE EXCEPTION 'Zoom image key outside the version prefix' USING errcode = '22023'; END IF;
    INSERT INTO public.reading_pages (version_id, page_id, ord, number, blank, fit_key, fit_width, fit_height, zoom_key, zoom_width, zoom_height, fingerprint, fit_bytes, zoom_bytes)
    VALUES (v.id, pg->>'id', i, i, coalesce((pg->>'blank')::boolean, false), pg#>>'{fit,key}', (pg#>>'{fit,w}')::integer, (pg#>>'{fit,h}')::integer,
            v_zoom->>'key', (v_zoom->>'w')::integer, (v_zoom->>'h')::integer, pg->>'fp', (pg#>>'{fit,bytes}')::integer, (v_zoom->>'bytes')::integer);
  END LOOP;
  UPDATE public.reading_versions SET status = 'prepared', page_count = n, source_page_count = n, source_sha256 = nullif(p_result->>'sourceSha256', ''),
    prep_report = p_result->'report', prep_error = NULL, prepared_at = now(),
    superseded_at = CASE WHEN pages_purged_at IS NOT NULL THEN NULL ELSE superseded_at END,   -- re-preparing a purged version restarts its retention clock
    pages_purged_at = NULL,
    verified_at = CASE WHEN coalesce((p_result->'report'->>'verified')::boolean, false) THEN now() END, updated_at = now() WHERE id = v.id;
  UPDATE public.reading_jobs SET status = 'succeeded', finished_at = now() WHERE id = j.id;
  PERFORM public._reading_event(v.edition_id, v.id, 'prepared', jsonb_build_object('pages', n));
  RETURN jsonb_build_object('versionId', v.id, 'pages', n);
END
$$;

DROP FUNCTION IF EXISTS public.reading_admin_submit(text, bigint, text, text, text, boolean, boolean, uuid);
DROP FUNCTION IF EXISTS public.reading_admin_cancel_publish(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_pending_jobs();
DROP FUNCTION IF EXISTS public.reading_admin_queue();
DROP FUNCTION IF EXISTS public.reading_admin_progress(uuid);
DROP FUNCTION IF EXISTS public._reading_progress_json(uuid);
DROP FUNCTION IF EXISTS public._reading_publish_core(uuid, uuid);
ALTER TABLE public.reading_editions DROP COLUMN IF EXISTS client_key, DROP COLUMN IF EXISTS publish_intent_by, DROP COLUMN IF EXISTS publish_intent_at;
COMMIT;
