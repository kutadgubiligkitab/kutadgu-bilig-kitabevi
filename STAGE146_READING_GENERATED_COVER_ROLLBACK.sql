-- Stage 146 rollback: restores the Stage 144 bodies of _reading_meta and reading_runner_complete, the Stage 141/142 bodies of
-- reading_public_asset and reading_preview_asset, removes _reading_generated_cover and the cover_key column.
-- WARNING: editions that now show a generated cover lose it (they fall back to their explicit cover or, digital only, to page 1).
-- MANUAL REVIEW/APPLY ONLY.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'public'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_asset(p_key text, p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'preview' AND public._reading_preview_ok(p_key)
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')), 'cover', nullif(btrim(coalesce(b.image_url, '')), ''), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')),
      -- an explicit cover wins; otherwise the first page of the PUBLISHED version is the cover (served by the same asset route)
      'cover', coalesce(p_edition.cover_url, (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                                              FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                                              WHERE v.id = p_edition.published_version_id)), 'bookId', NULL)
  END
$$;

CREATE OR REPLACE FUNCTION public.reading_runner_complete(p_token text, p_job_id uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; pg jsonb; n integer; i integer := 0; v_prefix text; v_zoom jsonb; v_ids text[] := ARRAY[]::text[];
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
  -- Publication intent (set by reading_admin_submit): publish the newest version once it is verified. Any refusal keeps it unpublished.
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  IF e.publish_intent_at IS NOT NULL AND coalesce((p_result->'report'->>'verified')::boolean, false) THEN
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

-- Stage 141 retention bodies (they do not know cover_key). Restored before the column is dropped.
CREATE OR REPLACE FUNCTION public.reading_runner_retention_snapshot(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  RETURN jsonb_build_object('now', now(), 'versions', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', v.id, 'editionId', v.edition_id, 'seq', v.seq, 'status', v.status, 'editionStatus', e.status,
      'createdAt', v.created_at, 'updatedAt', v.updated_at, 'preparedAt', v.prepared_at, 'supersededAt', v.superseded_at,
      'sourceKey', v.source_key, 'sourceBytes', v.source_bytes, 'sourcePurgedAt', v.source_purged_at, 'pagesPurgedAt', v.pages_purged_at,
      'isPublished', e.published_version_id = v.id, 'isPrevious', e.previous_version_id = v.id,
      'activeJob', EXISTS (SELECT 1 FROM public.reading_jobs j WHERE j.version_id = v.id AND j.status IN ('queued', 'running')),
      'pageBytes', coalesce((SELECT sum(coalesce(p.fit_bytes, 0) + coalesce(p.zoom_bytes, 0)) FROM public.reading_pages p WHERE p.version_id = v.id), 0),
      'keys', coalesce((SELECT jsonb_agg(k) FROM (
                 SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
                 UNION ALL SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL) x), '[]'::jsonb)
    ) ORDER BY v.edition_id, v.seq)
    FROM public.reading_versions v JOIN public.reading_editions e ON e.id = v.edition_id), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_runner_retention_purge(p_token text, p_version_id uuid, p_kind text, p_min_age interval DEFAULT interval '24 hours')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; v_keys text[]; v_floor interval := greatest(coalesce(p_min_age, interval '24 hours'), interval '24 hours');
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('pages', 'source') THEN RAISE EXCEPTION 'Unknown purge kind' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = (SELECT edition_id FROM public.reading_versions WHERE id = p_version_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF e.published_version_id = v.id OR e.previous_version_id = v.id THEN RAISE EXCEPTION 'Protected: published or rollback version' USING errcode = '55006'; END IF;
  IF v.status IN ('uploading', 'uploaded', 'queued', 'preparing')
     OR EXISTS (SELECT 1 FROM public.reading_jobs j WHERE j.version_id = v.id AND j.status IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'Protected: upload or preparation in progress' USING errcode = '55006';
  END IF;
  -- Repeating a purge that already happened is harmless, so it is answered before the age check (the first purge refreshed updated_at).
  IF p_kind = 'pages' AND v.status = 'purged' THEN RETURN jsonb_build_object('versionId', v.id, 'kind', 'pages', 'keys', '[]'::jsonb, 'already', true); END IF;
  IF p_kind = 'source' AND v.source_purged_at IS NOT NULL THEN RETURN jsonb_build_object('versionId', v.id, 'kind', 'source', 'sourceKey', NULL, 'already', true); END IF;
  IF greatest(v.updated_at, coalesce(v.superseded_at, v.updated_at)) > now() - v_floor THEN
    RAISE EXCEPTION 'Protected: within the delivery grace period' USING errcode = '55006';
  END IF;
  IF p_kind = 'pages' THEN
    IF v.status <> 'prepared' THEN RAISE EXCEPTION 'Only a prepared version has page images to purge' USING errcode = '55006'; END IF;
    SELECT coalesce(array_agg(DISTINCT k), ARRAY[]::text[]) INTO v_keys FROM (
      SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
      UNION SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL) x
     WHERE k NOT IN (SELECT o.fit_key FROM public.reading_pages o WHERE o.version_id <> v.id
                     UNION SELECT o.zoom_key FROM public.reading_pages o WHERE o.version_id <> v.id AND o.zoom_key IS NOT NULL);
    DELETE FROM public.reading_pages WHERE version_id = v.id;
    UPDATE public.reading_versions SET status = 'purged', pages_purged_at = now() WHERE id = v.id;   -- updated_at is left alone: it is the age basis of the next purge
    PERFORM public._reading_event(v.edition_id, v.id, 'pages_purged', jsonb_build_object('objects', coalesce(array_length(v_keys, 1), 0)));
    RETURN jsonb_build_object('versionId', v.id, 'kind', 'pages', 'keys', to_jsonb(v_keys));
  END IF;
  UPDATE public.reading_versions SET source_purged_at = now() WHERE id = v.id;
  PERFORM public._reading_event(v.edition_id, v.id, 'source_purged', NULL);
  RETURN jsonb_build_object('versionId', v.id, 'kind', 'source', 'sourceKey', v.source_key);
END
$$;


DROP FUNCTION IF EXISTS public._reading_generated_cover(public.reading_editions);
ALTER TABLE public.reading_versions DROP COLUMN IF EXISTS cover_key;

COMMIT;
