-- Rollback of STAGE 205: the edit window's functions go back to STAGE 202's, and the upload record, the cover rule and
-- their functions are removed. Titles, authors, covers and history stay as they are. Stored pictures that were never used
-- stay in storage (their record goes with the table). Deploy the earlier website code together with it.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE r record; was text; now_is text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_admin_details(uuid)', 'public.reading_admin_details(uuid)', 'd30ca5fcdf0adb9305bff68487173e7a', 'b689e8429f811657ee93e44afe85ab57'),
      ('public.reading_admin_save_details(uuid,text,text,text,jsonb,boolean,boolean)', 'public.reading_admin_save_details(uuid,text,text,text,jsonb)', 'c3d2a1c04399d936a4939feff1d3a694', '9f837cfd13e0ed0593fac99771114861'),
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

DROP TRIGGER IF EXISTS reading_editions_guard_cover ON public.reading_editions;
DROP FUNCTION IF EXISTS public.reading_admin_save_details(uuid, text, text, text, jsonb, boolean, boolean);
DROP FUNCTION IF EXISTS public.reading_admin_cover_source(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.reading_cover_upload_begin(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.reading_cover_upload_stored(text);
DROP FUNCTION IF EXISTS public.reading_cover_uploads_expired(integer);
DROP FUNCTION IF EXISTS public.reading_cover_uploads_removed(text[]);
DROP FUNCTION IF EXISTS public.reading_cover_files_in_use(text[]);
DROP FUNCTION IF EXISTS private.reading_guard_cover();
DROP FUNCTION IF EXISTS private.reading_cover_referenced(text);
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
