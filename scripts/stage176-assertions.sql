-- Behaviour of Stage 176 on a throwaway database that already holds Stages 168, 169, 172, 173, 174, 175 and 176. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 4) n;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000001');
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE '00000000-0000-4000-8000-00000000000' || n END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n)::text END, true) $$;
CREATE FUNCTION pg_temp.as_admin(aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', '00000000-0000-4000-8000-000000000001', true), set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000001', 'aal', aal)::text, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

-- four reading books: two public (older, newer), one still a preview, one hidden
CREATE TEMP TABLE e AS WITH x AS (
  INSERT INTO public.reading_editions (edition_key, kind, title, status, audience, published_at)
  VALUES ('dg-old', 'digital', 'old', 'draft', 'preview', NULL), ('dg-new', 'digital', 'new', 'draft', 'preview', NULL),
         ('dg-pre', 'digital', 'preview', 'draft', 'preview', NULL), ('dg-hid', 'digital', 'hidden', 'draft', 'preview', NULL)
  RETURNING id, edition_key) SELECT * FROM x;
SELECT set_config('kutadgu.publish_job', 'test', true);
CREATE TEMP TABLE v AS WITH x AS (
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, page_count, verified_at, source_key)
  SELECT gen_random_uuid(), e.id, 1, 'v1', 'prepared', 10, now(), 'reading-source/' || e.edition_key FROM e RETURNING id, edition_id) SELECT * FROM x;
UPDATE public.reading_editions r SET published_version_id = v.id, status = 'published', audience = 'public' FROM v WHERE v.edition_id = r.id;
UPDATE public.reading_editions SET published_at = '2026-02-01', first_published_at = '2026-02-01' WHERE edition_key = 'dg-old';
UPDATE public.reading_editions SET published_at = '2026-03-01', first_published_at = '2026-03-01' WHERE edition_key IN ('dg-new', 'dg-pre', 'dg-hid');
UPDATE public.reading_editions SET audience = 'preview' WHERE edition_key = 'dg-pre';
UPDATE public.reading_editions SET status = 'hidden' WHERE edition_key = 'dg-hid';

-- ---- admin ----
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_kids()$q$) = '42501' AND pg_temp.code($q$SELECT public.reading_admin_kids_set((SELECT id FROM e LIMIT 1), true, false)$q$) = '42501', 'a member is not admin');
SELECT pg_temp.as_admin('aal1');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_kids_set((SELECT id FROM e LIMIT 1), true, false)$q$) = '42501', 'two-step login is needed');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_kids() = '{"kids": [], "recommended": []}'::jsonb, 'reading books start off');
SELECT pg_temp.check(public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-old'), false, true) = '{"kids": false, "recommended": false}'::jsonb, 'no recommendation without the kids switch');
SELECT pg_temp.check(pg_temp.code($q$UPDATE public.reading_editions SET kids_recommended_at = now() WHERE edition_key = 'dg-old'$q$) = '23514', 'the constraint holds it too');
SELECT public.reading_admin_kids_set(id, true, false) FROM e;
SELECT pg_temp.check(public.reading_kids_shelf() = '{"books": ["dg-new", "dg-old"], "recommended": []}'::jsonb, 'only public books, newest first: ' || public.reading_kids_shelf()::text);
SELECT public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-new'), true, true);
SELECT pg_sleep(0.02);
SELECT public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-old'), true, true);
SELECT public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-pre'), true, true);
SELECT pg_temp.check(public.reading_kids_shelf()->'recommended' = '["dg-old", "dg-new"]'::jsonb, 'newest pick first, public only');
SELECT public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-old'), false, true);
SELECT pg_temp.check(public.reading_kids_shelf() = '{"books": ["dg-new"], "recommended": ["dg-new"]}'::jsonb, 'kids off turns the recommendation off');
SELECT public.reading_admin_kids_set((SELECT id FROM e WHERE edition_key = 'dg-old'), true, false);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_kids_set(gen_random_uuid(), true, false)$q$) = 'P0002' AND pg_temp.code($q$SELECT public.reading_admin_kids_set((SELECT id FROM e LIMIT 1), NULL, false)$q$) = '22023', 'bad calls');

-- ---- finished marks ----
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_kids_marks()$q$) = '42501' AND pg_temp.code($q$SELECT public.reading_kids_mark_set('dg-new', true)$q$) = '42501', 'a guest has no marks');
SELECT pg_temp.check(public.reading_kids_shelf()->'books' = '["dg-new", "dg-old"]'::jsonb, 'a guest sees the shelf');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_kids_marks() = '[]'::jsonb, 'none yet');
SELECT pg_temp.check(public.reading_kids_mark_set('dg-new', true)->>'result' = 'ok' AND public.reading_kids_mark_set('dg-new', true)->>'result' = 'ok', 'marked, twice is once');
SELECT pg_temp.check(public.reading_kids_mark_set('dg-pre', true)->>'result' = 'ignored' AND public.reading_kids_mark_set('dg-hid', true)->>'result' = 'ignored' AND public.reading_kids_mark_set('nothing', true)->>'result' = 'ignored', 'only public kids books');
SELECT public.reading_kids_mark_set('dg-old', true, 3600);
SELECT pg_temp.check(public.reading_kids_marks() = '["dg-new", "dg-old"]'::jsonb, 'latest first: ' || public.reading_kids_marks()::text);
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(public.reading_kids_marks() = '[]'::jsonb, 'another member sees none');
SELECT public.reading_kids_mark_set('dg-new', false);
SELECT public.reading_kids_mark_set('dg-new', true);
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_kids_mark_set('dg-old', false)->>'result' = 'ok', 'removed');
SELECT pg_temp.check(public.reading_kids_marks() = '["dg-new"]'::jsonb, 'own only');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_kids_finished) = 2, 'the other member keeps theirs');

-- the table itself: a signed-in member reads only their own rows and writes nothing
GRANT USAGE ON SCHEMA auth TO authenticated;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.reading_kids_finished) <> 1 THEN RAISE EXCEPTION 'FAILED: row level security shows other members'; END IF;
  BEGIN
    INSERT INTO public.reading_kids_finished (user_id, edition_key) VALUES ('00000000-0000-4000-8000-000000000002', 'dg-old');
    RAISE EXCEPTION 'FAILED: direct insert';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    DELETE FROM public.reading_kids_finished;
    RAISE EXCEPTION 'FAILED: direct delete';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.reading_kids_finished;
    RAISE EXCEPTION 'FAILED: a guest reads the table';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.reading_kids_marks();
    RAISE EXCEPTION 'FAILED: a guest may not call marks';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM public.reading_kids_shelf();
END
$$;
RESET ROLE;

-- ---- the member's reset ----
SELECT pg_temp.as_user(2);
SELECT public.reading_history_reset(false);
SELECT pg_temp.check(public.reading_kids_marks() = '["dg-new"]'::jsonb, '«reset the numbers» keeps the badges');
SELECT public.reading_history_reset(true);
SELECT pg_temp.check(public.reading_kids_marks() = '[]'::jsonb, '«clear everything» removes the badges');
SELECT pg_temp.check(public.reading_kids_mark_set('dg-new', true, 600)->>'result' = 'ignored', 'a mark from before the clear does not come back');
SELECT pg_temp.check(public.reading_kids_mark_set('dg-new', true)->>'result' = 'ok', 'finishing again');
SELECT pg_temp.check(public.reading_kids_marks() = '["dg-new"]'::jsonb, 'finishing again counts');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(public.reading_kids_marks() = '["dg-new"]'::jsonb, 'another member is not touched');

-- a deleted book or account takes its marks with it
DELETE FROM public.reading_editions WHERE edition_key = 'dg-old';
SELECT pg_temp.as_user(4);
SELECT public.reading_kids_mark_set('dg-new', true);
DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000004';
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM public.reading_kids_finished WHERE user_id = '00000000-0000-4000-8000-000000000004'), 'account deletion');

SELECT 'STAGE176 assertions: PASS';
ROLLBACK;
