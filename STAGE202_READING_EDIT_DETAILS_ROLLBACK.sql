-- Undo STAGE202_READING_EDIT_DETAILS.sql: the older save goes back to what it was and the new functions are removed.
-- Titles, authors and covers that were edited stay as they are, and their history stays in reading_events.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE r record; got text;
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.reading_admin_update_digital(uuid,text,text,text)'::regprocedure)
     NOT IN ('1f6c8f65c3fa1028a61aadb3255093ac', '5914c5bfbe1133178171aa040ab64fc5') THEN
    RAISE EXCEPTION 'STAGE202 rollback: reading_admin_update_digital changed after Stage 202; stop and compare first';
  END IF;
  -- a later stage replaces some of these: roll that back first
  IF to_regclass('private.reading_cover_uploads') IS NOT NULL THEN
    RAISE EXCEPTION 'STAGE202 rollback: Stage 205 is applied; roll it back first';
  END IF;
  -- each function to be dropped is the one Stage 202 made, or is already gone
  FOR r IN SELECT * FROM (VALUES
      ('public.reading_admin_details(uuid)', 'd30ca5fcdf0adb9305bff68487173e7a'),
      ('public.reading_admin_save_details(uuid,text,text,text,jsonb)', '9f837cfd13e0ed0593fac99771114861'),
      ('public.reading_admin_restore_details(uuid,bigint)', 'e3c4fbdc053ac061fc882776ff3b163b'),
      ('public.reading_admin_cover_source(uuid,text)', '93b40d473574b713b9c032224420679b'),
      ('private.reading_clean_line(text)', '56ef1350a7d48641f37c375e11a3de07'),
      ('private.reading_details_snapshot(uuid)', '7b2c571608a02dba7b82d324b0c26c1a'),
      ('private.reading_details_source(uuid)', '183f449f5ea895bf0cd48b99887ec33e')
  ) AS t(fn, expected)
  LOOP
    SELECT md5(p.prosrc) INTO got FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn);
    IF got IS NOT NULL AND got <> r.expected THEN
      RAISE EXCEPTION 'STAGE202 rollback: % changed after Stage 202; stop and compare first', r.fn;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE (n.nspname, p.proname) IN (('public', 'reading_admin_details'), ('public', 'reading_admin_save_details'),
               ('public', 'reading_admin_restore_details'), ('public', 'reading_admin_cover_source'))
             AND p.oid NOT IN (SELECT to_regprocedure(s)::oid FROM unnest(ARRAY['public.reading_admin_details(uuid)',
               'public.reading_admin_save_details(uuid,text,text,text,jsonb)', 'public.reading_admin_restore_details(uuid,bigint)',
               'public.reading_admin_cover_source(uuid,text)']) s WHERE to_regprocedure(s) IS NOT NULL)) THEN
    RAISE EXCEPTION 'STAGE202 rollback: another form of one of these functions exists; stop and compare first';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.reading_admin_update_digital(p_edition_id uuid, p_title text, p_author text, p_cover_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.kind <> 'digital' THEN RAISE EXCEPTION 'Book-linked editions take their metadata from the book' USING errcode = '22023'; END IF;
  IF nullif(btrim(coalesce(p_title, '')), '') IS NULL THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  UPDATE public.reading_editions SET title = btrim(p_title), author = nullif(btrim(coalesce(p_author, '')), ''), cover_url = nullif(btrim(coalesce(p_cover_url, '')), ''), updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'metadata_updated', NULL);
  RETURN public.reading_admin_get(e.id);
END
$function$;

DROP FUNCTION IF EXISTS public.reading_admin_details(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_save_details(uuid, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.reading_admin_restore_details(uuid, bigint);
DROP FUNCTION IF EXISTS public.reading_admin_cover_source(uuid, text);
DROP FUNCTION IF EXISTS private.reading_clean_line(text);
DROP FUNCTION IF EXISTS private.reading_details_snapshot(uuid);
DROP FUNCTION IF EXISTS private.reading_details_source(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
