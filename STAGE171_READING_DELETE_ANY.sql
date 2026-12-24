-- Stage 171: an admin can delete ANY free-reading book: published, hidden or preview.
--
--  * reading_admin_delete_edition deletes one edition. Versions, pages, jobs, uploads, permissions, leases, events and view
--    statistics go with it (ON DELETE CASCADE). Readers' progress, bookmarks and likes of that book are deleted. Its comments are
--    hidden (status 'removed'), forum posts stay and only lose their link to it, and notices that would open it are removed.
--  * The same transaction writes the storage cleanup record, so the Worker can remove every stored file, now or later.
--  * Shop books, prices, stock, orders, payments and member accounts are not touched.
--  * Preview keys and runner tokens belong to no single book and are not touched.
--
-- Running this file deletes nothing. The function runs only when the Worker calls it for one book, after the admin confirms.
-- Rollback: STAGE171_READING_DELETE_ANY_ROLLBACK.sql (it cannot bring back a deleted book).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- the cropped cover of a deleted book, so a retry can still find its files
ALTER TABLE public.reading_storage_cleanup ADD COLUMN IF NOT EXISTS cover_url text;

CREATE OR REPLACE FUNCTION public.reading_admin_delete_edition(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; c public.reading_storage_cleanup; ids uuid[]; t uuid; v_uploads jsonb; v_busy boolean;
BEGIN
  -- the preparation runner's lock order: job, then edition, then version
  PERFORM 1 FROM public.reading_jobs j JOIN public.reading_versions v ON v.id = j.version_id
    WHERE v.edition_id = p_edition_id ORDER BY j.id FOR UPDATE OF j;
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO c FROM public.reading_storage_cleanup WHERE edition_id = p_edition_id;
    IF FOUND THEN
      RETURN jsonb_build_object('editionKey', c.edition_key, 'cleanupId', c.id, 'repeat', true);
    END IF;
    RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_edition_leases WHERE edition_id = e.id AND until > now()) THEN
    RAISE EXCEPTION 'Another publish or delete is running for this edition' USING errcode = '55P03';
  END IF;

  SELECT coalesce(array_agg(v.id), '{}') INTO ids FROM public.reading_versions v WHERE v.edition_id = e.id;
  -- a running preparation can still write files after this: the Worker then leaves the cleanup open for a later pass
  v_busy := EXISTS (SELECT 1 FROM public.reading_jobs WHERE version_id = ANY (ids) AND status = 'running');
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', v.source_key, 'uploadId', u.r2_upload_id)), '[]'::jsonb) INTO v_uploads
    FROM public.reading_uploads u JOIN public.reading_versions v ON v.id = u.version_id
    WHERE v.edition_id = e.id AND u.status = 'open' AND u.r2_upload_id IS NOT NULL;

  INSERT INTO public.reading_storage_cleanup (edition_id, edition_key, version_ids, cover_url)
    VALUES (e.id, e.edition_key, ids, e.cover_url) RETURNING id INTO t;

  DELETE FROM public.reading_member_progress WHERE edition_key = e.edition_key;
  DELETE FROM public.reading_bookmarks WHERE edition_key = e.edition_key;
  DELETE FROM public.reading_likes WHERE edition_key = e.edition_key;
  UPDATE public.reading_comments SET status = 'removed' WHERE edition_key = e.edition_key AND status = 'visible';
  UPDATE public.reading_comment_reports SET status = 'removed', resolved_at = now() WHERE edition_key = e.edition_key AND status = 'open';
  UPDATE public.reading_posts SET edition_key = NULL WHERE edition_key = e.edition_key;
  DELETE FROM public.reading_notices WHERE data->>'editionId' = e.edition_key;
  UPDATE public.push_outbox SET status = 'skipped', done_at = now() WHERE status = 'queued' AND data->>'editionId' = e.edition_key;
  DELETE FROM public.reading_author_announced WHERE edition_key = e.edition_key;
  DELETE FROM public.reading_editions WHERE id = e.id;

  RETURN jsonb_build_object('editionKey', e.edition_key, 'cleanupId', t, 'busy', v_busy, 'uploads', v_uploads, 'repeat', false);
END
$$;

-- now also tells the Worker the edition and which cropped covers are still in use, so it never removes one of those
CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_get(p_cleanup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c public.reading_storage_cleanup; v_kept jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO c FROM public.reading_storage_cleanup WHERE id = p_cleanup_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cleanup record not found' USING errcode = 'P0002'; END IF;
  IF c.cover_url LIKE '%/book-covers/reading-crop/%' THEN
    SELECT coalesce(jsonb_agg(x.u), '[]'::jsonb) INTO v_kept FROM (
      SELECT cover_url AS u FROM public.reading_editions WHERE cover_url LIKE '%/book-covers/reading-crop/%'
      UNION SELECT image_url FROM public.books WHERE image_url LIKE '%/book-covers/reading-crop/%') x;
  END IF;
  RETURN jsonb_build_object('cleanupId', c.id, 'editionId', c.edition_id, 'editionKey', c.edition_key, 'versionIds', to_jsonb(c.version_ids),
    'state', c.state, 'attempts', c.attempts, 'coverUrl', c.cover_url, 'keptCovers', v_kept);
END
$$;

-- unfinished cleanups, for the scheduled pass of the Worker
CREATE OR REPLACE FUNCTION public.reading_storage_cleanup_pending(p_minutes integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(x.id), '[]'::jsonb) FROM (
    SELECT id FROM public.reading_storage_cleanup
    WHERE state = 'pending' AND created_at < now() - make_interval(mins => greatest(coalesce(p_minutes, 0), 0))
    ORDER BY attempts, created_at LIMIT 5) x
$$;

REVOKE ALL ON FUNCTION public.reading_admin_delete_edition(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_storage_cleanup_get(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reading_storage_cleanup_pending(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_admin_delete_edition(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_storage_cleanup_get(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reading_storage_cleanup_pending(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
