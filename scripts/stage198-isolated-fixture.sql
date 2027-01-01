-- The counting function as it reads on the live project, with the rights it has there. Only for the local test.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA private;
CREATE TABLE public.reading_editions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), edition_key text UNIQUE NOT NULL, status text NOT NULL, audience text NOT NULL, locked boolean NOT NULL DEFAULT false);
CREATE TABLE private.reading_view_sessions (edition_id uuid NOT NULL, session_hash text NOT NULL, day date NOT NULL, PRIMARY KEY (edition_id, session_hash, day));
CREATE TABLE public.reading_view_stats (edition_id uuid PRIMARY KEY, total_readers bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.reading_editions (edition_key, status, audience) VALUES ('bk-1', 'published', 'public');

CREATE FUNCTION public.reading_record_view(p_edition_key text, p_session_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e_id uuid; inserted integer;
BEGIN
  IF p_session_hash !~ '^[0-9a-f]{64}$' THEN RETURN; END IF;
  -- Counts only public, published, unlocked editions.
  SELECT id INTO e_id FROM public.reading_editions
   WHERE edition_key = p_edition_key AND status = 'published' AND audience = 'public' AND locked = false;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO private.reading_view_sessions (edition_id, session_hash, day) VALUES (e_id, p_session_hash, (now() AT TIME ZONE 'utc')::date)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted > 0 THEN
    INSERT INTO public.reading_view_stats (edition_id, total_readers, updated_at) VALUES (e_id, 1, now())
    ON CONFLICT (edition_id) DO UPDATE SET total_readers = public.reading_view_stats.total_readers + 1, updated_at = now();
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.reading_record_view(text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.reading_record_view(text, text) TO anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
