-- Stage 156: uploading never changes what customers see; publishing names the exact version. MANUAL REVIEW/APPLY ONLY.
-- Safe to run again (CREATE OR REPLACE only; no table or data change).
--  * reading_runner_complete: only a preview edition is published internally. A public book (visible or hidden) keeps its
--    current version until staff publish the new one.
--  * reading_admin_submit: no publication intent and no publish_ready for a public book.
--  * reading_admin_show: restores a hidden book to the version it was showing, and does nothing else.
--  * reading_publish_begin: for a preview edition, moves to exactly the version staff previewed before the publish job starts.
--  * _reading_publish_core: refuses while a publish or delete holds the edition.
--  * _reading_progress_json: also returns publishedVersionId (staff only).
-- Rollback: STAGE156_READING_HIDDEN_UNTIL_PUBLISHED_ROLLBACK.sql
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regclass('public.reading_edition_leases') IS NULL OR to_regprocedure('public.reading_admin_show(uuid,boolean)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reading_editions' AND column_name = 'locked') THEN
    RAISE EXCEPTION 'Stage 156 requires Stages 141-150';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public._reading_publish_core(p_edition_id uuid, p_version_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; perm public.reading_permissions; v_pages integer; v_old uuid; v_action text;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id AND edition_id = e.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found for this edition' USING errcode = 'P0002'; END IF;
  -- one publish or delete at a time: nothing may move the published version while a publish job holds the edition
  IF EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE edition_id = e.id AND until > now()) THEN
    RAISE EXCEPTION 'Another publish or delete is running for this edition' USING errcode = '55P03';
  END IF;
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

CREATE OR REPLACE FUNCTION public.reading_admin_submit(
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

  -- A public book never gets an intent: uploading must not change what customers see (publishing is a separate press).
  IF e.audience = 'public' THEN
    UPDATE public.reading_editions SET publish_intent_at = NULL, publish_intent_by = NULL, updated_at = now() WHERE id = e.id;
  ELSE
    UPDATE public.reading_editions SET publish_intent_at = coalesce(publish_intent_at, now()), publish_intent_by = coalesce(publish_intent_by, actor), updated_at = now() WHERE id = e.id;
    PERFORM public._reading_event(e.id, NULL, 'publish_intent', NULL);
  END IF;
  IF coalesce(p_publish_ready, false) AND e.audience <> 'public' THEN
    SELECT * INTO v FROM public.reading_versions WHERE edition_id = e.id AND status <> 'discarded' ORDER BY seq DESC LIMIT 1;
    IF FOUND AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND v.id IS DISTINCT FROM e.published_version_id THEN
      PERFORM public._reading_publish_core(e.id, v.id);
    END IF;
  END IF;
  RETURN public._reading_progress_json(e.id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_show(p_edition_id uuid, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; e public.reading_editions; perm public.reading_permissions; v public.reading_versions;
BEGIN
  actor := public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  -- Restore only: a hidden edition returns to the version it was showing. A new version is published with
  -- reading_admin_publish (or the publish job), never from here.
  IF e.status <> 'hidden' OR e.published_version_id IS NULL THEN
    RAISE EXCEPTION 'Only a hidden book can be restored' USING errcode = '55006';
  END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'This edition has no uploaded PDF yet' USING errcode = '55006'; END IF;
  IF v.status <> 'prepared' OR v.verified_at IS NULL THEN RAISE EXCEPTION 'Only a completely prepared and verified version can be shown' USING errcode = '55006'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id FOR UPDATE;
  IF NOT FOUND OR perm.confirmed_at IS NULL THEN
    IF NOT coalesce(p_confirm, false) THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
    INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at, updated_at) VALUES (e.id, actor, now(), now())
    ON CONFLICT (edition_id) DO UPDATE SET confirmed_by = actor, confirmed_at = now(), updated_at = now();
    PERFORM public._reading_event(e.id, NULL, 'permission_confirmed', jsonb_build_object('via', 'show'));
  END IF;
  PERFORM public._reading_publish_core(e.id, v.id);
  RETURN public._reading_progress_json(e.id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_publish_begin(p_edition_id uuid, p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; j public.reading_publish_jobs; t uuid;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  -- A preview edition is moved to exactly the previewed version here. Customers cannot see a preview edition, so the one
  -- change they can see stays reading_publish_mark_public.
  IF e.audience = 'preview' AND p_expected_version_id IS NOT NULL
     AND (e.status <> 'published' OR e.published_version_id IS DISTINCT FROM p_expected_version_id) THEN
    PERFORM public._reading_publish_core(e.id, p_expected_version_id);
    SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  END IF;
  IF e.status <> 'published' THEN RAISE EXCEPTION 'Publish the edition before making it public' USING errcode = '55006'; END IF;
  IF e.published_version_id IS DISTINCT FROM p_expected_version_id THEN RAISE EXCEPTION 'The published version changed' USING errcode = '55006'; END IF;
  t := public._reading_lease_take(e.id);
  SELECT * INTO j FROM public.reading_publish_jobs
    WHERE edition_id = e.id AND version_id = p_expected_version_id AND state IN ('copying', 'verified', 'public', 'cleanup_pending', 'failed')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.reading_publish_jobs (edition_id, version_id, state)
      VALUES (e.id, p_expected_version_id, CASE WHEN e.audience = 'public' THEN 'public' ELSE 'copying' END)
      RETURNING * INTO j;
  ELSIF j.state = 'failed' THEN
    UPDATE public.reading_publish_jobs SET state = 'copying', detail = NULL, updated_at = now() WHERE id = j.id RETURNING * INTO j;
  END IF;
  RETURN jsonb_build_object('jobId', j.id, 'state', j.state, 'inventory', j.inventory, 'leaseToken', t,
                            'editionKey', e.edition_key, 'audience', e.audience, 'versionId', e.published_version_id);
END
$$;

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
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

COMMIT;
