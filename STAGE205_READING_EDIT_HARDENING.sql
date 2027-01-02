-- STAGE 205: closes the review findings on the edit window of a reading book (Stage 202).
--  M1  the older save refuses a linked book whole, so its cover cannot be changed either.
--  M2  a new cover can only be a picture the server itself recorded as stored (the Worker, with the service key).
--  M3  the cover settings are part of the "has it changed since?" check; restore touches only the versions the change had
--      touched; saving a cover no longer clears the choice made for an unfinished upload.
--  M4  one rule for every write of a cover: a picture stored by the edit window can be the cover of its own reading book
--      only, never of a shop book or a promotion, and every write that takes it claims its upload record in the same
--      transaction, so the clean-up and a save can never both have it.
--  L1  the PDF picture is read from the named version.  L2  unused stored pictures are tracked and removed.
--  L3  the details and the two children's switches are saved in one transaction.
-- Adds one table in the private schema, closed to every role, and cover triggers on reading_editions, books and the two
-- store_hero tables. No row is changed.
-- Needs STAGE202. Apply right AFTER deploying the matching website and Worker, once every admin tab has been closed and
-- opened again: the admin page deployed before can still send a linked book's cover, which this file refuses. Until it is
-- applied, the new edit window shows an error and leaves the title, author, cover and restore switched off; the two
-- children's switches still work. Undo with STAGE205_READING_EDIT_HARDENING_ROLLBACK.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop if a function is not the one this file was written against, so a newer change is never overwritten.
DO $guard$
DECLARE r record; was text; now_is text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_admin_details(uuid)', 'public.reading_admin_details(uuid)', 'd30ca5fcdf0adb9305bff68487173e7a', '753d27087651650246c84f51b142c49e'),
      ('public.reading_admin_save_details(uuid,text,text,text,jsonb)', 'public.reading_admin_save_details(uuid,text,text,text,jsonb,boolean,boolean)', '9f837cfd13e0ed0593fac99771114861', '9e59bae721f191967f27af96700b1a96'),
      ('public.reading_admin_restore_details(uuid,bigint)', 'public.reading_admin_restore_details(uuid,bigint)', 'e3c4fbdc053ac061fc882776ff3b163b', 'c586d3b022344048766e64b18b1e20ab'),
      ('public.reading_admin_cover_source(uuid,text)', 'public.reading_admin_cover_source(uuid,text,uuid)', '93b40d473574b713b9c032224420679b', 'aff259e72136444996a33644aa201ec7'),
      ('public.reading_admin_update_digital(uuid,text,text,text)', 'public.reading_admin_update_digital(uuid,text,text,text)', '5914c5bfbe1133178171aa040ab64fc5', '4030277162bfcf91b1fd1910328db28a')
  ) AS t(old_fn, new_fn, old_md5, new_md5)
  LOOP
    SELECT md5(p.prosrc) INTO was FROM pg_proc p WHERE p.oid = to_regprocedure(r.old_fn);
    SELECT md5(p.prosrc) INTO now_is FROM pg_proc p WHERE p.oid = to_regprocedure(r.new_fn);
    IF (was IS NULL AND now_is IS NULL)
       OR (r.old_fn = r.new_fn AND was NOT IN (r.old_md5, r.new_md5))
       OR (r.old_fn <> r.new_fn AND ((was IS NOT NULL AND was <> r.old_md5) OR (now_is IS NOT NULL AND now_is <> r.new_md5))) THEN
      RAISE EXCEPTION 'STAGE205: % is not as expected; stop and compare first', r.old_fn;
    END IF;
  END LOOP;
  IF to_regprocedure('public.reading_admin_kids_set(uuid,boolean,boolean)') IS NULL THEN
    RAISE EXCEPTION 'STAGE205: reading_admin_kids_set is missing';
  END IF;
END
$guard$;

-- ---- M2, L2: the covers the server has stored but no book uses yet ------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.reading_cover_uploads (
  key text PRIMARY KEY,
  edition_id uuid NOT NULL,
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  stored_at timestamptz,     -- set once the file is really in storage; only then can a save use it
  expired_at timestamptz     -- set when the clean-up takes it; a save can no longer use it
);
ALTER TABLE private.reading_cover_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.reading_cover_uploads FROM PUBLIC, anon, authenticated, service_role;

-- Whether any cover field still names this stored picture. Matched by its unique file name, so another spelling of the
-- same address counts too.
CREATE OR REPLACE FUNCTION private.reading_cover_referenced(p_key text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $function$
  WITH k AS (SELECT substring(lower(p_key) FROM '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg$') AS name,
                    substring(lower(p_key) FROM '^book-covers/reading-edit/([0-9a-f-]{36})/') AS edition)
  SELECT k.name IS NULL  -- a file this function cannot name is kept
    OR EXISTS (SELECT 1 FROM public.reading_editions e WHERE strpos(lower(coalesce(e.cover_url, '')), k.name) > 0)
    OR EXISTS (SELECT 1 FROM public.books b WHERE strpos(lower(coalesce(b.image_url, '')), k.name) > 0 OR strpos(lower(coalesce(b.gallery_images::text, '')), k.name) > 0)
    OR EXISTS (SELECT 1 FROM public.store_hero_campaigns h WHERE strpos(lower(coalesce(h.image_url, '')), k.name) > 0)
    OR EXISTS (SELECT 1 FROM public.store_hero_store_slides s WHERE strpos(lower(coalesce(s.image_url, '')), k.name) > 0)
    -- the history of a book that still exists: «ئەسلىگە قايتۇرۇش» may bring this picture back
    OR EXISTS (SELECT 1 FROM public.reading_events ev JOIN public.reading_editions e ON e.id = ev.edition_id
               WHERE e.id::text = k.edition AND ev.action IN ('details_changed', 'details_restored') AND strpos(lower(ev.detail::text), k.name) > 0)
  FROM k
$function$;

-- Whether a text names a picture stored by the edit window, however the address is written. The one check every table uses.
CREATE OR REPLACE FUNCTION private.reading_names_edit_cover(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $function$ SELECT coalesce(p_text ~* 'book-covers(/|%2f)reading(-|%2d)edit(/|%2f)', false) $function$;

-- M4: one rule for every write of a reading book's cover. A picture in our own storage is written in its one plain form,
-- and a picture stored for one book by the edit window can be the cover of that book only.
CREATE OR REPLACE FUNCTION private.reading_guard_cover()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE u text := NEW.cover_url; k text;
BEGIN
  IF u IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF u IS NOT DISTINCT FROM OLD.cover_url THEN RETURN NEW; END IF;
  END IF;
  IF u ~ '[[:space:][:cntrl:]\\]' THEN RAISE EXCEPTION 'The cover address is not valid' USING errcode = '22023'; END IF;
  IF u ~* '__r2' AND u !~ '^https://www\.kutadgubilik\.com/__r2/book-covers(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$' THEN
    RAISE EXCEPTION 'The cover address is not valid' USING errcode = '22023';
  END IF;
  IF private.reading_names_edit_cover(u) THEN
    IF u !~ ('^https://www\.kutadgubilik\.com/__r2/book-covers/reading-edit/' || NEW.id::text
             || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$') THEN
      RAISE EXCEPTION 'The cover must be a picture stored for this book' USING errcode = '22023';
    END IF;
    k := substring(u FROM '/__r2/(.*)$');
    -- a picture the server has just stored for this book is claimed here, by whatever writes it: taking the record locks it
    -- against the clean-up, and a save that fails gives it back
    DELETE FROM private.reading_cover_uploads p WHERE p.key = k AND p.edition_id = NEW.id AND p.stored_at IS NOT NULL AND p.expired_at IS NULL;
    IF NOT FOUND AND (
         -- a record that is left is not stored yet, or the clean-up has it
         EXISTS (SELECT 1 FROM private.reading_cover_uploads p WHERE p.key = k)
         -- without a record, only a picture this book showed before (a restore)
         OR NOT EXISTS (SELECT 1 FROM public.reading_events ev WHERE ev.edition_id = NEW.id AND ev.action IN ('details_changed', 'details_restored')
                        AND u IN (ev.detail#>>'{before,cover}', ev.detail#>>'{after,cover}'))) THEN
      RAISE EXCEPTION 'cover_not_stored' USING errcode = '55006';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

-- The same rule for the shop's books and the home page promotions: they never use a reading book's stored picture, so
-- deleting that reading book, or the clean-up, can never take a picture from them.
CREATE OR REPLACE FUNCTION private.reading_guard_shared_cover()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE n jsonb := to_jsonb(NEW); o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  v_now text; v_was text;
BEGIN
  v_now := concat_ws(' ', n->>'image_url', n->>'gallery_images');
  v_was := concat_ws(' ', o->>'image_url', o->>'gallery_images');
  IF v_now IS DISTINCT FROM v_was AND private.reading_names_edit_cover(v_now) THEN
    RAISE EXCEPTION 'A reading book''s stored cover cannot be used here' USING errcode = '22023';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION private.reading_cover_referenced(text), private.reading_names_edit_cover(text), private.reading_guard_cover(),
  private.reading_guard_shared_cover() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS reading_editions_guard_cover ON public.reading_editions;
CREATE TRIGGER reading_editions_guard_cover BEFORE INSERT OR UPDATE OF cover_url ON public.reading_editions
  FOR EACH ROW EXECUTE FUNCTION private.reading_guard_cover();
DROP TRIGGER IF EXISTS books_guard_reading_cover ON public.books;
CREATE TRIGGER books_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url, gallery_images ON public.books
  FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover();
DROP TRIGGER IF EXISTS store_hero_campaigns_guard_reading_cover ON public.store_hero_campaigns;
CREATE TRIGGER store_hero_campaigns_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url ON public.store_hero_campaigns
  FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover();
DROP TRIGGER IF EXISTS store_hero_store_slides_guard_reading_cover ON public.store_hero_store_slides;
CREATE TRIGGER store_hero_store_slides_guard_reading_cover BEFORE INSERT OR UPDATE OF image_url ON public.store_hero_store_slides
  FOR EACH ROW EXECUTE FUNCTION private.reading_guard_shared_cover();

-- For the Worker only (service key): record a picture before it is stored, confirm it, and clean up what is never used.
CREATE OR REPLACE FUNCTION public.reading_cover_upload_begin(p_edition_id uuid, p_key text, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF p_actor IS NULL OR p_key IS NULL OR p_key !~ ('^book-covers/reading-edit/' || p_edition_id::text
       || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$') THEN
    RAISE EXCEPTION 'Invalid upload' USING errcode = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_editions WHERE id = p_edition_id AND book_id IS NULL) THEN
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  INSERT INTO private.reading_cover_uploads (key, edition_id, actor) VALUES (p_key, p_edition_id, p_actor);
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_cover_upload_stored(p_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
BEGIN
  UPDATE private.reading_cover_uploads SET stored_at = now() WHERE key = p_key AND expired_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
END
$function$;

-- Takes the unused pictures older than p_minutes (never under 15) and returns their keys, to be deleted from storage.
-- A key that comes back again (its file could not be deleted) is returned until it is reported removed.
CREATE OR REPLACE FUNCTION public.reading_cover_uploads_expired(p_minutes integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_old timestamptz := now() - make_interval(mins => greatest(coalesce(p_minutes, 60), 15)); v_keys jsonb;
BEGIN
  -- a picture that a book does use is no longer tracked
  DELETE FROM private.reading_cover_uploads WHERE created_at < v_old AND private.reading_cover_referenced(key);
  WITH due AS (
    SELECT key FROM private.reading_cover_uploads WHERE expired_at IS NOT NULL OR created_at < v_old
    ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE private.reading_cover_uploads p SET expired_at = coalesce(p.expired_at, now()) FROM due WHERE p.key = due.key RETURNING p.key
  )
  SELECT coalesce(jsonb_agg(key), '[]'::jsonb) INTO v_keys FROM taken;
  RETURN v_keys;
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_cover_uploads_removed(p_keys text[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$ DELETE FROM private.reading_cover_uploads WHERE key = ANY (p_keys) AND expired_at IS NOT NULL $function$;

-- M4: which of these stored pictures a book still names, asked before the files of a deleted reading book are removed.
CREATE OR REPLACE FUNCTION public.reading_cover_files_in_use(p_keys text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
  SELECT coalesce(jsonb_agg(k), '[]'::jsonb) FROM unnest(p_keys) k WHERE private.reading_cover_referenced(k)
$function$;

REVOKE ALL ON FUNCTION public.reading_cover_upload_begin(uuid, text, uuid), public.reading_cover_upload_stored(text),
  public.reading_cover_uploads_expired(integer), public.reading_cover_uploads_removed(text[]), public.reading_cover_files_in_use(text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_cover_upload_begin(uuid, text, uuid), public.reading_cover_upload_stored(text),
  public.reading_cover_uploads_expired(integer), public.reading_cover_uploads_removed(text[]), public.reading_cover_files_in_use(text[])
  TO service_role;

-- ---- M3, L1, L3: the edit window's functions ---------------------------------------------------------------------------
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
    -- offered only while the book still holds what that change left behind, the cover settings included
    IF ev.id IS NOT NULL AND ev.detail->'after' = now_is THEN
      prev := (ev.detail->'before') || jsonb_build_object('eventId', ev.id, 'at', ev.created_at);
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'id', e.id, 'editionKey', e.edition_key, 'bookId', e.book_id, 'linked', e.book_id IS NOT NULL, 'shop', shop,
    'title', e.title, 'author', e.author, 'cover', e.cover_url, 'own', now_is->'own',
    -- the edit window opens its controls only when it reads this
    'stage205', true,
    'source', CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('versionId', v.id, 'hasCover', v.cover_key IS NOT NULL) END,
    'previous', prev);
END
$function$;

-- Save. p_seen is what the window was opened with: if the book changed since, nothing is written.
-- p_cover_url NULL keeps the cover; a new cover can only be a picture the server stored for this very book.
-- p_kids and p_recommended, when given, are set in the same transaction: both are saved, or neither.
DROP FUNCTION IF EXISTS public.reading_admin_save_details(uuid, text, text, text, jsonb);
CREATE OR REPLACE FUNCTION public.reading_admin_save_details(p_edition_id uuid, p_title text, p_author text, p_cover_url text, p_seen jsonb,
  p_kids boolean DEFAULT NULL, p_recommended boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE e public.reading_editions; v_title text; v_author text; v_key text; before_is jsonb; after_is jsonb;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.book_id IS NOT NULL THEN
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  IF jsonb_typeof(p_seen) IS DISTINCT FROM 'object' OR jsonb_typeof(p_seen->'own') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'The opened values are required' USING errcode = '22023';
  END IF;
  before_is := private.reading_details_snapshot(e.id);
  IF e.title IS DISTINCT FROM (p_seen->>'title') OR e.author IS DISTINCT FROM (p_seen->>'author') OR e.cover_url IS DISTINCT FROM (p_seen->>'cover')
     OR before_is->'own' IS DISTINCT FROM p_seen->'own' THEN
    RAISE EXCEPTION 'state_changed' USING errcode = '55006';
  END IF;
  v_title := private.reading_clean_line(p_title);
  v_author := nullif(private.reading_clean_line(p_author), '');
  IF v_title = '' THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  IF char_length(v_title) > 300 OR char_length(v_author) > 200 THEN RAISE EXCEPTION 'Too long' USING errcode = '22023'; END IF;
  IF p_cover_url IS NOT NULL THEN
    IF p_cover_url !~ ('^https://www\.kutadgubilik\.com/__r2/book-covers/reading-edit/' || e.id::text
         || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$') THEN
      RAISE EXCEPTION 'The cover must be a picture stored for this book' USING errcode = '22023';
    END IF;
    IF p_cover_url IS DISTINCT FROM e.cover_url THEN
      -- only a picture the server recorded as stored, and not yet taken by the clean-up
      v_key := substring(p_cover_url FROM '/__r2/(.*)$');
      PERFORM 1 FROM private.reading_cover_uploads WHERE key = v_key AND edition_id = e.id AND stored_at IS NOT NULL AND expired_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'cover_not_stored' USING errcode = '55006'; END IF;
    END IF;
  END IF;

  UPDATE public.reading_editions
     SET title = v_title, author = v_author, cover_url = coalesce(p_cover_url, cover_url), updated_at = now()
   WHERE id = e.id AND (title IS DISTINCT FROM v_title OR author IS DISTINCT FROM v_author
                        OR (p_cover_url IS NOT NULL AND cover_url IS DISTINCT FROM p_cover_url));
  IF p_cover_url IS NOT NULL THEN
    -- the chosen picture must be the one shown: a finished version set to show its own PDF page would hide it.
    -- An upload that is not finished keeps the choice made for it.
    UPDATE public.reading_versions SET prep_params = prep_params - 'useOwnCover'
     WHERE edition_id = e.id AND status = 'prepared' AND prep_params->>'useOwnCover' = 'true';
  END IF;
  after_is := private.reading_details_snapshot(e.id);
  IF after_is IS DISTINCT FROM before_is THEN
    PERFORM public._reading_event(e.id, NULL, 'details_changed', jsonb_build_object('before', before_is, 'after', after_is));
  END IF;
  IF p_kids IS NOT NULL OR p_recommended IS NOT NULL THEN
    PERFORM public.reading_admin_kids_set(e.id, p_kids, p_recommended);
  END IF;
  RETURN public.reading_admin_details(e.id);
END
$function$;

-- Put back what the last change replaced. p_event_id names that change. Refused if anything it covers, the cover settings
-- included, has changed since; only the versions that change had touched get their earlier setting back.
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
  IF ev.id IS NULL OR ev.id IS DISTINCT FROM p_event_id OR ev.detail->'after' IS DISTINCT FROM before_is THEN
    RAISE EXCEPTION 'state_changed' USING errcode = '55006';
  END IF;
  old := ev.detail->'before';
  new := ev.detail->'after';
  UPDATE public.reading_editions
     SET title = old->>'title', author = old->>'author', cover_url = old->>'cover', updated_at = now()
   WHERE id = e.id;
  UPDATE public.reading_versions
     SET prep_params = CASE WHEN (old->'own') ? id::text THEN prep_params || '{"useOwnCover": true}'::jsonb ELSE prep_params - 'useOwnCover' END
   WHERE edition_id = e.id AND ((old->'own') ? id::text) <> ((new->'own') ? id::text);
  PERFORM public._reading_event(e.id, NULL, 'details_restored',
    jsonb_build_object('before', before_is, 'after', private.reading_details_snapshot(e.id), 'restores', ev.id));
  RETURN public.reading_admin_details(e.id);
END
$function$;

-- The stored PDF picture the Worker shows and turns into a cover: a page of the named version, or its PDF cover when no
-- page is named. The version is the one the window was opened with, so what is shown is what is saved.
DROP FUNCTION IF EXISTS public.reading_admin_cover_source(uuid, text);
CREATE OR REPLACE FUNCTION public.reading_admin_cover_source(p_edition_id uuid, p_page_id text, p_version_id uuid)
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
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id AND edition_id = e.id AND status = 'prepared' AND pages_purged_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'state_changed' USING errcode = '55006'; END IF;
  IF p_page_id IS NULL THEN RETURN v.cover_key; END IF;
  RETURN (SELECT coalesce(p.zoom_key, p.fit_key) FROM public.reading_pages p WHERE p.version_id = v.id AND p.page_id = p_page_id);
END
$function$;

-- M1: the older save, still used when a PDF is uploaded again. A linked book is now refused whole: not even its cover.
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
    RAISE EXCEPTION 'A linked book is changed on the shop edit page' USING errcode = '55006';
  END IF;
  v_title := private.reading_clean_line(p_title);
  v_author := nullif(private.reading_clean_line(p_author), '');
  IF v_title = '' THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  IF char_length(v_title) > 300 OR char_length(v_author) > 200 THEN RAISE EXCEPTION 'Too long' USING errcode = '22023'; END IF;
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

REVOKE ALL ON FUNCTION public.reading_admin_details(uuid), public.reading_admin_save_details(uuid, text, text, text, jsonb, boolean, boolean),
  public.reading_admin_restore_details(uuid, bigint), public.reading_admin_cover_source(uuid, text, uuid),
  public.reading_admin_update_digital(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_details(uuid), public.reading_admin_save_details(uuid, text, text, text, jsonb, boolean, boolean),
  public.reading_admin_restore_details(uuid, bigint), public.reading_admin_cover_source(uuid, text, uuid),
  public.reading_admin_update_digital(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
