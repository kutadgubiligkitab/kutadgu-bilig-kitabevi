-- Helpers for the Stage 194 tests, on a throwaway database only. Creates a schema t.
CREATE SCHEMA t;
CREATE FUNCTION t.uid(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-4000-8000-' || lpad((194000 + n)::text, 12, '0'))::uuid $$;
CREATE FUNCTION t.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', coalesce(t.uid(n)::text, ''), false),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', t.uid(n), 'aal', 'aal1')::text END, false) $$;
CREATE FUNCTION t.as_admin() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', t.uid(1)::text, false), set_config('request.jwt.claims', json_build_object('sub', t.uid(1), 'aal', 'aal2')::text, false) $$;
CREATE FUNCTION t.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION t.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;
CREATE FUNCTION t.key(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT member_key FROM public.reading_member_profiles WHERE user_id = t.uid(n) $$;

-- readers from p_from to p_to, each with a name and the rules accepted
CREATE FUNCTION t.readers(p_from integer, p_to integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  FOR n IN p_from..p_to LOOP
    INSERT INTO auth.users(id) VALUES (t.uid(n));
    PERFORM t.as_user(n);
    PERFORM public.reading_rules_accept('Reader' || n, 1);
  END LOOP;
  PERFORM t.as_user(NULL);
END $$;
CREATE FUNCTION t.follow(a integer, b integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (t.uid(a), t.uid(b)) ON CONFLICT DO NOTHING $$;
CREATE FUNCTION t.unfollow(a integer, b integer) RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.reading_follows WHERE follower_id = t.uid(a) AND followed_id = t.uid(b) $$;
CREATE FUNCTION t.token(n integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.push_tokens (token, user_id, platform) VALUES ('ExponentPushToken[t-' || n || ']', t.uid(n), 'ios') ON CONFLICT DO NOTHING $$;

-- puts an edition out for everyone, with 40 pages (the storage steps a real publish takes are not needed here)
CREATE FUNCTION t.put_out(p_key text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_edition uuid; v_version uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  SELECT id INTO v_edition FROM public.reading_editions WHERE edition_key = p_key;
  INSERT INTO public.reading_versions (edition_id, seq, version, status, source_key)
  VALUES (v_edition, 1, 'v1', 'prepared', 'reading-source/' || v_edition) RETURNING id INTO v_version;
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
  SELECT v_version, 'p' || lpad(n::text, 4, '0'), n, n, 'reading-pages/' || v_edition || '/' || n, 100, 100, '0123456789abcdef' FROM generate_series(1, 40) n;
  UPDATE public.reading_editions SET status = 'published', audience = 'public', published_version_id = v_version, published_at = now() WHERE id = v_edition;
  SET LOCAL session_replication_role = origin;
  RETURN v_edition;
END $$;

-- a new note as reader n; gives its id
CREATE FUNCTION t.note(n integer, p_edition text, p_page text, p_vis text, p_body text DEFAULT 'a note') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM t.as_user(n);
  r := public.reading_note_save(NULL, p_edition, p_page, NULL, p_body, p_vis);
  IF r->>'result' <> 'created' THEN RAISE EXCEPTION 'FAILED: note not created: %', r; END IF;
  RETURN (r->>'id')::uuid;
END $$;
-- whether reader n can open a note
CREATE FUNCTION t.sees(n integer, p_id uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(n);
  RETURN (public.reading_note_get(p_id)->>'found')::boolean;
END $$;
CREATE FUNCTION t.bell_notes(n integer) RETURNS integer LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(n);
  RETURN (SELECT count(*) FROM jsonb_array_elements(public.reading_bell_list('all')->'items') x WHERE x->'data' ? 'noteId');
END $$;
