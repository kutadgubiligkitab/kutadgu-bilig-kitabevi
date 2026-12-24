-- Behaviour of Stage 178A on a throwaway database that holds Stages 168 to 178. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000001' || n)::uuid FROM generate_series(1, 6) n;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000011');
CREATE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-00000000001' || n)::uuid $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE pg_temp.uid(n)::text END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.uid(n), 'aal', 'aal1')::text END, true) $$;
CREATE FUNCTION pg_temp.as_admin(aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', pg_temp.uid(1)::text, true), set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(1), 'aal', aal)::text, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

-- ---- switches and rules ----
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(public.reading_forum_config()->'features' = '{"types": false, "long_text": false, "drafts": false, "selected": false, "quotes": false, "rules": false}'::jsonb
  AND public.reading_forum_config()->'ban' = 'null'::jsonb AND public.reading_forum_config()->'rules'->>'body' LIKE '%ئەرز قىلىش%', 'a guest has nothing switched on');
SELECT pg_temp.check(public.reading_forum_config()->'rules'->>'body' NOT LIKE '%24%', 'no promise of 24 hours');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check((public.reading_forum_config()->'features'->>'types')::boolean, 'the shop account has the new parts from the start');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(NOT (public.reading_forum_config()->'features'->>'types')::boolean AND pg_temp.code($q$SELECT public.reading_admin_feature_set('types', 'all')$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_admin_rules_save('x', false)$q$) = '42501' AND pg_temp.code($q$SELECT public.reading_admin_report_cards()$q$) = '42501', 'a member is not admin');
SELECT pg_temp.as_admin('aal1');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_moderate('post', gen_random_uuid(), 'hide')$q$) = '42501', 'two-step login is needed');

-- the old way of accepting keeps working while the new rules screen is not for everyone
SELECT pg_temp.as_user(2); SELECT public.reading_rules_accept('Ali');
SELECT pg_temp.as_user(3); SELECT public.reading_rules_accept('Bahar');
SELECT pg_temp.as_user(4); SELECT public.reading_rules_accept('Chimen');
SELECT pg_temp.as_user(5); SELECT public.reading_rules_accept('Dilber');
SELECT pg_temp.as_user(6); SELECT public.reading_rules_accept('Erkin');
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE p AS SELECT (public.reading_post_add('books', NULL, 'first post')->>'id')::uuid AS id;
UPDATE public.reading_member_profiles SET rules_version = NULL WHERE user_id = pg_temp.uid(2);
SELECT pg_temp.as_admin(); SELECT public.reading_admin_feature_set('rules', 'all');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(NOT (public.reading_forum_config()->'rules'->>'accepted')::boolean AND pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM p), 'hello')$q$) = 'P0601', 'the new rules are asked for once');
SELECT public.reading_rules_accept('Ali', 1);
SELECT pg_temp.check((public.reading_forum_config()->'rules'->>'accepted')::boolean AND pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM p), 'hello')$q$) = 'ok', 'accepted');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_rules_save(E'one\r\ntwo', false);
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((public.reading_forum_config()->'rules'->>'accepted')::boolean AND public.reading_forum_config()->'rules'->>'body' = E'one\ntwo', 'a small edit asks nobody again');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_rules_save('three', true);
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(NOT (public.reading_forum_config()->'rules'->>'accepted')::boolean, 'asked again when the shop wants it');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_feature_set('rules', 'off');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_feature_set('rules', 'some')$q$) = '22023' AND pg_temp.code($q$SELECT public.reading_admin_feature_set('nothing', 'all')$q$) = 'P0002', 'bad switches');

-- ---- reports: four reasons, a note, the three-reporter hiding ----
SELECT pg_temp.as_user(3); SELECT public.reading_report('post', id, 'political', 'ignored note') FROM p;
SELECT pg_temp.as_user(4); SELECT public.reading_report('post', id, 'factional') FROM p;
SELECT pg_temp.check((SELECT status FROM public.reading_posts WHERE id = (SELECT id FROM p)) = 'visible', 'two reports hide nothing');
SELECT pg_temp.as_user(5); SELECT public.reading_report('post', id, 'other', '  why  ') FROM p;
SELECT pg_temp.check((SELECT status = 'hidden' AND NOT hidden_by_admin FROM public.reading_posts WHERE id = (SELECT id FROM p)), 'three reporters hide it');
SELECT pg_temp.check((SELECT string_agg(reason || ':' || note, ',' ORDER BY reason) FROM public.reading_reports) = 'factional:,other:why,political:', 'the note is kept for «باشقا» only');
SELECT pg_temp.as_admin();
SELECT pg_temp.check((SELECT jsonb_array_length(c) = 1 AND jsonb_array_length(c->0->'reasons') = 3 AND c->0->'reasons' @> '[{"reporter": "Dilber", "note": "why", "reason": "other"}]'::jsonb
  AND (c->0->>'hidden')::boolean AND (c->0->>'exists')::boolean AND c->0->>'author' = 'Ali' FROM (SELECT public.reading_admin_report_cards() AS c) x), 'one card with everyone who reported');
SELECT pg_temp.check(public.reading_admin_moderate('post', (SELECT id FROM p), 'ok')->>'result' = 'dismissed', 'nothing wrong');
SELECT pg_temp.check((SELECT status FROM public.reading_posts WHERE id = (SELECT id FROM p)) = 'visible' AND public.reading_admin_report_cards() = '[]'::jsonb
  AND jsonb_array_length(public.reading_admin_report_cards(false)) = 1, 'shown again, closed');
SELECT pg_temp.check(public.reading_admin_moderate('post', (SELECT id FROM p), 'hide')->>'result' = 'hidden', 'hidden without a report');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((public.reading_post_get((SELECT id FROM p))->'post'->>'hiddenByAdmin')::boolean, 'the writer is told the shop hid it');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(NOT (public.reading_post_get((SELECT id FROM p))->>'found')::boolean, 'others do not see it');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_moderate('post', (SELECT id FROM p), 'ok');

-- ---- bans ----
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_ban('post', (SELECT id FROM p), 7)->>'result' = 'banned' AND pg_temp.code($q$SELECT public.reading_admin_ban('post', (SELECT id FROM p), 8)$q$) = '22023', 'seven days');
SELECT pg_temp.check((SELECT status FROM public.reading_posts WHERE id = (SELECT id FROM p)) = 'removed', 'the banned text is removed');
SELECT pg_temp.check((SELECT expires_at BETWEEN now() + interval '6 days' AND now() + interval '8 days' FROM public.reading_comment_bans WHERE user_id = pg_temp.uid(2)), 'it ends');
SELECT pg_temp.check(jsonb_array_length(public.reading_admin_bans()) = 1 AND public.reading_admin_bans()->0->>'until' IS NOT NULL, 'listed with its end');
SELECT pg_temp.as_user(3);
CREATE TEMP TABLE q AS SELECT (public.reading_post_add('books', NULL, 'second post')->>'id')::uuid AS id;
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_forum_config()->'ban'->>'until' IS NOT NULL, 'the member can see until when');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_post_add('books', NULL, 'x')$q$) = 'P0602' AND pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM q), 'x')$q$) = 'P0602'
  AND pg_temp.code($q$SELECT public.reading_post_like_set((SELECT id FROM q), true)$q$) = 'P0602' AND pg_temp.code($q$SELECT public.reading_report('post', (SELECT id FROM q), 'insult')$q$) = 'P0602'
  AND pg_temp.code($q$SELECT public.reading_post_image_begin()$q$) = 'P0602', 'a banned member cannot post, answer, like, report or upload');
SELECT pg_temp.check((public.reading_post_get((SELECT id FROM q))->>'found')::boolean, 'and still reads');
UPDATE public.reading_comment_bans SET expires_at = now() - interval '1 second' WHERE user_id = pg_temp.uid(2);
SELECT pg_temp.check(public.reading_forum_config()->'ban' = 'null'::jsonb AND pg_temp.code($q$SELECT public.reading_post_like_set((SELECT id FROM q), true)$q$) = 'ok', 'the ban has ended');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_bans() = '[]'::jsonb, 'an ended ban is not listed');
SELECT pg_temp.check(public.reading_admin_ban('post', (SELECT id FROM p), NULL)->>'until' IS NULL, 'for good');
SELECT pg_temp.check((SELECT expires_at IS NULL FROM public.reading_comment_bans WHERE user_id = pg_temp.uid(2)), 'for good, over an old row');
SELECT pg_temp.as_user(3);
CREATE TEMP TABLE r AS SELECT (public.reading_reply_add((SELECT id FROM q), 'an answer')->>'id')::uuid AS id;
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_ban('reply', (SELECT id FROM r), 30)->>'result' = 'banned', 'ban from a reply');
INSERT INTO public.admin_users(user_id) VALUES (pg_temp.uid(4));
SELECT pg_temp.as_user(4);
CREATE TEMP TABLE s AS SELECT (public.reading_post_add('books', NULL, 'by the shop')->>'id')::uuid AS id;
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_ban('post', (SELECT id FROM s), 7)->>'result' = 'protected', 'the shop account cannot be banned');

-- ---- members and grants ----
SELECT pg_temp.check(public.reading_admin_moderate('member', gen_random_uuid(), 'ok')->>'result' = 'stale'
  AND pg_temp.code($q$SELECT public.reading_admin_moderate('member', gen_random_uuid(), 'delete')$q$) = '22023', 'member reports can only be dismissed here');
SELECT pg_temp.check(has_function_privilege('anon', 'public.reading_forum_config()', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_report(text,uuid,text,text)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_admin_ban(text,uuid,integer)', 'execute')
  AND has_function_privilege('authenticated', 'public.reading_rules_accept(text,integer)', 'execute')
  AND NOT has_function_privilege('authenticated', 'private.reading_feature(text,uuid)', 'execute')
  AND NOT has_table_privilege('authenticated', 'public.reading_forum_features', 'select')
  AND NOT has_table_privilege('anon', 'public.reading_forum_rules', 'select'), 'grants');
SELECT 'STAGE178A assertions: PASS';
ROLLBACK;
