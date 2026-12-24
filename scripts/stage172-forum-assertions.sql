-- Behaviour of Stage 172 on a throwaway database that already holds Stages 168, 169 and 172. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 6) n;
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at)
  SELECT id, 'ئەزا ' || right(id::text, 1), now() FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-00000000000_';
INSERT INTO public.admin_users VALUES ('00000000-0000-4000-8000-000000000006');
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE '00000000-0000-4000-8000-00000000000' || n END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n, 'aal', 'aal2')::text END, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

-- writing: the installed app's four named arguments still work, a new post needs no title, new topics and the source line
SELECT pg_temp.as_user(1);
SELECT public.reading_post_add(p_topic => 'books', p_title => 'كونا ماۋزۇ', p_body => 'كونا ئەپنىڭ يازمىسى', p_edition_key => NULL);
UPDATE public.reading_posts SET created_at = created_at - interval '1 minute';
SELECT public.reading_post_add(p_topic => 'verse', p_body => 'بىرىنچى قۇر' || chr(10) || 'ئىككىنچى قۇر', p_source => 'بۇخارى', p_question => true);
SELECT pg_temp.check((SELECT count(*) = 1 FROM public.reading_posts WHERE title = '' AND source = 'بۇخارى' AND is_question), 'verse post');
UPDATE public.reading_posts SET created_at = created_at - interval '1 minute';
SELECT pg_temp.check(pg_temp.code($q$ SELECT public.reading_post_add(p_topic => 'sayings', p_body => 'سۆز', p_source => 'دەرھال') $q$) = 'ok', 'sayings');
SELECT pg_temp.check((SELECT source = '' FROM public.reading_posts WHERE topic = 'sayings'), 'source only for verse');
SELECT pg_temp.check(pg_temp.code($q$ SELECT public.reading_post_add(p_topic => 'x', p_body => 'a') $q$) = '22023', 'bad topic');

-- pictures: only a checked one of the writer that is really stored
UPDATE public.reading_posts SET created_at = created_at - interval '1 hour';
CREATE TEMP TABLE img AS SELECT public.reading_post_image_begin()->>'path' AS path;
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_post_add(p_topic => ''other'', p_body => ''a'', p_image_path => ''' || path || ''')') = 'P0002', 'unchecked picture refused') FROM img;
SELECT public.reading_post_image_approve(path, 1200, 900) FROM img;
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_post_add(p_topic => ''other'', p_body => ''a'', p_image_path => ''' || path || ''')') = 'P0002', 'unstored picture refused') FROM img;
INSERT INTO storage.objects(bucket_id, name, created_at) SELECT 'reading-post-images', path, now() - interval '2 hours' FROM img;
SELECT pg_temp.check((SELECT count(*) = 1 FROM private.reading_post_orphan_files()), 'an unposted picture is an orphan');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_post_add(p_topic => ''other'', p_body => ''a'', p_image_path => ''' || path || ''')') = 'P0002', 'another member''s picture refused') FROM img;
SELECT pg_temp.as_user(1);
SELECT public.reading_post_add(p_topic => 'other', p_body => 'رەسىملىك', p_image_path => path) FROM img;
SELECT pg_temp.check((SELECT count(*) = 0 FROM private.reading_post_orphan_files()), 'a posted picture stays');

-- likes: counted, taken back, one grouped message
CREATE TEMP TABLE p AS SELECT id FROM public.reading_posts WHERE body = 'رەسىملىك';
SELECT pg_temp.as_user(2); SELECT public.reading_post_like_set(id, true) FROM p;
SELECT pg_temp.as_user(3); SELECT pg_temp.check((public.reading_post_like_set(id, true)->>'count')::int = 2, 'two likes') FROM p;
SELECT pg_temp.check((SELECT count(*) = 1 AND bool_and(title LIKE '%باشقا 1 كىشى%') FROM public.reading_notices WHERE kind = 'post_like'), 'grouped');
SELECT pg_temp.check((public.reading_post_like_set(id, false)->>'count')::int = 1, 'unlike') FROM p;
UPDATE public.reading_notices SET read_at = now() WHERE kind = 'post_like';
SELECT public.reading_post_like_set(id, true) FROM p;
SELECT pg_temp.check((SELECT read_at IS NOT NULL FROM public.reading_notices WHERE kind = 'post_like'), 'liking again is not news');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check((public.reading_post_get(id)->'post'->>'likeCount')::int = 2 AND public.reading_post_get(id)->'post'->'image'->>'width' = '1200', 'post json') FROM p;

-- saving is private
SELECT pg_temp.as_user(2); SELECT public.reading_post_save_set(id, true) FROM p;
SELECT pg_temp.check(jsonb_array_length(public.reading_saved_posts()->'items') = 1, 'saved list');
SELECT pg_temp.as_user(3); SELECT pg_temp.check(jsonb_array_length(public.reading_saved_posts()->'items') = 0, 'not for others');

-- questions
CREATE TEMP TABLE q AS SELECT id FROM public.reading_posts WHERE is_question;
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE a AS SELECT (public.reading_reply_add(id, 'جاۋاب')->>'id')::uuid AS id FROM q;
SELECT pg_temp.check(pg_temp.code('SELECT public.reading_post_helpful_set(''' || q.id || ''', ''' || a.id || ''')') = 'P0002', 'only the asker marks') FROM q, a;
SELECT pg_temp.as_user(1);
SELECT public.reading_post_helpful_set(q.id, a.id) FROM q, a;
SELECT pg_temp.check(public.reading_post_get(q.id)->'post'->>'helpfulReplyId' = a.id::text, 'marked') FROM q, a;
SELECT public.reading_post_helpful_set(id, NULL) FROM q;
SELECT pg_temp.check(public.reading_post_get(id)->'post'->>'helpfulReplyId' IS NULL, 'unmarked') FROM q;

-- three different members hide a post; the writer still sees it and is told
SELECT pg_temp.as_user(2); SELECT public.reading_report('post', id, 'spam') FROM p;
SELECT public.reading_report('post', id, 'spam') FROM p;
SELECT pg_temp.as_user(3); SELECT public.reading_report('post', id, 'abuse') FROM p;
SELECT pg_temp.check((SELECT status = 'visible' FROM public.reading_posts WHERE id = p.id), 'two are not enough') FROM p;
SELECT pg_temp.as_user(4); SELECT public.reading_report('post', id, 'other') FROM p;
SELECT pg_temp.check((SELECT status = 'hidden' FROM public.reading_posts WHERE id = p.id), 'three hide it') FROM p;
SELECT pg_temp.check(NOT (public.reading_post_get(id)->>'found')::boolean, 'gone for others') FROM p;
SELECT pg_temp.as_user(1);
SELECT pg_temp.check((public.reading_post_get(id)->'post'->>'hidden')::boolean, 'the writer sees it, marked') FROM p;
SELECT pg_temp.check((SELECT count(*) = 1 FROM public.reading_notices WHERE kind = 'post_hidden' AND user_id::text LIKE '%1'), 'told once');
SELECT pg_temp.as_user(6);
SELECT pg_temp.check((SELECT bool_and((x->>'hidden')::boolean AND (x->>'commentExists')::boolean AND x->>'image' IS NOT NULL) FROM jsonb_array_elements(public.reading_admin_reports()) x), 'admin sees it hidden');
SELECT public.reading_admin_resolve_report((SELECT id FROM public.reading_reports WHERE status = 'open' LIMIT 1), 'restore');
SELECT pg_temp.check((SELECT status = 'visible' FROM public.reading_posts WHERE id = p.id), 'restored') FROM p;
-- the same three cannot hide it again
SELECT pg_temp.as_user(2); SELECT public.reading_report('post', id, 'spam') FROM p;
SELECT pg_temp.as_user(3); SELECT public.reading_report('post', id, 'spam') FROM p;
SELECT pg_temp.as_user(4); SELECT public.reading_report('post', id, 'spam') FROM p;
SELECT pg_temp.check((SELECT status = 'visible' FROM public.reading_posts WHERE id = p.id), 'restored stays') FROM p;
-- a reply is hidden the same way, and «ئۆچۈرۈش» removes it
SELECT pg_temp.as_user(3); SELECT public.reading_report('reply', id, 'spam') FROM a;
SELECT pg_temp.as_user(4); SELECT public.reading_report('reply', id, 'spam') FROM a;
SELECT pg_temp.as_user(5); SELECT public.reading_report('reply', id, 'spam') FROM a;
SELECT pg_temp.check((SELECT status = 'hidden' FROM public.reading_post_replies WHERE id = a.id), 'reply hidden') FROM a;
SELECT pg_temp.as_user(6);
SELECT public.reading_admin_resolve_report((SELECT r.id FROM public.reading_reports r, a WHERE r.target_id = a.id AND r.status = 'open' LIMIT 1), 'remove');
SELECT pg_temp.check((SELECT status = 'removed' FROM public.reading_post_replies WHERE id = a.id), 'reply removed') FROM a;

-- the feed: own posts of today on top, the order changes with the seed, nothing twice, older ones follow by date
INSERT INTO public.reading_posts(user_id, topic, body, created_at)
  SELECT '00000000-0000-4000-8000-000000000002', 'history', 'يازما ' || n, now() - make_interval(hours => n * 3) FROM generate_series(1, 60) n;
SELECT pg_temp.as_user(1);
CREATE TEMP TABLE f AS SELECT s, public.reading_feed(NULL, false, s, 20) AS j FROM generate_series(1, 3) s;
SELECT pg_temp.check((SELECT bool_and((j->'items'->0->>'mine')::boolean AND jsonb_array_length(j->'items') = 20 AND (j->>'more')::boolean) FROM f), 'own on top, a full page');
SELECT pg_temp.check((SELECT count(DISTINCT j->'items') = 3 FROM f), 'the order differs');
SELECT pg_temp.check((SELECT count(*) = count(DISTINCT x) FROM f, LATERAL (SELECT i->>'id' AS x FROM jsonb_array_elements(j->'items') i UNION ALL SELECT jsonb_array_elements_text(j->'queue')) z WHERE s = 1), 'no post twice');
SELECT pg_temp.check((SELECT bool_and((j->>'olderBefore')::timestamptz <= now() - interval '6 days' AND (j->>'olderBefore')::timestamptz > now() - interval '8 days') FROM f), 'the mix covers a week');
SELECT pg_temp.check(jsonb_array_length(public.reading_posts_by_ids(ARRAY(SELECT jsonb_array_elements_text(j->'queue')::uuid LIMIT 20))->'items') = 20, 'by ids') FROM f WHERE s = 1;
SELECT pg_temp.check(jsonb_array_length(public.reading_posts_list(NULL, false, (j->>'olderBefore')::timestamptz, 20)->'items') > 0, 'older by date') FROM f WHERE s = 1;
SELECT pg_temp.check(jsonb_array_length(public.reading_feed('verse', false, 1, 20)->'items') = 1, 'topic chip');
SELECT pg_temp.check(jsonb_array_length(public.reading_feed(NULL, true, 1, 20)->'items') = 0, 'following nobody');

-- the bell: unread first, tabs, one away, all away, ten new-book notices
INSERT INTO public.reading_notices(user_id, kind, title, body, dedupe_key, created_at, read_at)
  SELECT '00000000-0000-4000-8000-000000000005', CASE WHEN n <= 12 THEN 'author_book' ELSE 'follow' END, 't' || n, '', 'k' || n,
    now() - make_interval(mins => n), CASE WHEN n % 2 = 0 THEN now() END FROM generate_series(1, 16) n;
SELECT private.reading_social_tick();
SELECT pg_temp.as_user(5);
SELECT pg_temp.check((SELECT count(*) = 10 FROM public.reading_notices WHERE user_id::text LIKE '%5' AND kind = 'author_book'), 'ten kept');
CREATE TEMP TABLE b AS SELECT public.reading_bell_list('all', NULL, NULL, 5) AS j;
SELECT pg_temp.check((SELECT string_agg(i->>'read', ',') = 'false,false,false,false,false' FROM b, jsonb_array_elements(j->'items') i), 'unread first');
SELECT pg_temp.check((SELECT count(*) = 14 - 5 FROM jsonb_array_elements((SELECT public.reading_bell_list('all', (j->'items'->4->>'read')::boolean, (j->'items'->4->>'createdAt')::timestamptz, 50)->'items' FROM b))), 'next page has the rest');
SELECT pg_temp.check(jsonb_array_length(public.reading_bell_list('talk')->'items') = 4 AND jsonb_array_length(public.reading_bell_list('books')->'items') = 10, 'tabs');
SELECT public.reading_notice_delete((public.reading_bell_list('talk')->'items'->0->>'id')::uuid);
SELECT pg_temp.check(jsonb_array_length(public.reading_bell_list('talk')->'items') = 3, 'one deleted');
SELECT public.reading_bell_state_set('2026-12-20', ARRAY['2026-12-21']::date[]);
SELECT pg_temp.check(public.reading_bell_state_get()->'hiddenDays' = '["2026-12-20"]' AND public.reading_bell_state_get()->'readDays' = '["2026-12-21"]', 'day state');
SELECT public.reading_notices_clear();
SELECT pg_temp.check(jsonb_array_length(public.reading_bell_list('all')->'items') = 0 AND public.reading_bell_state_get()->>'booksClearedAt' IS NOT NULL, 'cleared');
SELECT pg_temp.check((SELECT count(*) > 0 FROM public.reading_notices), 'others keep theirs');
SELECT pg_temp.check((public.reading_notify_settings_set('{"postLike": false}')->>'postLike')::boolean = false, 'switch');

-- tables are closed; the server-only functions are not for members
SELECT pg_temp.check(NOT has_table_privilege('authenticated', 'public.reading_post_likes', 'SELECT') AND NOT has_table_privilege('service_role', 'public.reading_post_images', 'INSERT'), 'tables closed');
SELECT pg_temp.check(NOT has_function_privilege('authenticated', 'public.reading_post_image_approve(text,integer,integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.reading_post_image_approve(text,integer,integer)', 'EXECUTE')
  AND has_function_privilege('anon', 'public.reading_feed(text,boolean,integer,integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.reading_post_like_set(uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'private.reading_auto_hide(text,uuid)', 'EXECUTE'), 'function rights');
SELECT 'STAGE172 assertions: PASS';
ROLLBACK;
