-- Stage 196: no admin privilege before the two-step code.
--
-- The admin functions and rules already ask for aal2. These eight places trusted the account alone:
--   1. save_cover_meta (admin and book staff): wrote a cover's display data.
--   2. private.reading_feature, mode 'admin': opened features not yet released (today the readers' notes).
--   3. reading_note_save: a note on a book that is not public yet.
--   4. search_reading_books: found books that are unpublished or not public yet.
--   5. reading_daily_quote: previewed any day's quote.
--   6. reading_name_change_at and reading_name_limit: no 30-day limit on the admin's own name.
--   7. and 8. "hide blocked review authors" / "hide blocked reply authors": showed reviews of blocked authors.
--
-- reading_feature still answers for the admin when someone else's request or a server job asks about them, so their
-- notifications go on being sent.
--
-- Needs Stages 185, 192 and 194. Functions are changed by replacing one phrase inside each, so the rest of the live text is
-- left as it is. Stops without changing anything if a function or rule does not read as expected. Safe to run twice.
-- Running an earlier stage again (168, 178A, 179, 185, 192, 193 or 194) can reopen a place: run this one again after it.
-- Undo: STAGE196_ADMIN_AAL2_ROLLBACK.sql

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 196: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

SELECT pg_temp.patch('public.save_cover_meta(text,jsonb)',
  $old$if not (v_admin or public.is_kutadgu_book_staff()) then$old$,
  $new$if coalesce(auth.jwt()->>'aal', '') <> 'aal2' or not (v_admin or public.is_kutadgu_book_staff()) then$new$);

SELECT pg_temp.patch('private.reading_feature(text,uuid)',
  $old$WHERE a.user_id = p_user))$old$,
  $new$WHERE a.user_id = p_user) AND (p_user IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.patch('public.reading_note_save(uuid,text,text,integer,text,text,integer)',
  $old$AND (x.audience = 'public' OR public.is_kutadgu_admin());$old$,
  $new$AND (x.audience = 'public' OR (public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2'));$new$);

SELECT pg_temp.patch('public.search_reading_books(text)',
  $old$OR public.is_kutadgu_admin())$old$,
  $new$OR (public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.patch('public.reading_daily_quote(date)',
  $old$AND public.is_kutadgu_admin() THEN p_day$old$,
  $new$AND public.is_kutadgu_admin() AND coalesce(auth.jwt()->>'aal', '') = 'aal2' THEN p_day$new$);

SELECT pg_temp.patch('private.reading_name_change_at(uuid)',
  $old$AND NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user)$old$,
  $new$AND NOT (EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user) AND (p_user IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2'))$new$);

SELECT pg_temp.patch('private.reading_name_limit()',
  $old$WHERE a.user_id = NEW.user_id) THEN RETURN NEW; END IF;$old$,
  $new$WHERE a.user_id = NEW.user_id) AND (NEW.user_id IS DISTINCT FROM auth.uid() OR coalesce(auth.jwt()->>'aal', '') = 'aal2') THEN RETURN NEW; END IF;$new$);

DO $$
DECLARE r record; v_now text;
  -- the whole rule as it reads before this stage, so that nothing added to it later is written over
  v_was constant text := '^\(\(user_id = \( SELECT auth\.uid\(\) AS uid\)\) OR \(NOT (public\.)?book_review_author_is_blocked\(user_id\)\) OR (public\.)?is_kutadgu_admin\(\)\)$';
BEGIN
  FOR r IN SELECT * FROM (VALUES ('book_reviews', 'hide blocked review authors'), ('book_review_replies', 'hide blocked reply authors')) v(tab, pol) LOOP
    SELECT pg_get_expr(p.polqual, p.polrelid) INTO v_now FROM pg_policy p
     WHERE p.polrelid = ('public.' || r.tab)::regclass AND p.polname = r.pol;
    IF v_now ~ 'aal2' THEN CONTINUE; END IF;
    IF v_now IS NULL OR v_now !~ v_was THEN RAISE EXCEPTION 'Stage 196: the rule "%" is not as expected', r.pol; END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I USING ((user_id = (SELECT auth.uid())) OR (NOT public.book_review_author_is_blocked(user_id))'
      || ' OR (public.is_kutadgu_admin() AND (SELECT auth.jwt()->>''aal'') = ''aal2''))', r.pol, r.tab);
  END LOOP;
END
$$;

-- Final check: nothing is kept unless all eight places now ask for the code.
DO $$
DECLARE v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.save_cover_meta(text,jsonb)', 'private.reading_feature(text,uuid)',
      'public.reading_note_save(uuid,text,text,integer,text,text,integer)', 'public.search_reading_books(text)',
      'public.reading_daily_quote(date)', 'private.reading_name_change_at(uuid)', 'private.reading_name_limit()'] LOOP
    IF position('aal2' IN (SELECT prosrc FROM pg_proc WHERE oid = v_fn::regprocedure)) = 0 THEN
      RAISE EXCEPTION 'Stage 196: % does not ask for the code', v_fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND permissive = 'RESTRICTIVE' AND qual ~ 'aal2'
       AND (tablename, policyname) IN (('book_reviews', 'hide blocked review authors'), ('book_review_replies', 'hide blocked reply authors'))) <> 2 THEN
    RAISE EXCEPTION 'Stage 196: the two review rules do not ask for the code';
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
