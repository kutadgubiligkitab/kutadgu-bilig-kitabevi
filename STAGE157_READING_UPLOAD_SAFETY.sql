-- Stage 157: safe resumable uploads. MANUAL REVIEW/APPLY ONLY. Safe to run again (CREATE OR REPLACE only; no table or data change).
--  * reading_admin_bind_upload (new): ties an uploading version to the chosen file's identity and page choice; it cannot change.
--  * reading_admin_upload_state and _reading_progress_json also return them (staff only).
--  * reading_admin_complete_upload / reading_admin_abort_upload: repeating a call that already happened succeeds.
-- Rollback: STAGE157_READING_UPLOAD_SAFETY_ROLLBACK.sql
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public.reading_admin_set_prep_params(uuid,integer[],integer)') IS NULL OR to_regprocedure('public.reading_admin_show(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Stage 157 requires Stages 141-156';
  END IF;
END $pre$;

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

CREATE OR REPLACE FUNCTION public.reading_admin_complete_upload(p_upload_id uuid, p_actual_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions; v_max integer; v_have integer; v_job uuid;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  -- the reply to an earlier call was lost: saying it again is safe and changes nothing
  IF u.status = 'completed' THEN
    SELECT * INTO v FROM public.reading_versions WHERE id = u.version_id;
    RETURN jsonb_build_object('versionId', v.id, 'status', v.status, 'repeated', true);
  END IF;
  IF u.status <> 'open' THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  v_max := ((u.declared_bytes + u.part_size - 1) / u.part_size)::integer;
  SELECT count(*) INTO v_have FROM public.reading_upload_parts WHERE upload_id = u.id;
  IF v_have <> v_max THEN RAISE EXCEPTION 'Upload is incomplete (% of % parts)', v_have, v_max USING errcode = '55006'; END IF;
  IF p_actual_bytes IS DISTINCT FROM u.declared_bytes THEN RAISE EXCEPTION 'Stored size does not match the declared size' USING errcode = '22023'; END IF;
  UPDATE public.reading_uploads SET status = 'completed', completed_at = now(), updated_at = now() WHERE id = u.id;
  UPDATE public.reading_versions SET status = 'uploaded', updated_at = now() WHERE id = u.version_id RETURNING * INTO v;
  v_job := public._reading_enqueue(v.id);
  PERFORM public._reading_event(v.edition_id, v.id, 'upload_completed', jsonb_build_object('bytes', p_actual_bytes));
  RETURN jsonb_build_object('versionId', v.id, 'jobId', v_job, 'status', 'queued');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_abort_upload(p_upload_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
  IF u.status = 'aborted' THEN
    SELECT * INTO v FROM public.reading_versions WHERE id = u.version_id;
    RETURN jsonb_build_object('r2UploadId', u.r2_upload_id, 'sourceKey', v.source_key);
  END IF;
  IF u.status <> 'open' THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  UPDATE public.reading_uploads SET status = 'aborted', updated_at = now() WHERE id = u.id;
  UPDATE public.reading_versions SET status = 'discarded', updated_at = now() WHERE id = u.version_id RETURNING * INTO v;
  PERFORM public._reading_event(v.edition_id, v.id, 'upload_aborted', NULL);
  RETURN jsonb_build_object('r2UploadId', u.r2_upload_id, 'sourceKey', v.source_key);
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

COMMIT;
