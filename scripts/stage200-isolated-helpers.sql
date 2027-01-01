-- Readers (1, 2, 4, 5), an administrator (3) and posts with fresh pictures, for the Stage 200 checks.
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 5) n ON CONFLICT DO NOTHING;
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at)
  SELECT id, 'ئوقۇرمەن ' || right(id::text, 1), now() FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-00000000000_' ON CONFLICT DO NOTHING;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000003') ON CONFLICT DO NOTHING;
CREATE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', pg_temp.uid(n)::text, false),
         set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(n), 'aal', 'aal2')::text, false) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE TEMP TABLE made (name text PRIMARY KEY, id uuid);
CREATE FUNCTION pg_temp.upload(n integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.as_user(n);
  v := public.reading_post_image_begin()->>'path';
  PERFORM public.reading_post_image_approve(v, 800, 600);
  INSERT INTO storage.objects(bucket_id, name) VALUES ('reading-post-images', v);
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.post(n integer, what text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.upload(n);
BEGIN
  -- the pause between two posts is not what is being checked
  UPDATE public.reading_posts SET created_at = created_at - interval '2 hours' WHERE user_id = pg_temp.uid(n);
  PERFORM public.reading_post_add(p_topic => 'other', p_body => what, p_image_path => v);
  INSERT INTO made SELECT what, p.id FROM public.reading_posts p WHERE p.image_path = v;
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.id(what text) RETURNS uuid LANGUAGE sql AS $$ SELECT m.id FROM made m WHERE m.name = what $$;
CREATE FUNCTION pg_temp.path(what text) RETURNS text LANGUAGE sql AS $$ SELECT p.image_path FROM public.reading_posts p WHERE p.id = pg_temp.id(what) $$;
CREATE FUNCTION pg_temp.removable(v text) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM private.reading_post_orphan_files() f WHERE f = v) $$;
