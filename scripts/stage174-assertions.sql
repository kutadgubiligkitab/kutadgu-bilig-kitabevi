-- Behaviour of Stage 174 on a throwaway database that already holds Stages 168, 169, 172, 173 and 174. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 3) n;
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at)
  SELECT id, 'ئەزا ' || right(id::text, 1), now() FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-00000000000_';
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE '00000000-0000-4000-8000-00000000000' || n END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n)::text END, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;
CREATE FUNCTION pg_temp.stats() RETURNS text LANGUAGE sql AS $$ SELECT concat_ws('/', s->>'booksRead', s->>'pagesRead', s->>'booksThisMonth') FROM (SELECT public.reading_my_page()->'stats' AS s) x $$;
CREATE FUNCTION pg_temp.listed() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(string_agg(r->>'editionId' || ':' || (r->>'pageNumber'), ',' ORDER BY r->>'editionId'), '') FROM jsonb_array_elements(public.reading_my_page()->'reading') r $$;
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES ('dg-done', 'digital', 'Finished book', 'published', 'public');

-- member 1 reads a little of one book and all of another; member 2 reads too
SELECT pg_temp.as_user(1);
SELECT public.reading_progress_save('dg-open', 3, 10, '{1,2,3}');
SELECT public.reading_progress_save('dg-done', 4, 4, '{1,2,3,4}');
SELECT pg_temp.as_user(2);
SELECT public.reading_progress_save('dg-open', 7, 10, '{6,7}');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(pg_temp.stats() = '1/7/1' AND pg_temp.listed() = 'dg-open:3', 'before: ' || pg_temp.stats() || ' ' || pg_temp.listed());

-- taking a book off the list keeps the place and the numbers, and opening it again brings it back
SELECT public.reading_progress_hide('dg-open', true);
SELECT pg_temp.check(pg_temp.listed() = '' AND pg_temp.stats() = '1/7/1', 'hidden');
SELECT pg_temp.check(public.reading_history_state()->'hidden' = '["dg-open"]'::jsonb AND public.reading_history_state()->>'clearedAt' IS NULL, 'state');
SELECT pg_temp.check((SELECT page_number = 3 FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000001' AND edition_key = 'dg-open'), 'place kept');
SELECT public.reading_progress_hide('dg-open', false);
SELECT pg_temp.check(pg_temp.listed() = 'dg-open:3', 'restored');
SELECT public.reading_progress_hide('dg-open', true);
SELECT public.reading_progress_save('dg-open', 4, 10, '{4}');
SELECT pg_temp.check(pg_temp.listed() = 'dg-open:4' AND pg_temp.stats() = '1/8/1', 'reading it again brings it back');

-- the public member page leaves a hidden book out too
CREATE TEMP TABLE k AS SELECT member_key AS id FROM public.reading_member_profiles WHERE user_id = '00000000-0000-4000-8000-000000000001';
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(jsonb_array_length(public.reading_member_page(id)->'reading') = 1, 'member page lists it') FROM k;
SELECT pg_temp.as_user(1);
SELECT public.reading_progress_hide('dg-open', true);
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(jsonb_array_length(public.reading_member_page(id)->'reading') = 0, 'member page leaves a hidden book out') FROM k;
SELECT pg_temp.as_user(1);
SELECT public.reading_progress_hide('dg-open', false);

-- another member's row is never touched
SELECT pg_temp.as_user(2);
SELECT public.reading_progress_hide('dg-done', true);
SELECT public.reading_history_reset(false);
SELECT pg_temp.check(pg_temp.stats() = '0/0/0' AND pg_temp.listed() = 'dg-open:7', 'member 2 reset their own');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(pg_temp.stats() = '1/8/1' AND pg_temp.listed() = 'dg-open:4', 'member 1 untouched');

-- numbers only: zero, list and places stay, counting starts again
SELECT public.reading_history_reset(false);
SELECT pg_temp.check(pg_temp.stats() = '0/0/0' AND pg_temp.listed() = 'dg-open:4', 'numbers only: ' || pg_temp.stats() || ' ' || pg_temp.listed());
SELECT public.reading_progress_save('dg-open', 5, 10, '{4,5}');
SELECT pg_temp.check(pg_temp.stats() = '0/2/0', 'pages count again: ' || pg_temp.stats());
SELECT public.reading_progress_save('dg-done', 4, 4, '{4}');
SELECT pg_temp.check(pg_temp.stats() = '0/3/0' AND pg_temp.listed() = 'dg-open:5', 'a finished book stays off the list and is not counted yet');
SELECT public.reading_progress_save('dg-done', 4, 4, '{1,2,3,4}');
SELECT pg_temp.check(pg_temp.stats() = '1/6/1', 'finished again after the reset: ' || pg_temp.stats());

-- everything: the member's own rows go, likes and bookmarks stay, the public read counts do not move
SELECT public.reading_like_set('dg-open', true);
SELECT public.reading_bookmark_set('dg-open', 'p5', 5, true);
SELECT public.reading_record_view('dg-open', repeat('a', 64));
CREATE TEMP TABLE counts AS SELECT (SELECT count(*) FROM private.reading_view_sessions) AS s, (SELECT sum(total_readers) FROM public.reading_view_stats) AS t;
SELECT pg_temp.check((public.reading_history_reset(true)->>'clearedAt') IS NOT NULL, 'cleared');
SELECT pg_temp.check(pg_temp.stats() = '0/0/0' AND pg_temp.listed() = '', 'everything gone');
SELECT pg_temp.check((public.reading_history_state()->>'clearedAt') IS NOT NULL AND public.reading_history_state()->'hidden' = '[]'::jsonb, 'state after clearing');
SELECT pg_temp.check(jsonb_array_length(public.reading_my_page()->'liked') = 1 AND jsonb_array_length(public.reading_book_state('dg-open')->'bookmarks') = 1, 'likes and bookmarks stay');
SELECT pg_temp.check((SELECT count(*) FROM private.reading_view_sessions) = c.s AND (SELECT sum(total_readers) FROM public.reading_view_stats) = c.t AND c.s > 0, 'read counts stay') FROM counts c;
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.listed() = 'dg-open:7' AND public.reading_history_state()->>'clearedAt' IS NULL, 'member 2 keeps theirs');

-- guests and direct access
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_history_reset(true)') = '42501' AND pg_temp.code('SELECT public.reading_history_state()') = '42501'
  AND pg_temp.code('SELECT public.reading_progress_hide(''dg-open'', true)') = '42501', 'guests cannot');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_history_reset(NULL)') = '22023', 'no choice, nothing happens');
SELECT pg_temp.check(NOT has_function_privilege('anon', 'public.reading_history_reset(boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.reading_progress_hide(text,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.reading_history_state()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.reading_history_reset(boolean)', 'EXECUTE'), 'grants');
SELECT pg_temp.check(NOT has_table_privilege('authenticated', 'public.reading_history_clears', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.reading_member_progress', 'UPDATE')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.reading_history_clears'::regclass), 'tables closed');
SELECT 'STAGE174 assertions: PASS';
ROLLBACK;
