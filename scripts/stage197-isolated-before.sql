-- Stage 197 tests: readers, a public book to comment on, and one post of today beside an older one. Throwaway database only.
CREATE SCHEMA t;
CREATE FUNCTION t.uid(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-4000-8000-' || lpad((197000 + n)::text, 12, '0'))::uuid $$;
CREATE FUNCTION t.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', coalesce(t.uid(n)::text, ''), false),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', t.uid(n), 'aal', 'aal1')::text END, false) $$;
CREATE FUNCTION t.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION t.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;

INSERT INTO auth.users(id) SELECT t.uid(n) FROM generate_series(1, 4) n;
INSERT INTO public.profiles (id) SELECT t.uid(n) FROM generate_series(1, 4) n ON CONFLICT DO NOTHING;
SELECT t.as_user(n), public.reading_rules_accept('Reader' || n, 1) FROM generate_series(1, 3) n;
SELECT t.as_user(NULL);
ALTER TABLE public.reading_editions DISABLE TRIGGER USER;
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES ('dg-limits', 'digital', 'Limits book', 'published', 'public');
ALTER TABLE public.reading_editions ENABLE TRIGGER USER;
INSERT INTO public.reading_posts (user_id, topic, title, body, created_at) VALUES
  (t.uid(3), 'other', '', 'written today', now() - interval '1 hour'), (t.uid(3), 'other', '', 'written before', now() - interval '2 days');
