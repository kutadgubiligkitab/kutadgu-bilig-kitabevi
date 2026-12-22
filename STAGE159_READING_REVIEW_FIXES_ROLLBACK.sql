-- Rollback of Stage 159. Restores the previous functions and drops the new ones and the storage column.
BEGIN;
SET LOCAL lock_timeout = '2s';
DROP FUNCTION IF EXISTS public.reading_admin_version_files(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_mark_storage(uuid, text);
DROP FUNCTION IF EXISTS public.reading_runner_source_deleted(text, uuid);
DROP FUNCTION IF EXISTS public.reading_runner_claim(text, text, text);
DROP FUNCTION IF EXISTS public.reading_runner_pending(text, text);
DROP FUNCTION IF EXISTS public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean);
CREATE OR REPLACE FUNCTION public.reading_runner_claim(p_token text, p_runner text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; v_prev uuid; d record;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  FOR d IN
    WITH dead AS (
      UPDATE public.reading_jobs SET status = 'failed', error = 'Runner stopped responding', retryable = true, finished_at = now()
       WHERE status = 'running' AND lease_until < now() RETURNING version_id, attempt)
    SELECT * FROM dead
  LOOP
    IF d.attempt < 3 THEN
      INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (d.version_id, d.attempt + 1, 'queued');
      UPDATE public.reading_versions SET status = 'queued', updated_at = now() WHERE id = d.version_id AND status = 'preparing';
    ELSE
      UPDATE public.reading_versions SET status = 'failed', prep_error = 'The preparation runner stopped responding after 3 attempts', updated_at = now()
       WHERE id = d.version_id AND status = 'preparing';
    END IF;
  END LOOP;
  SELECT * INTO j FROM public.reading_jobs WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.reading_jobs SET status = 'running', runner = left(p_runner, 100), started_at = now(), heartbeat_at = now(), lease_until = now() + interval '15 minutes' WHERE id = j.id;
  UPDATE public.reading_versions SET status = 'preparing', updated_at = now() WHERE id = j.version_id RETURNING * INTO v;
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  SELECT id INTO v_prev FROM public.reading_versions WHERE edition_id = e.id AND status = 'prepared' AND id <> v.id ORDER BY seq DESC LIMIT 1;
  RETURN jsonb_build_object(
    'jobId', j.id, 'attempt', j.attempt, 'versionId', v.id, 'editionId', e.id, 'sourceKey', v.source_key, 'sourceBytes', v.source_bytes,
    'params', v.prep_params,
    'previous', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'ord', p.ord, 'fp', p.fingerprint, 'blank', p.blank) ORDER BY p.ord) FROM public.reading_pages p WHERE p.version_id = v_prev), '[]'::jsonb),
    'usedIds', coalesce((SELECT jsonb_agg(DISTINCT p.page_id) FROM public.reading_pages p JOIN public.reading_versions vv ON vv.id = p.version_id WHERE vv.edition_id = e.id), '[]'::jsonb)
  );
END
$$;
CREATE OR REPLACE FUNCTION public.reading_runner_pending(p_token text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  RETURN (SELECT count(*)::integer FROM public.reading_jobs WHERE status = 'queued' OR (status = 'running' AND lease_until < now()));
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
  v_retry := coalesce(p_retryable, false) AND j.attempt < 3;
  UPDATE public.reading_jobs SET status = 'failed', error = left(p_error, 2000), retryable = coalesce(p_retryable, false), finished_at = now() WHERE id = j.id;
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
REVOKE ALL ON FUNCTION public.reading_runner_claim(text, text), public.reading_runner_pending(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_runner_claim(text, text), public.reading_runner_pending(text) TO anon, authenticated;
CREATE OR REPLACE FUNCTION public.reading_admin_bind_upload(p_version_id uuid, p_file_id text, p_exclude integer[], p_cover_page integer)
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
    IF coalesce(v.prep_params->'excludePages', '[]'::jsonb) <> ex OR (v.prep_params->>'coverPage')::integer IS DISTINCT FROM p_cover_page THEN
      RAISE EXCEPTION 'The page choice of an unfinished upload cannot change' USING errcode = '55006';
    END IF;
    RETURN jsonb_build_object('versionId', v.id, 'bound', true, 'repeated', true);
  END IF;
  PERFORM public.reading_admin_set_prep_params(p_version_id, p_exclude, p_cover_page);
  UPDATE public.reading_versions SET prep_params = prep_params || jsonb_build_object('fileId', p_file_id), updated_at = now() WHERE id = v.id;
  RETURN jsonb_build_object('versionId', v.id, 'bound', true);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer) TO authenticated;
CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        -- the shop image wins; then the generated cover; then (as for digital editions) the first page of the PUBLISHED version
        'cover', coalesce(nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition),
                          (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                           FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                           WHERE v.id = p_edition.published_version_id)), 'bookId', b.id)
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
    'fileId', v.prep_params->>'fileId', 'excludePages', coalesce(v.prep_params->'excludePages', '[]'::jsonb), 'coverPage', v.prep_params->'coverPage',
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
                  'fileId', v.prep_params->>'fileId', 'excludePages', coalesce(v.prep_params->'excludePages', '[]'::jsonb), 'coverPage', v.prep_params->'coverPage')
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;
DROP FUNCTION IF EXISTS public._reading_storage_match(text, text);
DROP FUNCTION IF EXISTS public._reading_attempts_left(uuid);
ALTER TABLE public.reading_versions DROP COLUMN IF EXISTS storage;
COMMIT;
