-- STAGE 202: admins can edit the title, author and cover of a reading book that is not linked to a shop book, and take the
-- last change back. Every change is written to the existing reading_events log with who, when, the old and the new values.
-- A linked book's title and author are changed only on the shop's edit page; nothing here writes them.
-- No table, column, row, grant on a table or policy changes. Undo with STAGE202_READING_EDIT_DETAILS_ROLLBACK.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  -- Stop if the function this file replaces is not the one it was written against.
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.reading_admin_update_digital(uuid,text,text,text)'::regprocedure)
     NOT IN ('1f6c8f65c3fa1028a61aadb3255093ac', '5914c5bfbe1133178171aa040ab64fc5') THEN
    RAISE EXCEPTION 'STAGE202: reading_admin_update_digital changed since this file was written; stop and compare first';
  END IF;
  -- The books and their history stay closed to direct reads and writes: row security on, and no table grant to a browser role.
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.oid IN ('public.reading_editions'::regclass, 'public.reading_events'::regclass)
             AND (NOT c.relrowsecurity
                  OR has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
                  OR has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE'))) THEN
    RAISE EXCEPTION 'STAGE202: reading_editions or reading_events is open to a browser role; stop and check first';
  END IF;
END
$guard$;

CREATE SCHEMA IF NOT EXISTS private;

-- One line of text as it is stored: no control characters, direction overrides or invisible breaks, single spaces,
-- trimmed. The zero width joiners stay, because Uyghur and other Arabic-script text may need them.
CREATE OR REPLACE FUNCTION private.reading_clean_line(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $function$
  SELECT btrim(regexp_replace(
    regexp_replace(coalesce(p_text, ''), '[\u0001-\u0008\u000E-\u001F\u007F-\u009F\u200B\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g'),
    '[\s\u00A0\u2028\u2029]+', ' ', 'g'))
$function$;

-- The values an edit can change, as they are now. own = the versions set to show their own PDF page as the cover.
CREATE OR REPLACE FUNCTION private.reading_details_snapshot(p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $function$
  SELECT jsonb_build_object('title', e.title, 'author', e.author, 'cover', e.cover_url,
    'own', coalesce((SELECT jsonb_agg(v.id ORDER BY v.id) FROM public.reading_versions v
                     WHERE v.edition_id = e.id AND v.prep_params->>'useOwnCover' = 'true'), '[]'::jsonb))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$function$;

-- The version whose pages the admin can pick a cover from: the published one, else the newest prepared one.
CREATE OR REPLACE FUNCTION private.reading_details_source(p_edition_id uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $function$
  SELECT v.id FROM public.reading_versions v JOIN public.reading_editions e ON e.id = v.edition_id
  WHERE e.id = p_edition_id AND v.status = 'prepared' AND v.pages_purged_at IS NULL
  ORDER BY (v.id = e.published_version_id) IS TRUE DESC, v.seq DESC LIMIT 1
$function$;

REVOKE ALL ON FUNCTION private.reading_clean_line(text), private.reading_details_snapshot(uuid), private.reading_details_source(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- What the edit window shows.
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

-- Save. p_seen is what the window was opened with: if the book changed since, nothing is written.
-- p_cover_url NULL keeps the cover; a new cover can only be a picture the Worker stored for this very book.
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

-- Put back what the last change replaced. p_event_id names that change, so an older window cannot undo a newer one.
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

-- The stored PDF picture the Worker turns into a cover: a page of the source version, or its PDF cover when no page is named.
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

-- The older save, still used when a PDF is uploaded again. It now records the same history, cleans the text the same
-- way, and on a linked book changes only the cover: the title and author passed to it are ignored.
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
