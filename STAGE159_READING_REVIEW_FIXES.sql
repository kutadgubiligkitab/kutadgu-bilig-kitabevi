-- Stage 159: reading upload review fixes. MANUAL REVIEW/APPLY ONLY. Safe to run again. Apply in ONE transaction.
--  * Each upload records which storage it went to; a preparation runner claims only jobs for its own storage.
--  * A manual retry gets a full set of automatic attempts again.
--  * The progress data says whether a failure is permanent and whether the original PDF is still stored.
--  * The runner records that it deleted the original PDF.
--  * The owner may choose the PDF page as cover even when the shop image or a cover link would win.
--  * reading_admin_version_files (service only) lists a prepared version's files, to check them before publishing.
-- No existing row is changed. Rollback: STAGE159_READING_REVIEW_FIXES_ROLLBACK.sql
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public.reading_admin_set_prep_params(uuid,integer[],integer)') IS NULL OR to_regprocedure('public.reading_admin_complete_upload(uuid,bigint)') IS NULL THEN
    RAISE EXCEPTION 'Stage 159 requires Stages 141-157';
  END IF;
END $pre$;

ALTER TABLE public.reading_versions ADD COLUMN IF NOT EXISTS storage text CHECK (storage IN ('production', 'preview'));

-- A runner that names its storage claims only jobs labelled with that storage (the production Worker labels every upload).
-- An older runner that names none, like the preview one, gets every job except production ones.
CREATE OR REPLACE FUNCTION public._reading_storage_match(p_job_storage text, p_runner_storage text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT CASE p_runner_storage
    WHEN 'production' THEN coalesce(p_job_storage = 'production', false)
    WHEN 'preview' THEN coalesce(p_job_storage = 'preview', false)
    ELSE p_job_storage IS DISTINCT FROM 'production'
  END
$$;
REVOKE ALL ON FUNCTION public._reading_storage_match(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Three automatic attempts, counted again from the last manual retry.
CREATE OR REPLACE FUNCTION public._reading_attempts_left(p_version_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT count(*) < 3 FROM public.reading_jobs j
  WHERE j.version_id = p_version_id
    AND j.created_at >= coalesce((SELECT max(ev.created_at) FROM public.reading_events ev WHERE ev.version_id = p_version_id AND ev.action = 'preparation_retried'), '-infinity'::timestamptz)
$$;
REVOKE ALL ON FUNCTION public._reading_attempts_left(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reading_admin_mark_storage(p_upload_id uuid, p_storage text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  IF p_storage IS NULL OR p_storage NOT IN ('production', 'preview') THEN RAISE EXCEPTION 'Unknown storage' USING errcode = '22023'; END IF;
  SELECT vv.* INTO v FROM public.reading_uploads u JOIN public.reading_versions vv ON vv.id = u.version_id WHERE u.id = p_upload_id FOR UPDATE OF vv;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
  IF v.storage IS NOT NULL AND v.storage <> p_storage THEN RAISE EXCEPTION 'This upload belongs to a different storage' USING errcode = '55006'; END IF;
  UPDATE public.reading_versions SET storage = p_storage, updated_at = now() WHERE id = v.id AND storage IS NULL;
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_mark_storage(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_mark_storage(uuid, text) TO authenticated;

-- the runner functions gain an optional storage argument (the old calls still resolve)
DROP FUNCTION IF EXISTS public.reading_runner_claim(text, text);
CREATE OR REPLACE FUNCTION public.reading_runner_claim(p_token text, p_runner text DEFAULT NULL, p_storage text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; v_prev uuid; d record;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  -- A crashed runner leaves a running job with an expired lease: fail that job, then either queue the next attempt (max 3 attempts per
  -- version) or fail the version so an admin sees it and can retry.
  FOR d IN
    WITH dead AS (
      UPDATE public.reading_jobs SET status = 'failed', error = 'Runner stopped responding', retryable = true, finished_at = now()
       WHERE status = 'running' AND lease_until < now() RETURNING version_id, attempt)
    SELECT * FROM dead
  LOOP
    IF public._reading_attempts_left(d.version_id) THEN
      INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (d.version_id, d.attempt + 1, 'queued');
      UPDATE public.reading_versions SET status = 'queued', updated_at = now() WHERE id = d.version_id AND status = 'preparing';
    ELSE
      UPDATE public.reading_versions SET status = 'failed', prep_error = 'The preparation runner stopped responding after 3 attempts', updated_at = now()
       WHERE id = d.version_id AND status = 'preparing';
    END IF;
  END LOOP;
  SELECT q.* INTO j FROM public.reading_jobs q JOIN public.reading_versions qv ON qv.id = q.version_id
    WHERE q.status = 'queued' AND public._reading_storage_match(qv.storage, p_storage)
    ORDER BY q.created_at FOR UPDATE OF q SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.reading_jobs SET status = 'running', runner = left(p_runner, 100), started_at = now(), heartbeat_at = now(), lease_until = now() + interval '15 minutes' WHERE id = j.id;
  UPDATE public.reading_versions SET status = 'preparing', updated_at = now() WHERE id = j.version_id RETURNING * INTO v;
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  -- The newest prepared version supplies the page identities/fingerprints new pages are matched against.
  SELECT id INTO v_prev FROM public.reading_versions WHERE edition_id = e.id AND status = 'prepared' AND id <> v.id ORDER BY seq DESC LIMIT 1;
  RETURN jsonb_build_object(
    'jobId', j.id, 'attempt', j.attempt, 'versionId', v.id, 'editionId', e.id, 'sourceKey', v.source_key, 'sourceBytes', v.source_bytes,
    'params', v.prep_params,
    'previous', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'ord', p.ord, 'fp', p.fingerprint, 'blank', p.blank) ORDER BY p.ord) FROM public.reading_pages p WHERE p.version_id = v_prev), '[]'::jsonb),
    'usedIds', coalesce((SELECT jsonb_agg(DISTINCT p.page_id) FROM public.reading_pages p JOIN public.reading_versions vv ON vv.id = p.version_id WHERE vv.edition_id = e.id), '[]'::jsonb)
  );
END
$$;
DROP FUNCTION IF EXISTS public.reading_runner_pending(text);
CREATE OR REPLACE FUNCTION public.reading_runner_pending(p_token text, p_storage text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  RETURN (SELECT count(*)::integer FROM public.reading_jobs q JOIN public.reading_versions qv ON qv.id = q.version_id
    WHERE (q.status = 'queued' OR (q.status = 'running' AND q.lease_until < now())) AND public._reading_storage_match(qv.storage, p_storage));
END
$$;
CREATE OR REPLACE FUNCTION public.reading_runner_fail(p_token text, p_job_id uuid, p_error text, p_retryable boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; v_retry boolean;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  SELECT * INTO j FROM public.reading_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RAISE EXCEPTION 'Job is not running' USING errcode = '55006'; END IF;
  v_retry := coalesce(p_retryable, false) AND public._reading_attempts_left(j.version_id);
  UPDATE public.reading_jobs SET status = 'failed', error = left(p_error, 2000), retryable = coalesce(p_retryable, false), finished_at = now() WHERE id = j.id;
  -- Partial output never becomes visible: pages are only written by reading_runner_complete.
  DELETE FROM public.reading_pages WHERE version_id = j.version_id;
  IF v_retry THEN
    INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (j.version_id, j.attempt + 1, 'queued');
    UPDATE public.reading_versions SET status = 'queued', prep_error = left(p_error, 2000), updated_at = now() WHERE id = j.version_id;
  ELSE
    UPDATE public.reading_versions SET status = 'failed', prep_error = left(p_error, 2000), updated_at = now() WHERE id = j.version_id RETURNING * INTO v;
    PERFORM public._reading_event(v.edition_id, v.id, 'preparation_failed', jsonb_build_object('error', left(p_error, 500)));
  END IF;
END
$$;
CREATE OR REPLACE FUNCTION public.reading_runner_source_deleted(p_token text, p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  UPDATE public.reading_versions vv SET source_purged_at = now(), updated_at = now()
    FROM public.reading_jobs q
    WHERE q.id = p_job_id AND q.status = 'succeeded' AND vv.id = q.version_id AND vv.status = 'prepared' AND vv.source_purged_at IS NULL
    RETURNING vv.* INTO v;
  IF FOUND THEN PERFORM public._reading_event(v.edition_id, v.id, 'source_deleted', NULL); END IF;
END
$$;
REVOKE ALL ON FUNCTION public.reading_runner_claim(text, text, text), public.reading_runner_pending(text, text), public.reading_runner_source_deleted(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_runner_claim(text, text, text), public.reading_runner_pending(text, text), public.reading_runner_source_deleted(text, uuid) TO anon, authenticated;

-- the page choice now also says whether the PDF page must win over the shop image or a cover link
DROP FUNCTION IF EXISTS public.reading_admin_bind_upload(uuid, text, integer[], integer);
CREATE OR REPLACE FUNCTION public.reading_admin_bind_upload(p_version_id uuid, p_file_id text, p_exclude integer[], p_cover_page integer, p_own_cover boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; ex jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  IF p_file_id IS NULL OR p_file_id !~ '^s1-[0-9]{1,12}-[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid file identity' USING errcode = '22023'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  IF v.status <> 'uploading' THEN RAISE EXCEPTION 'Pages can be chosen only while the PDF is uploading' USING errcode = '55006'; END IF;
  IF split_part(p_file_id, '-', 2)::bigint <> v.source_bytes THEN RAISE EXCEPTION 'Invalid file identity' USING errcode = '22023'; END IF;
  -- once bound, an upload keeps its file and page choice: a resume must be for the very same thing
  IF v.prep_params ? 'fileId' THEN
    IF v.prep_params->>'fileId' <> p_file_id THEN RAISE EXCEPTION 'This upload belongs to a different file' USING errcode = '55006'; END IF;
    SELECT coalesce(jsonb_agg(x.n ORDER BY x.n), '[]'::jsonb) INTO ex FROM (SELECT DISTINCT n FROM unnest(coalesce(p_exclude, '{}'::integer[])) AS n WHERE n IS NOT NULL) x;
    IF coalesce(v.prep_params->'excludePages', '[]'::jsonb) <> ex OR (v.prep_params->>'coverPage')::integer IS DISTINCT FROM p_cover_page
       OR coalesce((v.prep_params->>'useOwnCover')::boolean, false) <> coalesce(p_own_cover, false) THEN
      RAISE EXCEPTION 'The page choice of an unfinished upload cannot change' USING errcode = '55006';
    END IF;
    RETURN jsonb_build_object('versionId', v.id, 'bound', true, 'repeated', true);
  END IF;
  PERFORM public.reading_admin_set_prep_params(p_version_id, p_exclude, p_cover_page);
  UPDATE public.reading_versions SET prep_params = (prep_params - 'useOwnCover') || jsonb_build_object('fileId', p_file_id)
    || CASE WHEN coalesce(p_own_cover, false) THEN '{"useOwnCover": true}'::jsonb ELSE '{}'::jsonb END, updated_at = now() WHERE id = v.id;
  RETURN jsonb_build_object('versionId', v.id, 'bound', true);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        -- the shop image wins; then the generated cover; then (as for digital editions) the first page of the PUBLISHED version
        'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                          nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition),
                          (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                           FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                           WHERE v.id = p_edition.published_version_id)), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                        p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId', NULL)
  END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_upload_state(p_upload_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = u.version_id;
  RETURN jsonb_build_object('uploadId', u.id, 'versionId', u.version_id, 'status', u.status, 'versionStatus', v.status, 'r2UploadId', u.r2_upload_id,
    'sourceKey', v.source_key, 'declaredBytes', u.declared_bytes, 'partSize', u.part_size,
    'fileId', v.prep_params->>'fileId', 'excludePages', coalesce(v.prep_params->'excludePages', '[]'::jsonb), 'coverPage', v.prep_params->'coverPage', 'ownCover', coalesce((v.prep_params->>'useOwnCover')::boolean, false),
    'parts', coalesce((SELECT jsonb_agg(jsonb_build_object('partNumber', p.part_number, 'etag', p.etag, 'bytes', p.bytes) ORDER BY p.part_number) FROM public.reading_upload_parts p WHERE p.upload_id = u.id), '[]'::jsonb));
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
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id,
                  'fileId', v.prep_params->>'fileId', 'excludePages', coalesce(v.prep_params->'excludePages', '[]'::jsonb), 'coverPage', v.prep_params->'coverPage',
                  'ownCover', coalesce((v.prep_params->>'useOwnCover')::boolean, false), 'sourceKept', v.source_purged_at IS NULL,
                  'retryable', CASE WHEN v.status = 'failed' THEN (SELECT q.retryable FROM public.reading_jobs q WHERE q.version_id = v.id ORDER BY q.attempt DESC, q.created_at DESC LIMIT 1) END)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

-- service only: every file a prepared version needs, so the Worker can check them before a replacement is published
CREATE OR REPLACE FUNCTION public.reading_admin_version_files(p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; prefix text; keys text[];
BEGIN
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id;
  IF NOT FOUND OR v.status <> 'prepared' THEN RAISE EXCEPTION 'Only a prepared version can be published' USING errcode = '55006'; END IF;
  prefix := 'reading-pages/' || v.id || '/';
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO keys FROM (
    SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
    UNION SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL
    UNION SELECT v.cover_key WHERE v.cover_key IS NOT NULL
  ) x;
  RETURN jsonb_build_object('editionId', v.edition_id, 'versionId', v.id, 'prefix', prefix, 'keys', to_jsonb(keys));
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_version_files(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_version_files(uuid) TO service_role;

COMMIT;
