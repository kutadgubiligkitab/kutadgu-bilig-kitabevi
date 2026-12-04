-- Stage 144: one-submit reading flow. ADDITIVE on top of Stages 141-143; touches only reading_* objects. MANUAL REVIEW/APPLY ONLY.
--  * reading_editions.publish_intent_at/_by: the admin's intent to publish once preparation is verified (persisted server side, so it survives
--    closing the browser). reading_editions.client_key: idempotency key, so a retried submit never creates a second edition.
--  * reading_admin_submit(): AAL2 admin; finds/creates the edition (linked book or digital-only), records the rights confirmation
--    (confirming admin + time; holder/basis/evidence are never invented), sets the intent. Optionally publishes an already prepared version.
--  * reading_runner_complete(): after a verified preparation, publishes the newest version when the intent is set (any refusal leaves it unpublished).
--  * reading_admin_cancel_publish(), reading_admin_progress(), reading_admin_queue(), reading_admin_pending_jobs(): status / cancel / dispatch check.
--  * _reading_meta(): a digital-only edition without a cover uses the first page of its published version as cover.
--  * reading_admin_publish() now delegates to _reading_publish_core() (same checks, no behaviour change).
-- Audience is NOT touched: new editions stay 'preview' and nothing here can make an edition public.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public.reading_admin_publish_confirmed(uuid,uuid,boolean,text,text,text)') IS NULL THEN RAISE EXCEPTION 'Stage 144 requires Stage 143'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='reading_editions' AND column_name='publish_intent_at') THEN RAISE EXCEPTION 'Stage 144 is already applied'; END IF;
END $pre$;

ALTER TABLE public.reading_editions
  ADD COLUMN publish_intent_at timestamptz,
  ADD COLUMN publish_intent_by uuid,
  ADD COLUMN client_key text UNIQUE CHECK (client_key IS NULL OR char_length(client_key) BETWEEN 8 AND 64);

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

CREATE FUNCTION public._reading_publish_core(p_edition_id uuid, p_version_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; perm public.reading_permissions; v_pages integer; v_old uuid; v_action text;
BEGIN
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
  UPDATE public.reading_editions SET publish_intent_at = NULL, publish_intent_by = NULL WHERE id = e.id AND publish_intent_at IS NOT NULL;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_publish(p_edition_id uuid, p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  PERFORM public._reading_publish_core(p_edition_id, p_version_id);
  RETURN public.reading_admin_get(p_edition_id);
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

CREATE FUNCTION public._reading_progress_json(p_edition_id uuid)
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
    'version', (SELECT jsonb_build_object('id', v.id, 'version', v.version, 'seq', v.seq, 'status', v.status, 'pageCount', v.page_count,
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

CREATE FUNCTION public.reading_admin_progress(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE r jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  r := public._reading_progress_json(p_edition_id);
  IF r IS NULL THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  RETURN r;
END
$$;

-- Work in progress and unfinished editions, plus the three most recently published, newest first.
CREATE FUNCTION public.reading_admin_queue()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(public._reading_progress_json(x.id) ORDER BY x.sort_at DESC) FROM (
    SELECT id, sort_at FROM (
      SELECT e.id, e.updated_at AS sort_at FROM public.reading_editions e
      WHERE e.publish_intent_at IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded'
                    AND v.seq = (SELECT max(seq) FROM public.reading_versions WHERE edition_id = e.id AND status <> 'discarded')
                    AND v.id IS DISTINCT FROM e.published_version_id)
      UNION
      (SELECT e.id, e.updated_at FROM public.reading_editions e WHERE e.status = 'published' ORDER BY e.published_at DESC NULLS LAST LIMIT 3)) u
    ORDER BY sort_at DESC LIMIT 30) x), '[]'::jsonb);
END
$$;

CREATE FUNCTION public.reading_admin_pending_jobs()
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN (SELECT count(*)::integer FROM public.reading_jobs WHERE status = 'queued');
END
$$;

CREATE FUNCTION public.reading_admin_cancel_publish(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  PERFORM 1 FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  UPDATE public.reading_editions SET publish_intent_at = NULL, publish_intent_by = NULL, updated_at = now() WHERE id = p_edition_id AND publish_intent_at IS NOT NULL;
  PERFORM public._reading_event(p_edition_id, NULL, 'publish_cancelled', NULL);
  RETURN public._reading_progress_json(p_edition_id);
END
$$;

-- p_publish_ready = true: also publish the newest prepared+verified version right now (finishing a version that was prepared earlier,
-- without uploading or preparing it again). false: only record the intent; publication happens when a verified preparation completes.
CREATE FUNCTION public.reading_admin_submit(
  p_client_key text, p_book_id bigint, p_title text, p_author text, p_cover_url text, p_confirm boolean, p_publish_ready boolean DEFAULT false, p_edition_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; k text; b record; e public.reading_editions; perm public.reading_permissions; v public.reading_versions;
BEGIN
  actor := public._reading_require_admin();
  k := nullif(btrim(coalesce(p_client_key, '')), '');
  IF p_edition_id IS NULL AND (k IS NULL OR char_length(k) < 8 OR char_length(k) > 64) THEN RAISE EXCEPTION 'A client key of 8-64 characters is required' USING errcode = '22023'; END IF;
  IF p_edition_id IS NOT NULL THEN
    -- finish an edition that already exists (e.g. one prepared earlier): nothing is created
    SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  ELSIF p_book_id IS NOT NULL THEN
    SELECT id, submission_status INTO b FROM public.books WHERE id = p_book_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
    IF b.submission_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Only an approved book can get a reading edition' USING errcode = '22023'; END IF;
    INSERT INTO public.reading_editions (edition_key, kind, book_id, created_by) VALUES ('bk-' || p_book_id, 'book', p_book_id, actor) ON CONFLICT (book_id) DO NOTHING;
    SELECT * INTO e FROM public.reading_editions WHERE book_id = p_book_id FOR UPDATE;
  ELSE
    IF nullif(btrim(coalesce(p_title, '')), '') IS NULL THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
    INSERT INTO public.reading_editions (edition_key, kind, title, author, cover_url, created_by, client_key)
    VALUES ('dg-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10), 'digital', btrim(p_title), nullif(btrim(coalesce(p_author, '')), ''), nullif(btrim(coalesce(p_cover_url, '')), ''), actor, k)
    ON CONFLICT (client_key) DO NOTHING;
    SELECT * INTO e FROM public.reading_editions WHERE client_key = k FOR UPDATE;
  END IF;
  IF e.id IS NULL THEN RAISE EXCEPTION 'Reading edition could not be prepared' USING errcode = '55006'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_events WHERE edition_id = e.id AND action = 'edition_created') THEN
    PERFORM public._reading_event(e.id, NULL, 'edition_created', jsonb_build_object('kind', e.kind, 'via', 'submit'));
  END IF;

  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id FOR UPDATE;
  IF NOT FOUND OR perm.confirmed_at IS NULL THEN
    IF NOT coalesce(p_confirm, false) THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
    INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at, updated_at) VALUES (e.id, actor, now(), now())
    ON CONFLICT (edition_id) DO UPDATE SET confirmed_by = actor, confirmed_at = now(), updated_at = now();
    PERFORM public._reading_event(e.id, NULL, 'permission_confirmed', jsonb_build_object('via', 'submit'));
  END IF;

  UPDATE public.reading_editions SET publish_intent_at = coalesce(publish_intent_at, now()), publish_intent_by = coalesce(publish_intent_by, actor), updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'publish_intent', NULL);
  IF coalesce(p_publish_ready, false) THEN
    SELECT * INTO v FROM public.reading_versions WHERE edition_id = e.id AND status <> 'discarded' ORDER BY seq DESC LIMIT 1;
    IF FOUND AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND v.id IS DISTINCT FROM e.published_version_id THEN
      PERFORM public._reading_publish_core(e.id, v.id);
    END IF;
  END IF;
  RETURN public._reading_progress_json(e.id);
END
$$;

REVOKE ALL ON FUNCTION public._reading_publish_core(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._reading_progress_json(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_progress(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_queue() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_pending_jobs() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_cancel_publish(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_submit(text, bigint, text, text, text, boolean, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_progress(uuid), public.reading_admin_queue(), public.reading_admin_pending_jobs(), public.reading_admin_cancel_publish(uuid),
  public.reading_admin_submit(text, bigint, text, text, text, boolean, boolean, uuid) TO authenticated;
-- Replaced functions keep their existing grants.

COMMIT;
