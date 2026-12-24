-- Behaviour of Stage 173 on a throwaway database that already holds Stages 168, 169, 172 and 173. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 6) n;
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at)
  SELECT id, 'ئەزا ' || right(id::text, 1), now() FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-00000000000_';
INSERT INTO public.admin_users VALUES ('00000000-0000-4000-8000-000000000006');
CREATE FUNCTION pg_temp.as_user(n integer, level text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE '00000000-0000-4000-8000-00000000000' || n END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n, 'aal', level)::text END, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

-- a topic of member 1 with 45 replies
SELECT pg_temp.as_user(1);
CREATE TEMP TABLE p AS SELECT (public.reading_post_add(p_topic => 'books', p_body => 'تېما')->>'id')::uuid AS id;
INSERT INTO public.reading_post_replies(post_id, user_id, body, created_at)
  SELECT p.id, ('00000000-0000-4000-8000-00000000000' || (2 + n % 2))::uuid, 'ئىنكاس ' || n, now() - interval '1 day' + n * interval '1 minute'
  FROM p, generate_series(1, 44) n;
CREATE TEMP TABLE mine AS SELECT (public.reading_reply_add(id, 'ئىگىسىنىڭ جاۋابى')->>'id')::uuid AS id FROM p;

-- pages of twenty, no limit on the whole
SELECT pg_temp.check(jsonb_array_length(public.reading_thread(id)->'replies') = 20 AND (public.reading_thread(id)->>'more')::boolean
  AND (public.reading_thread(id)->'post'->>'replyCount')::int = 45, 'first page') FROM p;
CREATE TEMP TABLE page1 AS SELECT public.reading_thread(id)->'replies' AS r FROM p;
CREATE TEMP TABLE page2 AS SELECT public.reading_thread(id, (r->19->>'createdAt')::timestamptz, (r->19->>'id')::uuid) AS t FROM p, page1;
SELECT pg_temp.check(t->'replies'->0->>'body' = 'ئىنكاس 21' AND (t->>'more')::boolean, 'second page follows the first') FROM page2;
SELECT pg_temp.check(jsonb_array_length(t->'replies') = 5 AND NOT (t->>'more')::boolean AND (t->'replies'->4->>'owner')::boolean
  AND NOT (t->'replies'->0->>'owner')::boolean, 'last page and the owner label')
  FROM (SELECT public.reading_thread(p.id, (t->'replies'->19->>'createdAt')::timestamptz, (t->'replies'->19->>'id')::uuid) AS t FROM p, page2) x;
SELECT pg_temp.check(jsonb_array_length(public.reading_thread(p.id, p_focus => mine.id)->'replies') = 45, 'a notification reaches a late reply') FROM p, mine;
SELECT pg_temp.check(jsonb_array_length(public.reading_post_get(id)->'replies') = 45, 'the installed app still reads') FROM p;

-- likes on replies: counted, taken back, one grouped message
CREATE TEMP TABLE a AS SELECT id FROM public.reading_post_replies WHERE body = 'ئىنكاس 2';
SELECT pg_temp.as_user(4); SELECT public.reading_reply_like_set(id, true) FROM a;
SELECT pg_temp.as_user(5); SELECT public.reading_reply_like_set(id, true) FROM a;
SELECT pg_temp.check((SELECT count(*) = 1 AND bool_and(title LIKE '% ۋە باشقا 1 كىشى ئىنكاسىڭىزنى ياقتۇردى' AND data->>'replyId' = a.id::text)
  FROM public.reading_notices, a WHERE kind = 'reply_like' GROUP BY a.id), 'one notice for two likes');
SELECT pg_temp.check((public.reading_reply_like_set(id, false)->>'count')::int = 1, 'taken back') FROM a;
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(public.reading_thread(p.id)->'replies'->1->>'likeCount' = '1' AND NOT (public.reading_thread(p.id)->'replies'->1->>'liked')::boolean, 'count in the thread') FROM p;
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_reply_like_set(''' || id || ''', true)') = '42501', 'guests cannot like') FROM a;
SELECT pg_temp.check((public.reading_thread(id)->>'found')::boolean, 'guests read') FROM p;

-- closing: admin with the second step only, refused by the table itself, nothing deleted
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_admin_post_close(''' || id || ''', true)') = '42501', 'a member cannot close') FROM p;
SELECT pg_temp.as_user(6, 'aal1');
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_admin_post_close(''' || id || ''', true)') = '42501', 'admin without the code cannot close') FROM p;
SELECT pg_temp.as_user(6);
SELECT public.reading_admin_post_close(id, true) FROM p;
SELECT pg_temp.as_user(2);
UPDATE public.reading_post_replies SET created_at = created_at - interval '1 minute' WHERE user_id = '00000000-0000-4000-8000-000000000002';
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_reply_add(''' || id || ''', ''يېڭى'')') = 'P0612', 'closed refuses a reply') FROM p;
SELECT pg_temp.check(pg_temp.code('INSERT INTO public.reading_post_replies(post_id, user_id, body) VALUES (''' || id || ''', ''00000000-0000-4000-8000-000000000002'', ''x'')') = 'P0612',
  'closed refuses a direct insert') FROM p;
SELECT pg_temp.check((public.reading_thread(id)->'post'->>'closed')::boolean AND (public.reading_thread(id)->'post'->>'replyCount')::int = 45, 'still all visible') FROM p;
SELECT pg_temp.as_user(6);
SELECT pg_temp.check((public.reading_admin_posts()->'items'->0->>'closed')::boolean, 'admin list');
SELECT public.reading_admin_post_close(id, false) FROM p;
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_reply_add(''' || id || ''', ''قايتا ئېچىلدى'')') = 'ok', 'reopened') FROM p;

-- the book list: recommended, today's book, most read, most liked
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES
  ('dg-two', 'digital', 'Two', 'published', 'public'), ('dg-three', 'digital', 'Three', 'published', 'public');
SELECT pg_temp.check(public.reading_shelf_marks()->>'today' IS NULL AND public.reading_shelf_marks()->'recommended' = '[]'::jsonb, 'nothing recommended, nothing shown');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_admin_recommend_set(id, true) FROM public.reading_editions WHERE edition_key = ''dg-two''') = '42501', 'members cannot recommend');
SELECT pg_temp.as_user(6);
SELECT public.reading_admin_recommend_set(id, true) FROM public.reading_editions WHERE edition_key = 'dg-two';
SELECT public.reading_admin_recommend_set(id, true) FROM public.reading_editions WHERE edition_key = 'dg-three';
SELECT public.reading_admin_recommend_set(id, true) FROM public.reading_editions WHERE edition_key = 'dg-hidden';
SELECT pg_temp.check(jsonb_array_length(public.reading_admin_recommended()) = 3, 'admin sees all switches');
SELECT pg_temp.as_user(NULL);
CREATE TEMP TABLE first_pick AS SELECT public.reading_shelf_marks()->>'today' AS key;
SELECT pg_temp.check(key = 'dg-two', 'the first recommendation is picked, a hidden book is not') FROM first_pick;
SELECT pg_temp.check(public.reading_shelf_marks()->>'today' = key AND jsonb_array_length(public.reading_shelf_marks()->'recommended') = 2, 'the same all day') FROM first_pick;
UPDATE private.reading_daily_pick SET day = day - 1;
SELECT pg_temp.check(public.reading_shelf_marks()->>'today' = 'dg-three', 'the next day the other one');
UPDATE private.reading_daily_pick SET day = day - 1;
SELECT pg_temp.check(public.reading_shelf_marks()->>'today' = 'dg-two', 'then round again');

INSERT INTO private.reading_view_sessions (edition_id, session_hash, day)
  SELECT e.id, md5(e.edition_key || n) || md5(n::text), (now() AT TIME ZONE 'utc')::date - CASE WHEN e.edition_key = 'dg-open' THEN 40 ELSE 1 END
  FROM public.reading_editions e, generate_series(1, 5) n WHERE e.edition_key IN ('dg-open', 'dg-two', 'dg-three') AND (e.edition_key <> 'dg-two' OR n < 3);
INSERT INTO public.reading_likes (user_id, edition_key) VALUES ('00000000-0000-4000-8000-000000000001', 'dg-two'), ('00000000-0000-4000-8000-000000000002', 'dg-two'),
  ('00000000-0000-4000-8000-000000000001', 'dg-open');
SELECT private.reading_shelf_refresh();
SELECT pg_temp.check(public.reading_shelf_marks()->'popular' = '[]'::jsonb AND public.reading_shelf_marks()->'reads' = '["dg-three", "dg-two"]'::jsonb,
  'under ten reads: an order, but no ribbon; reads older than thirty days do not count');
-- nine reads are not enough, ten are
INSERT INTO private.reading_view_sessions (edition_id, session_hash, day)
  SELECT e.id, md5('more' || e.edition_key || n) || md5(n::text), (now() AT TIME ZONE 'utc')::date - 2
  FROM public.reading_editions e, generate_series(1, 7) n WHERE (e.edition_key = 'dg-three' AND n <= 5) OR (e.edition_key = 'dg-two' AND n <= 7);
SELECT private.reading_shelf_refresh();
SELECT pg_temp.check(public.reading_shelf_marks()->'popular' = '["dg-three"]'::jsonb, 'ten reads for the ribbon, nine are not enough');
-- never more than ten books
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience)
  SELECT 'dg-many-' || k, 'digital', 'Many', 'published', 'public' FROM generate_series(1, 12) k;
INSERT INTO private.reading_view_sessions (edition_id, session_hash, day)
  SELECT e.id, md5('many' || e.edition_key || n) || md5(n::text), (now() AT TIME ZONE 'utc')::date
  FROM public.reading_editions e, generate_series(1, 11) n WHERE e.edition_key LIKE 'dg-many-%';
SELECT private.reading_shelf_refresh();
SELECT pg_temp.check(jsonb_array_length(public.reading_shelf_marks()->'popular') = 10, 'at most ten ribbons');
SELECT pg_temp.check(public.reading_shelf_marks()->'likes' = '["dg-two", "dg-open"]'::jsonb, 'likes order');
SELECT pg_temp.check(public.reading_shelf_marks()::text !~ '[^-a-z][0-9]+[,}\]]', 'no numbers leave');

-- privileges
SELECT pg_temp.check(NOT has_table_privilege('anon', 'public.reading_reply_likes', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.reading_recommended', 'INSERT'), 'tables closed');
SELECT pg_temp.check(has_function_privilege('anon', 'public.reading_shelf_marks()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.reading_reply_like_set(uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.reading_admin_post_close(uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.reading_sender_claim()', 'EXECUTE'), 'grants');
SELECT 'STAGE173 assertions: PASS';
ROLLBACK;
