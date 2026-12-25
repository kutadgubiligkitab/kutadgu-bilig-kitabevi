-- Behaviour of Stage 179 on a throwaway database that holds Stages 168 to 179. Never run on the live project.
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


CREATE FUNCTION pg_temp.save(n integer, name text, bio text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_temp.as_user(n); RETURN public.reading_profile_save(name, bio); END $$;
CREATE FUNCTION pg_temp.stored(n integer) RETURNS public.reading_member_profiles LANGUAGE sql AS $$
  SELECT m FROM public.reading_member_profiles m WHERE m.user_id = pg_temp.uid(n) $$;

-- ---- the first name is free: by the rules screen, or later on a row made by another setting ----
SELECT pg_temp.as_user(2); SELECT public.reading_rules_accept('Ali', 1);
SELECT pg_temp.check((pg_temp.stored(2)).name_changed_at IS NULL, 'the first name is not counted');
SELECT pg_temp.as_user(3); SELECT public.reading_privacy_set(true);
CREATE TEMP TABLE r AS SELECT pg_temp.save(3, 'Guli', '') AS j;
SELECT pg_temp.check((pg_temp.stored(3)).name_changed_at IS NULL AND (SELECT NOT j ? 'nameRefused' AND j->>'nameChangeAt' IS NULL FROM r), 'nor on a row that had no name');

-- ---- one change, then a month's wait ----
DELETE FROM r; INSERT INTO r SELECT pg_temp.save(2, 'Ali Two', '');
SELECT pg_temp.check((SELECT j->>'displayName' = 'Ali Two' AND NOT j ? 'nameRefused' AND (j->>'nameChangeAt')::timestamptz = now() + interval '30 days' FROM r), 'the first change is taken');
DELETE FROM r; INSERT INTO r SELECT pg_temp.save(2, 'Ali Three', 'about me');
SELECT pg_temp.check((SELECT j->>'displayName' = 'Ali Two' AND j->>'bio' = 'about me' AND (j->>'nameRefused')::boolean AND j->>'nameChangeAt' IS NOT NULL FROM r), 'too soon: the name stays, the rest is saved');
DELETE FROM r; INSERT INTO r SELECT pg_temp.save(2, 'Ali Two', 'another line');
SELECT pg_temp.check((SELECT NOT j ? 'nameRefused' AND j->>'bio' = 'another line' FROM r), 'the same name is no change');
SELECT pg_temp.as_user(2);
DELETE FROM r; INSERT INTO r SELECT public.reading_rules_accept('Ali Four', 1);
SELECT pg_temp.check((SELECT j->>'displayName' = 'Ali Two' AND (j->>'nameRefused')::boolean AND (j->>'rulesAccepted')::boolean FROM r), 'the rules screen obeys it too');
SELECT public.reading_photo_set(NULL);
SELECT pg_temp.check((public.reading_profile_get()->>'nameChangeAt') IS NOT NULL, 'the date is in the profile');

-- ---- 31 days later ----
UPDATE public.reading_member_profiles SET name_changed_at = now() - interval '31 days' WHERE user_id = pg_temp.uid(2);
SELECT pg_temp.check(public.reading_profile_get()->>'nameChangeAt' IS NULL, 'no date once the month is over');
DELETE FROM r; INSERT INTO r SELECT pg_temp.save(2, 'Ali Five', '');
SELECT pg_temp.check((SELECT j->>'displayName' = 'Ali Five' AND NOT j ? 'nameRefused' FROM r) AND (pg_temp.stored(2)).name_changed_at = now(), 'and the next month starts');

-- ---- the shop's account is not limited ----
SELECT pg_temp.save(1, 'Shop', ''); SELECT pg_temp.save(1, 'Shop Two', '');
DELETE FROM r; INSERT INTO r SELECT pg_temp.save(1, 'Shop Three', '');
SELECT pg_temp.check((SELECT j->>'displayName' = 'Shop Three' AND j->>'nameChangeAt' IS NULL AND NOT j ? 'nameRefused' FROM r), 'admin accounts change at any time');

-- ---- the admin list carries the upload time ----
SELECT pg_temp.check(position('createdAt' IN pg_get_functiondef('public._reading_progress_json(uuid)'::regprocedure)) > 0, 'upload time');
SELECT pg_temp.check(NOT has_function_privilege('authenticated', 'private.reading_name_change_at(uuid)', 'execute')
  AND NOT has_function_privilege('anon', 'private.reading_name_limit()', 'execute'), 'helpers are not callable');

ROLLBACK;
\echo 'Stage 179 assertions: PASS'
