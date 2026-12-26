-- Stage 190: the page marked as the cover of a reading book is only the cover, not a reading page. Function changes only: no
-- table, row, reading book, store book, price, order, payment or member data is touched.
--
--   1. reading_admin_bind_upload also takes p_cover_only (default false) and keeps it with the upload as prep_params.coverOnly.
--      The preparation runner then leaves that PDF page out of the reading pages. An unfinished upload cannot change it.
--   2. reading_admin_upload_state and _reading_progress_json return coverOnly, so a resume or a repeated upload knows it.
--
-- Built on the live definitions of 2026-12-26 (Stage 167, with createdAt from Stage 179). None of the three functions is one of
-- those changed by the live migration stage189_reading_reader_wording, whose file is in the app repository.
-- Books already prepared or published, and uploads made without the flag, keep their pages exactly as they are.
-- An admin page from before this change keeps working: it does not send p_cover_only, which then is false.
-- Apply it BEFORE the website release that sends p_cover_only. Safe to run again.
-- Rollback: STAGE190_READING_COVER_ONLY_ROLLBACK.sql (roll the website back first).

BEGIN;

-- Stops, changing nothing, when one of the three functions is no longer the version this change was built on.
DO $guard$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.proname, p.prosrc FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('_reading_progress_json', 'reading_admin_bind_upload', 'reading_admin_upload_state') LOOP
    IF position('coverOnly' IN f.prosrc) = 0 AND md5(regexp_replace(f.prosrc, E'\n[ \t]*--[^\n]*', '', 'g')) NOT IN
       ('57a0971f41e6eb11c5d7988f409abdf8', '4dd0e421aa5d3cd7b1d7c09736155328', '6668820ae8adc8f63e1f57a0c44cb1b3') THEN
      RAISE EXCEPTION 'Stage 190: % is not the version this change was built on', f.proname;
    END IF;
  END LOOP;
END $guard$;

DROP FUNCTION IF EXISTS public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean);
CREATE OR REPLACE FUNCTION public.reading_admin_bind_upload(p_version_id uuid, p_file_id text, p_exclude integer[], p_cover_page integer, p_own_cover boolean DEFAULT false, p_split_pages boolean DEFAULT false, p_cover_only boolean DEFAULT false)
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
  IF coalesce(p_cover_only, false) AND p_cover_page IS NULL THEN RAISE EXCEPTION 'Invalid cover page' USING errcode = '22023'; END IF;
  -- once bound, an upload keeps its file and page choice: a resume must be for the very same thing
  IF v.prep_params ? 'fileId' THEN
    IF v.prep_params->>'fileId' <> p_file_id THEN RAISE EXCEPTION 'This upload belongs to a different file' USING errcode = '55006'; END IF;
    SELECT coalesce(jsonb_agg(x.n ORDER BY x.n), '[]'::jsonb) INTO ex FROM (SELECT DISTINCT n FROM unnest(coalesce(p_exclude, '{}'::integer[])) AS n WHERE n IS NOT NULL) x;
    IF coalesce(v.prep_params->'excludePages', '[]'::jsonb) <> ex OR (v.prep_params->>'coverPage')::integer IS DISTINCT FROM p_cover_page
       OR coalesce((v.prep_params->>'useOwnCover')::boolean, false) <> coalesce(p_own_cover, false)
       OR coalesce((v.prep_params->>'splitPages')::boolean, false) <> coalesce(p_split_pages, false)
       OR coalesce((v.prep_params->>'coverOnly')::boolean, false) <> coalesce(p_cover_only, false) THEN
      RAISE EXCEPTION 'The page choice of an unfinished upload cannot change' USING errcode = '55006';
    END IF;
    RETURN jsonb_build_object('versionId', v.id, 'bound', true, 'repeated', true);
  END IF;
  PERFORM public.reading_admin_set_prep_params(p_version_id, p_exclude, p_cover_page);
  UPDATE public.reading_versions SET prep_params = (prep_params - 'useOwnCover' - 'splitPages' - 'coverOnly') || jsonb_build_object('fileId', p_file_id)
    || CASE WHEN coalesce(p_own_cover, false) THEN '{"useOwnCover": true}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN coalesce(p_split_pages, false) THEN '{"splitPages": true}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN coalesce(p_cover_only, false) THEN '{"coverOnly": true}'::jsonb ELSE '{}'::jsonb END, updated_at = now() WHERE id = v.id;
  RETURN jsonb_build_object('versionId', v.id, 'bound', true);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_bind_upload(uuid, text, integer[], integer, boolean, boolean, boolean) TO authenticated;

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
    'splitPages', coalesce((v.prep_params->>'splitPages')::boolean, false), 'coverOnly', coalesce((v.prep_params->>'coverOnly')::boolean, false),
    'parts', coalesce((SELECT jsonb_agg(jsonb_build_object('partNumber', p.part_number, 'etag', p.etag, 'bytes', p.bytes) ORDER BY p.part_number) FROM public.reading_upload_parts p WHERE p.upload_id = u.id), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public._reading_progress_json(p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'editionId', e.id, 'createdAt', e.created_at, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience,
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
                  'splitPages', coalesce((v.prep_params->>'splitPages')::boolean, false), 'coverOnly', coalesce((v.prep_params->>'coverOnly')::boolean, false),
                  -- book pages that were landscape and could not be cut: the owner checks them before publishing
                  'reviewPages', coalesce(v.prep_report->'split'->'review', '[]'::jsonb),
                  'job', CASE WHEN v.status IN ('queued', 'preparing') THEN (SELECT jsonb_build_object('status', q.status, 'done', q.pages_done, 'total', q.pages_total)
                         FROM public.reading_jobs q WHERE q.version_id = v.id ORDER BY q.attempt DESC, q.created_at DESC LIMIT 1) END,
                  'retryable', CASE WHEN v.status = 'failed' THEN (SELECT q.retryable FROM public.reading_jobs q WHERE q.version_id = v.id ORDER BY q.attempt DESC, q.created_at DESC LIMIT 1) END)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
