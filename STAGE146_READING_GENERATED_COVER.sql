-- Stage 146: generated cover for reading editions. ADDITIVE on top of Stages 141-145; touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
--  * reading_versions.cover_key: the small cover image that preparation makes from page 1 (or the first non-blank page). Stored under the
--    version's own prefix (reading-pages/<version id>/...), like the page images. NULL when the document has no readable page.
--  * reading_runner_complete(): stores ONLY the cover key the runner reports, and only under this version's prefix.
--  * _reading_meta(): an edition's cover is, in order: its explicit cover (book image / digital cover_url), the generated cover of the
--    published version, and (digital editions only, as before) the first page of the published version. A missing cover stays NULL.
--  * reading_public_asset() / reading_preview_asset(): a new variant 'cover' reads cover_key of the same gated versions as the page images.
--  * Nothing here changes audience, publication or visibility. Existing versions have cover_key NULL until they are prepared again.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public._reading_publish_core(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Stage 146 requires Stage 144'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='reading_versions' AND column_name='cover_key') THEN RAISE EXCEPTION 'Stage 146 is already applied'; END IF;
END $pre$;

ALTER TABLE public.reading_versions
  ADD COLUMN cover_key text CHECK (cover_key IS NULL OR (char_length(cover_key) <= 512 AND cover_key LIKE 'reading-pages/%'));

CREATE FUNCTION public._reading_generated_cover(p_edition public.reading_editions)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/cover/cover.webp'
  FROM public.reading_versions v
  WHERE v.id = p_edition.published_version_id AND v.cover_key IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        'cover', coalesce(nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition)), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId', NULL)
  END
$$;

CREATE OR REPLACE FUNCTION public.reading_runner_complete(p_token text, p_job_id uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; pg jsonb; n integer; i integer := 0; v_prefix text; v_zoom jsonb; v_ids text[] := ARRAY[]::text[]; v_cover text;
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
    prep_report = p_result->'report', prep_error = NULL, prepared_at = now(), cover_key = v_cover,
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

CREATE OR REPLACE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN p_variant = 'cover' THEN v.cover_key ELSE CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  LEFT JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id AND p_variant <> 'cover'
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'public'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
    AND ((p_variant = 'cover' AND v.cover_key IS NOT NULL) OR (p_variant <> 'cover' AND p.page_id IS NOT NULL))
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_asset(p_key text, p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN p_variant = 'cover' THEN v.cover_key ELSE CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  LEFT JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id AND p_variant <> 'cover'
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.audience = 'preview' AND public._reading_preview_ok(p_key)
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
    AND ((p_variant = 'cover' AND v.cover_key IS NOT NULL) OR (p_variant <> 'cover' AND p.page_id IS NOT NULL))
$$;

COMMIT;
