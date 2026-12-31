-- Undo of Stage 196: puts the eight places back as they were. Safe to run twice. It reopens them to an admin session that has
-- not passed the two-step code.

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.unpatch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) = 0 THEN
    IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 196 undo: % is not as expected', p_fn; END IF;
    RETURN;
  END IF;
  EXECUTE replace(v_def, p_new, p_old);
END
$$;

SELECT pg_temp.unpatch('public.save_cover_meta(text,jsonb)',
  $old$if not (v_admin or public.is_kutadgu_book_staff()) then$old$,
  $new$if coalesce(auth.jwt()->>'aal', '') <> 'aal2' or not (v_admin or public.is_kutadgu_book_staff()) then$new$);

SELECT pg_temp.unpatch('private.reading_feature(text,uuid)',
  $old$WHERE a.user_id = p_user))$old$,
  $new$WHERE a.user_id = p_user) AND (p_user IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.unpatch('public.reading_note_save(uuid,text,text,integer,text,text,integer)',
  $old$AND (x.audience = 'public' OR public.is_kutadgu_admin());$old$,
  $new$AND (x.audience = 'public' OR (public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2'));$new$);

SELECT pg_temp.unpatch('public.search_reading_books(text)',
  $old$OR public.is_kutadgu_admin())$old$,
  $new$OR (public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.unpatch('public.reading_daily_quote(date)',
  $old$AND public.is_kutadgu_admin() THEN p_day$old$,
  $new$AND public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2' THEN p_day$new$);

SELECT pg_temp.unpatch('private.reading_name_change_at(uuid)',
  $old$AND NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user)$old$,
  $new$AND NOT (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user) AND (p_user IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.unpatch('private.reading_name_limit()',
  $old$WHERE a.user_id = NEW.user_id) THEN RETURN NEW; END IF;$old$,
  $new$WHERE a.user_id = NEW.user_id) AND (NEW.user_id IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2') THEN RETURN NEW; END IF;$new$);

DO $$
DECLARE r record; v_now text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('book_reviews', 'hide blocked review authors'), ('book_review_replies', 'hide blocked reply authors')) v(tab, pol) LOOP
    SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_now FROM pg_policy p
     WHERE p.polrelid = ('public.' || r.tab)::regclass AND p.polname = r.pol;
    IF v_now !~ 'aal2' THEN CONTINUE; END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I USING ((user_id = (SELECT auth.uid())) OR (NOT public.book_review_author_is_blocked(user_id))'
      || ' OR public.is_kutadgu_admin())', r.pol, r.tab);
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
