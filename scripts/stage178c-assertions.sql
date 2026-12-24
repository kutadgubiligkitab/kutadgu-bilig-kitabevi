-- Behaviour of Stage 178C on a throwaway database that holds Stages 168 to 178. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000002' || n)::uuid FROM generate_series(1, 4) n;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000021');
CREATE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-00000000002' || n)::uuid $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE pg_temp.uid(n)::text END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.uid(n), 'aal', 'aal1')::text END, true) $$;
CREATE FUNCTION pg_temp.as_admin(aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', pg_temp.uid(1)::text, true), set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(1), 'aal', aal)::text, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;
CREATE FUNCTION pg_temp.wait() RETURNS void LANGUAGE sql AS $$
  UPDATE public.reading_posts SET created_at = created_at - interval '1 minute';
  UPDATE public.reading_post_replies SET created_at = created_at - interval '1 minute' $$;

SELECT pg_temp.as_user(1); SELECT public.reading_rules_accept('Shop', 1);
SELECT pg_temp.as_user(2); SELECT public.reading_rules_accept('Ali', 1);
SELECT pg_temp.as_user(3); SELECT public.reading_rules_accept('Guli', 1);
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE a AS SELECT (public.reading_post_add('books', NULL, 'بىرىنچى')->>'id')::uuid AS id;
SELECT pg_temp.wait();
CREATE TEMP TABLE b AS SELECT (public.reading_post_add('books', NULL, 'ئىككىنچى')->>'id')::uuid AS id;

-- ---- picking posts: the shop only, with two-step sign-in ----
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_post_select((SELECT id FROM a), true)$q$) = '42501', 'a member cannot pick');
SELECT pg_temp.as_admin('aal1');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_post_select((SELECT id FROM a), true)$q$) = '42501', 'nor without the second step');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_post_select(gen_random_uuid(), true)$q$) = 'P0002', 'no such post');
SELECT public.reading_admin_post_select((SELECT id FROM b), true);
UPDATE public.reading_posts SET selected_at = selected_at - interval '1 hour' WHERE id = (SELECT id FROM b);
SELECT public.reading_admin_post_select((SELECT id FROM a), true);
SELECT pg_temp.check((SELECT jsonb_agg(x->>'body') FROM jsonb_array_elements(public.reading_selected_posts()->'items') x) = '["بىرىنچى", "ئىككىنچى"]'::jsonb, 'the last picked first');
SELECT pg_temp.check((public.reading_selected_posts(NULL, 1)->>'more')::boolean
  AND public.reading_selected_posts((public.reading_selected_posts(NULL, 1)->>'before')::timestamptz, 1)->'items'->0->>'body' = 'ئىككىنچى', 'page by page');
SELECT pg_temp.check((public.reading_post_get((SELECT id FROM a))->'post'->>'selected')::boolean
  AND (SELECT bool_and((x->>'selected')::boolean) FROM jsonb_array_elements(public.reading_admin_posts()->'items') x), 'marked');
-- members see nothing of it until it is switched on
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(public.reading_selected_posts()->'items' = '[]'::jsonb AND NOT (public.reading_post_get((SELECT id FROM a))->'post'->>'selected')::boolean, 'off for members');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_feature_set('selected', 'all');
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(jsonb_array_length(public.reading_selected_posts()->'items') = 2, 'a guest reads them');
-- a changed post loses the mark
SELECT pg_temp.as_user(2);
SELECT public.reading_post_edit((SELECT id FROM a), 'books', NULL, 'ئۆزگەرتىلدى');
SELECT pg_temp.check((SELECT selected_at IS NULL AND selected_by IS NULL FROM public.reading_posts WHERE id = (SELECT id FROM a))
  AND jsonb_array_length(public.reading_selected_posts()->'items') = 1, 'edited, so picked no longer');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_post_select((SELECT id FROM b), false);
SELECT pg_temp.check(public.reading_selected_posts()->'items' = '[]'::jsonb, 'unmarked');

-- ---- quoting part of a comment ----
SELECT pg_temp.wait();
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE r AS SELECT (public.reading_reply_add((SELECT id FROM a), E'بىرىنچى قۇر\n  ئىككىنچى قۇر\nئۈچىنچى قۇر')->>'id')::uuid AS id;
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM a), 'x', (SELECT id FROM r), '  ئىككىنچى قۇر')$q$) = '22023', 'not switched on');
SELECT pg_temp.as_admin(); SELECT public.reading_admin_feature_set('quotes', 'all');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM a), 'x', (SELECT id FROM r), 'يوق سۆز')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_reply_add((SELECT id FROM a), 'x', NULL, 'بىرىنچى')$q$) = '22023', 'only words that stand there');
CREATE TEMP TABLE q AS SELECT (public.reading_reply_add((SELECT id FROM a), 'جاۋاب', (SELECT id FROM r), E'  ئىككىنچى قۇر\nئۈچىنچى قۇر\n')->>'id')::uuid AS id;
CREATE FUNCTION pg_temp.quote() RETURNS jsonb LANGUAGE sql AS $$
  SELECT x->'quote' FROM jsonb_array_elements(public.reading_thread((SELECT id FROM a))->'replies') x WHERE x->>'body' = 'جاۋاب' $$;
SELECT pg_temp.check(pg_temp.quote()->>'text' = E'  ئىككىنچى قۇر\nئۈچىنچى قۇر' AND (pg_temp.quote()->>'part')::boolean, 'the quoted lines, as written');
UPDATE public.reading_post_replies SET body = 'باشقا سۆز' WHERE id = (SELECT id FROM r);
SELECT pg_temp.check(pg_temp.quote()->>'text' = 'باشقا سۆز' AND pg_temp.quote()->'part' IS NULL, 'changed since: the usual preview');
UPDATE public.reading_post_replies SET status = 'hidden' WHERE id = (SELECT id FROM r);
SELECT pg_temp.check((pg_temp.quote()->>'deleted')::boolean AND pg_temp.quote()->'text' IS NULL, 'gone with the comment');
-- an older copy of the app answers without a quote
SELECT pg_temp.wait();
SELECT pg_temp.check((public.reading_reply_add(p_post_id => (SELECT id FROM a), p_body => 'ئاددىي', p_reply_to => NULL)->>'id') IS NOT NULL, 'three names still work');

SELECT 'STAGE178C assertions: PASS';
ROLLBACK;
