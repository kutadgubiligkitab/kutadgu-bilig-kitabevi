-- Rollback of STAGE 205: the edit window's functions go back to STAGE 202's, and the cover rules and their functions are
-- removed. Titles, authors, covers and history stay as they are.
--
-- BEFORE THE OLDER WORKER IS RESTORED, NO NEW COVER MAY STILL BE WAITING IN STORAGE. A version from before pull request 652
-- looks for covers under book-covers/ only and has no clean-up for the waiting folder (reading-pending/): a saved cover that
-- has not moved yet would go missing there, and unsaved files would stay. In this order:
--   1. Upload no cover for two hours, with the current Worker still running: its hourly pass removes unsaved pictures and
--      moves saved ones.
--   2. Confirm it (both only read):
--        SELECT count(*) FROM private.reading_cover_uploads;          -- 0
--        python3 scripts/reading-pending-covers-check.py             -- "0 waiting"
--      Or, for the second, open the bucket kutadgu-covers-preview in the Cloudflare dashboard: there is no reading-pending
--      folder.
--   3. Redeploy the website and Worker from before pull request 652.
--   4. Write 'yes' in the line marked CONFIRM below and run this file. Without it, or while an upload record is left, it
--      changes nothing.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- CONFIRM: write 'yes' only after steps 1 and 2 above showed that nothing is waiting.
SET LOCAL kutadgu.no_waiting_covers = 'no';

DO $waiting$
BEGIN
  IF current_setting('kutadgu.no_waiting_covers', true) IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'STAGE205 rollback: confirm first that no cover is waiting in storage (see the top of this file)';
  END IF;
  IF to_regclass('private.reading_cover_uploads') IS NULL THEN RETURN; END IF;
  -- no upload can be recorded while the rest of this file runs
  LOCK TABLE private.reading_cover_uploads IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.reading_cover_uploads) THEN
    RAISE EXCEPTION 'STAGE205 rollback: % upload records are left, so pictures may still be waiting; see the top of this file',
      (SELECT count(*) FROM private.reading_cover_uploads);
  END IF;
END
$waiting$;

DO $guard$
DECLARE r record; was text; now_is text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_admin_details(uuid)', 'public.reading_admin_details(uuid)', 'd30ca5fcdf0adb9305bff68487173e7a', '753d27087651650246c84f51b142c49e'),
      ('public.reading_admin_save_details(uuid,text,text,text,jsonb,boolean,boolean)', 'public.reading_admin_save_details(uuid,text,text,text,jsonb)', '9e59bae721f191967f27af96700b1a96', '9f837cfd13e0ed0593fac99771114861'),
      ('public.reading_admin_restore_details(uuid,bigint)', 'public.reading_admin_restore_details(uuid,bigint)', 'e3c4fbdc053ac061fc882776ff3b163b', 'c586d3b022344048766e64b18b1e20ab'),
      ('public.reading_admin_cover_source(uuid,text,uuid)', 'public.reading_admin_cover_source(uuid,text)', 'aff259e72136444996a33644aa201ec7', '93b40d473574b713b9c032224420679b'),
      ('public.reading_admin_update_digital(uuid,text,text,text)', 'public.reading_admin_update_digital(uuid,text,text,text)', '5914c5bfbe1133178171aa040ab64fc5', '4030277162bfcf91b1fd1910328db28a')
  ) AS t(old_fn, new_fn, old_md5, new_md5)
  LOOP
    SELECT md5(p.prosrc) INTO was FROM pg_proc p WHERE p.oid = to_regprocedure(r.old_fn);
    SELECT md5(p.prosrc) INTO now_is FROM pg_proc p WHERE p.oid = to_regprocedure(r.new_fn);
    IF (was IS NULL AND now_is IS NULL)
       OR (r.old_fn = r.new_fn AND was NOT IN (r.old_md5, r.new_md5))
       OR (r.old_fn <> r.new_fn AND ((was IS NOT NULL AND was <> r.old_md5) OR (now_is IS NOT NULL AND now_is <> r.new_md5))) THEN
      RAISE EXCEPTION 'STAGE205 rollback: % is not as expected; stop and compare first', r.old_fn;
    END IF;
  END LOOP;
END
$guard$;

-- every other function and trigger is checked too before anything is removed (one that is already gone is skipped)
DO $objects$
DECLARE r record; src text; def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.reading_cover_referenced(text)', '5188bb6a083581a24c3fafa297cc6e4d'),
      ('private.reading_names_edit_cover(text)', '73849acf0e7cd26ecbbd1836dabe3c32'),
      ('private.reading_guard_cover()', 'e680afe6bc0229aa7bf09fcb6f25b7d2'),
      ('private.reading_guard_shared_cover()', '7da265323d05b40f0ceb20fa32474bf5'),
      ('public.reading_cover_upload_begin(uuid,text,uuid)', 'd50853dbbddc17ea69c005806b2c3113'),
      ('public.reading_cover_upload_stored(text)', '1d0c600d33386e604f8fefa2efed24f3'),
      ('public.reading_cover_uploads_expired(integer)', '54479678c0282c96d334ad423f1ca39f'),
      ('public.reading_cover_uploads_removed(text[])', 'e84fd4ba0d8311c8112890b4b836afbc'),
      ('public.reading_cover_files_in_use(text[])', '2b41efd72936fb6dc492ed1c19431779')
  ) AS t(fn, md5)
  LOOP
    SELECT md5(p.prosrc) INTO src FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn);
    IF src IS NOT NULL AND src <> r.md5 THEN RAISE EXCEPTION 'STAGE205 rollback: % changed since; stop and compare first', r.fn; END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_editions', 'reading_editions_guard_cover', 'CREATE TRIGGER reading_editions_guard_cover BEFORE INSERT OR UPDATE OF cover_url ON public.reading_editions FOR EACH ROW EXECUTE FUNCTION private.reading_guard_cover()'),
      ('public.books', 'books_guard_reading_cover', 'CREATE TRIGGER books_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url, gallery_images ON public.books FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover()'),
      ('public.store_hero_campaigns', 'store_hero_campaigns_guard_reading_cover', 'CREATE TRIGGER store_hero_campaigns_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url ON public.store_hero_campaigns FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover()'),
      ('public.store_hero_store_slides', 'store_hero_store_slides_guard_reading_cover', 'CREATE TRIGGER store_hero_store_slides_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url ON public.store_hero_store_slides FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover()')
  ) AS t(tab, name, def)
  LOOP
    SELECT pg_get_triggerdef(g.oid) INTO def FROM pg_trigger g WHERE g.tgrelid = to_regclass(r.tab) AND g.tgname = r.name;
    IF def IS NOT NULL AND def <> r.def THEN RAISE EXCEPTION 'STAGE205 rollback: trigger % changed since; stop and compare first', r.name; END IF;
  END LOOP;
END
$objects$;

DROP TRIGGER IF EXISTS reading_editions_guard_cover ON public.reading_editions;
DROP TRIGGER IF EXISTS books_guard_reading_cover ON public.books;
DROP TRIGGER IF EXISTS store_hero_campaigns_guard_reading_cover ON public.store_hero_campaigns;
DROP TRIGGER IF EXISTS store_hero_store_slides_guard_reading_cover ON public.store_hero_store_slides;
DROP FUNCTION IF EXISTS public.reading_admin_save_details(uuid, text, text, text, jsonb, boolean, boolean);
DROP FUNCTION IF EXISTS public.reading_admin_cover_source(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.reading_cover_upload_begin(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.reading_cover_upload_stored(text);
DROP FUNCTION IF EXISTS public.reading_cover_uploads_expired(integer);
DROP FUNCTION IF EXISTS public.reading_cover_uploads_removed(text[]);
DROP FUNCTION IF EXISTS public.reading_cover_files_in_use(text[]);
DROP FUNCTION IF EXISTS private.reading_guard_cover();
DROP FUNCTION IF EXISTS private.reading_guard_shared_cover();
DROP FUNCTION IF EXISTS private.reading_names_edit_cover(text);
DROP FUNCTION IF EXISTS private.reading_cover_referenced(text);
-- empty and locked since the confirmation above
DROP TABLE IF EXISTS private.reading_cover_uploads;

CREATE OR REPLACE FUNCTION public.reading_admin_details(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; v public.reading_versions; ev public.reading_events; now_is jsonb; shop jsonb; prev jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  now_is := private.reading_details_snapshot(e.id);
  SELECT * INTO v FROM public.reading_versions WHERE id = private.reading_details_source(e.id);
  IF e.book_id IS NOT NULL THEN
    SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, ''))) INTO shop
    FROM public.books b WHERE b.id = e.book_id;
  ELSE
    SELECT * INTO ev FROM public.reading_events WHERE edition_id = e.id AND action IN ('details_changed', 'details_restored')
    ORDER BY id DESC LIMIT 1;
    -- offered only while the book still holds what that change left behind
    IF ev.id IS NOT NULL AND (ev.detail->'after') - 'own' = now_is - 'own' THEN
      prev := (ev.detail->'before') || jsonb_build_object('eventId', ev.id, 'at', ev.created_at);
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'id', e.id, 'editionKey', e.edition_key, 'bookId', e.book_id, 'linked', e.book_id IS NOT NULL, 'shop', shop,
    'title', e.title, 'author', e.author, 'cover', e.cover_url, 'own', now_is->'own',
    'source', CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('versionId', v.id, 'hasCover', v.cover_key IS NOT NULL) END,
    'previous', prev);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_save_details(p_edition_id uuid, p_title text, p_author text, p_cover_url text, p_seen jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; v_title text; v_author text; before_is jsonb; after_is jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.book_id IS NOT NULL THEN
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  IF jsonb_typeof(p_seen) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'The opened values are required' USING errcode = '22023'; END IF;
  IF e.title IS DISTINCT FROM (p_seen->>'title') OR e.author IS DISTINCT FROM (p_seen->>'author') OR e.cover_url IS DISTINCT FROM (p_seen->>'cover') THEN
    RAISE EXCEPTION 'state_changed' USING errcode = '55006';
  END IF;
  v_title := private.reading_clean_line(p_title);
  v_author := nullif(private.reading_clean_line(p_author), '');
  IF v_title = '' THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  IF char_length(v_title) > 300 OR char_length(v_author) > 200 THEN RAISE EXCEPTION 'Too long' USING errcode = '22023'; END IF;
  IF p_cover_url IS NOT NULL AND p_cover_url !~ ('^https://www\.kutadgubilik\.com/__r2/book-covers/reading-edit/' || e.id::text
       || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$') THEN
    RAISE EXCEPTION 'The cover must be a picture stored for this book' USING errcode = '22023';
  END IF;

  before_is := private.reading_details_snapshot(e.id);
  UPDATE public.reading_editions
     SET title = v_title, author = v_author, cover_url = coalesce(p_cover_url, cover_url), updated_at = now()
   WHERE id = e.id AND (title IS DISTINCT FROM v_title OR author IS DISTINCT FROM v_author
                        OR (p_cover_url IS NOT NULL AND cover_url IS DISTINCT FROM p_cover_url));
  IF p_cover_url IS NOT NULL THEN
    -- the chosen picture must be the one shown: a version set to show its own PDF page would hide it
    UPDATE public.reading_versions SET prep_params = prep_params - 'useOwnCover'
     WHERE edition_id = e.id AND prep_params->>'useOwnCover' = 'true';
  END IF;
  after_is := private.reading_details_snapshot(e.id);
  IF after_is IS DISTINCT FROM before_is THEN
    PERFORM public._reading_event(e.id, NULL, 'details_changed', jsonb_build_object('before', before_is, 'after', after_is));
  END IF;
  RETURN public.reading_admin_details(e.id);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_restore_details(p_edition_id uuid, p_event_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; ev public.reading_events; before_is jsonb; old jsonb; new jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.book_id IS NOT NULL THEN
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  SELECT * INTO ev FROM public.reading_events WHERE edition_id = e.id AND action IN ('details_changed', 'details_restored')
  ORDER BY id DESC LIMIT 1;
  before_is := private.reading_details_snapshot(e.id);
  IF ev.id IS NULL OR ev.id IS DISTINCT FROM p_event_id OR (ev.detail->'after') - 'own' IS DISTINCT FROM before_is - 'own' THEN
    RAISE EXCEPTION 'state_changed' USING errcode = '55006';
  END IF;
  old := ev.detail->'before';
  new := ev.detail->'after';
  UPDATE public.reading_editions
     SET title = old->>'title', author = old->>'author', cover_url = old->>'cover', updated_at = now()
   WHERE id = e.id;
  -- the "show the PDF page" choice goes back only if that change had touched it
  IF old->'own' IS DISTINCT FROM new->'own' THEN
    UPDATE public.reading_versions
       SET prep_params = CASE WHEN (old->'own') ? id::text THEN prep_params || '{"useOwnCover": true}'::jsonb ELSE prep_params - 'useOwnCover' END
     WHERE edition_id = e.id AND ((old->'own') ? id::text OR prep_params->>'useOwnCover' = 'true');
  END IF;
  PERFORM public._reading_event(e.id, NULL, 'details_restored',
    jsonb_build_object('before', before_is, 'after', private.reading_details_snapshot(e.id), 'restores', ev.id));
  RETURN public.reading_admin_details(e.id);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_cover_source(p_edition_id uuid, p_page_id text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.book_id IS NOT NULL THEN
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = private.reading_details_source(e.id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_page_id IS NULL THEN RETURN v.cover_key; END IF;
  RETURN (SELECT coalesce(p.zoom_key, p.fit_key) FROM public.reading_pages p WHERE p.version_id = v.id AND p.page_id = p_page_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_update_digital(p_edition_id uuid, p_title text, p_author text, p_cover_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; v_title text; v_author text; v_cover text; before_is jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.kind <> 'digital' THEN RAISE EXCEPTION 'Book-linked editions take their metadata from the book' USING errcode = '22023'; END IF;
  IF e.book_id IS NOT NULL THEN
    v_title := e.title;
    v_author := e.author;
  ELSE
    v_title := private.reading_clean_line(p_title);
    v_author := nullif(private.reading_clean_line(p_author), '');
    IF v_title = '' THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
    IF char_length(v_title) > 300 OR char_length(v_author) > 200 THEN RAISE EXCEPTION 'Too long' USING errcode = '22023'; END IF;
  END IF;
  v_cover := nullif(btrim(coalesce(p_cover_url, '')), '');
  before_is := private.reading_details_snapshot(e.id);
  UPDATE public.reading_editions SET title = v_title, author = v_author, cover_url = v_cover, updated_at = now() WHERE id = e.id;
  IF private.reading_details_snapshot(e.id) IS DISTINCT FROM before_is THEN
    PERFORM public._reading_event(e.id, NULL, 'details_changed',
      jsonb_build_object('before', before_is, 'after', private.reading_details_snapshot(e.id)));
  END IF;
  RETURN public.reading_admin_get(e.id);
END
$function$;

REVOKE ALL ON FUNCTION public.reading_admin_details(uuid), public.reading_admin_save_details(uuid, text, text, text, jsonb),
  public.reading_admin_restore_details(uuid, bigint), public.reading_admin_cover_source(uuid, text),
  public.reading_admin_update_digital(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_details(uuid), public.reading_admin_save_details(uuid, text, text, text, jsonb),
  public.reading_admin_restore_details(uuid, bigint), public.reading_admin_cover_source(uuid, text),
  public.reading_admin_update_digital(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
