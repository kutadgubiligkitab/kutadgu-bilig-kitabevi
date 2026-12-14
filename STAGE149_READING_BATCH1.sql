-- Stage 149: free-reading "Batch 1" — per-edition lock, a separate admin-controlled notice, and privacy-safe reader counts.
-- ADDITIVE on top of Stages 141-148. Touches only reading_* objects, one new private table, and extends the protected-edition
-- trigger from Stage 148 to also cover the new lock column. MANUAL REVIEW/APPLY ONLY. The PR that adds this file does NOT
-- apply it. Apply in ONE transaction (this file is BEGIN ... COMMIT). Test on a Supabase test branch first; never on the
-- shared database without owner approval.
--
-- What this adds:
--  1) reading_editions.locked / locked_note: an admin can mark a published edition locked ("coming soon"). A locked edition
--     still appears in every editions list (locked:true, lockedNote), but its manifest, page windows and asset signing are
--     refused by the Worker (423 edition_locked) for every audience, public and preview alike, and for staff preview reads
--     too — a lock means nobody reads it, not just the public. The protected public edition (dg-e52331f985) can never be
--     locked: _reading_protect_editions() is replaced to also refuse a change to `locked` on that row, exactly like it
--     already refuses a change to audience/status/etc.
--  2) public.reading_notice: one admin-controlled row shown at the top of the reading tab, served by its own endpoint
--     (/api/reading/notice in the Worker), never joined onto the editions list.
--  3) Reader counts, privacy-safe, following the exact pattern Stage 86 already established for book view counts:
--       - private.reading_view_sessions: one row per (edition, hashed session, day). The "session" is an opaque hash the
--         Worker computes (device id + edition + UTC day, through SHA-256) — never the raw device id, never anything the
--         Worker could later use to look a reader back up. ON CONFLICT DO NOTHING de-duplicates same-day repeat reads.
--       - public.reading_view_stats: the aggregate (total_readers) bumped only on the first insert of a (edition, hash, day).
--       - reading_record_view(): the only way anything is written to either table. Granted to anon (the public reading
--         pages carry no user session), and it is the only function that can see private.reading_view_sessions at all.
--  4) reading_admin_books() / _reading_progress_json() gain totalReaders, locked and lockedNote so admin already sees them
--     wherever it lists editions, with no new admin RPC needed for reading. reading_admin_lock() is the one new admin RPC,
--     for setting/clearing the lock.
--  5) The public and preview edition RPCs (reading_public_editions/_edition, reading_preview_editions/_edition) gain
--     locked/lockedNote on every item, and readerCount — present only when private.reading_view_sessions says more than 50
--     distinct readers have been counted, otherwise omitted (not zero, not null: simply absent, so old app code that never
--     looks for the key sees nothing different).
--
-- Rollback: STAGE149_READING_BATCH1_ROLLBACK.sql. It restores the Stage 148 protection trigger and the pre-Stage-149 public/
-- preview/admin functions, then drops the new columns, tables and functions. It does not restore counted reader data.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
DO $pre$
BEGIN
  IF to_regprocedure('public.reading_admin_delete_preview_edition(uuid)') IS NULL THEN RAISE EXCEPTION 'Stage 149 requires Stage 148'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reading_editions' AND column_name = 'locked') THEN
    RAISE EXCEPTION 'Stage 149 is already applied';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 1) Lock
-- ---------------------------------------------------------------------------------------------------------------------------
ALTER TABLE public.reading_editions
  ADD COLUMN locked boolean NOT NULL DEFAULT false,
  ADD COLUMN locked_note text CHECK (locked_note IS NULL OR char_length(locked_note) <= 200),
  ADD COLUMN locked_at timestamptz,
  ADD COLUMN locked_by uuid;

CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.edition_key = 'dg-e52331f985' AND (
       NEW.audience IS DISTINCT FROM OLD.audience OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.published_version_id IS DISTINCT FROM OLD.published_version_id OR NEW.previous_version_id IS DISTINCT FROM OLD.previous_version_id
    OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.book_id IS DISTINCT FROM OLD.book_id OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.author IS DISTINCT FROM OLD.author OR NEW.cover_url IS DISTINCT FROM OLD.cover_url OR NEW.edition_key IS DISTINCT FROM OLD.edition_key
    OR NEW.locked IS DISTINCT FROM OLD.locked
  ) THEN
    RAISE EXCEPTION 'Protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  IF NEW.audience = 'public' AND OLD.audience IS DISTINCT FROM 'public' THEN
    IF coalesce(current_setting('kutadgu.publish_job', true), '') = '' THEN
      RAISE EXCEPTION 'An edition can be made public only by a verified publish' USING errcode = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_editions() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reading_admin_lock(p_edition_id uuid, p_locked boolean, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; e public.reading_editions; note text;
BEGIN
  actor := public._reading_require_admin();
  note := nullif(btrim(coalesce(p_note, '')), '');
  IF note IS NOT NULL AND char_length(note) > 200 THEN RAISE EXCEPTION 'Lock note is too long' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  UPDATE public.reading_editions
     SET locked = coalesce(p_locked, false),
         locked_note = CASE WHEN coalesce(p_locked, false) THEN note ELSE NULL END,
         locked_at = CASE WHEN coalesce(p_locked, false) THEN now() ELSE NULL END,
         locked_by = CASE WHEN coalesce(p_locked, false) THEN actor ELSE NULL END,
         updated_at = now()
   WHERE id = p_edition_id;
  PERFORM public._reading_event(p_edition_id, NULL, CASE WHEN coalesce(p_locked, false) THEN 'edition_locked' ELSE 'edition_unlocked' END, jsonb_build_object('note', note));
  RETURN public._reading_progress_json(p_edition_id);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_lock(uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_lock(uuid, boolean, text) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 2) Admin-controlled notice — its own table, its own RPCs, never joined onto the editions list.
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE TABLE public.reading_notice (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),  -- singleton: exactly one row can ever exist
  active boolean NOT NULL DEFAULT false,
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.reading_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_notice FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.reading_public_notice()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('active', coalesce(n.active AND nullif(btrim(n.body), '') IS NOT NULL, false), 'message', nullif(btrim(n.body), ''))
  FROM (SELECT true) k LEFT JOIN public.reading_notice n ON true
$$;
REVOKE ALL ON FUNCTION public.reading_public_notice() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_public_notice() TO anon, authenticated;

CREATE FUNCTION public.reading_admin_set_notice(p_active boolean, p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; body text;
BEGIN
  actor := public._reading_require_admin();
  body := btrim(coalesce(p_body, ''));
  IF char_length(body) > 500 THEN RAISE EXCEPTION 'Notice is too long' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_notice (id, active, body, updated_at, updated_by) VALUES (true, coalesce(p_active, false), body, now(), actor)
  ON CONFLICT (id) DO UPDATE SET active = coalesce(p_active, false), body = EXCLUDED.body, updated_at = now(), updated_by = actor;
  RETURN public.reading_public_notice();
END
$$;
CREATE FUNCTION public.reading_admin_notice()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN (SELECT jsonb_build_object('active', coalesce(n.active, false), 'body', coalesce(n.body, ''))
          FROM (SELECT true) k LEFT JOIN public.reading_notice n ON true);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_notice() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_notice() TO authenticated;

REVOKE ALL ON FUNCTION public.reading_admin_set_notice(boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_set_notice(boolean, text) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 3) Reader counts — same shape as Stage 86's book_view_stats/book_view_sessions. No personal data: the stored key is an
-- opaque hash the Worker computes (never the raw device id), one row per edition per hash per day, de-duplicated.
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.reading_view_sessions (
  edition_id uuid NOT NULL REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  session_hash text NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  day date NOT NULL,
  PRIMARY KEY (edition_id, session_hash, day)
);
COMMENT ON TABLE private.reading_view_sessions IS
  'Opaque hashed per-day reading sessions, for de-duplicating reader counts only. The Worker computes the hash (device id +
   edition + UTC day, through SHA-256); this table never receives a raw device id and is never exposed by any public or
   admin API. Not a fingerprint: the hash changes every day and cannot be reversed to a device.';

CREATE TABLE IF NOT EXISTS public.reading_view_stats (
  edition_id uuid PRIMARY KEY REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  total_readers bigint NOT NULL DEFAULT 0 CHECK (total_readers >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.reading_view_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_view_stats FORCE ROW LEVEL SECURITY;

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
REVOKE ALL ON FUNCTION public.reading_record_view(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_record_view(text, text) TO anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 4) Admin progress JSON and books list gain locked/lockedNote/totalReaders.
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._reading_progress_json(p_edition_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'editionId', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'audience', e.audience,
    'title', coalesce(public._reading_meta(e)->>'title', e.title, (SELECT b.title FROM public.books b WHERE b.id = e.book_id)),
    'author', coalesce(public._reading_meta(e)->>'author', e.author, (SELECT b.author FROM public.books b WHERE b.id = e.book_id)),
    'cover', public._reading_meta(e)->>'cover',
    'intent', e.publish_intent_at IS NOT NULL,
    'permissionConfirmed', coalesce((SELECT p.confirmed_at IS NOT NULL FROM public.reading_permissions p WHERE p.edition_id = e.id), false),
    'published', e.status = 'published' AND e.published_version_id IS NOT NULL,
    'locked', e.locked, 'lockedNote', e.locked_note,
    'totalReaders', coalesce((SELECT s.total_readers FROM public.reading_view_stats s WHERE s.edition_id = e.id), 0),
    'version', (SELECT jsonb_build_object('id', v.id, 'version', v.version, 'seq', v.seq, 'status', v.status, 'pageCount', v.page_count,
                  'verified', v.verified_at IS NOT NULL, 'error', v.prep_error, 'filename', v.source_filename, 'isPublished', v.id = e.published_version_id)
                FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status <> 'discarded' ORDER BY v.seq DESC LIMIT 1))
  FROM public.reading_editions e WHERE e.id = p_edition_id
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 5) Public and preview edition RPCs gain locked/lockedNote (always) and readerCount (only when > 50).
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reading_public_editions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at,
      'locked', e.locked, 'lockedNote', e.locked_note
    ) || CASE WHEN coalesce(s.total_readers, 0) > 50 THEN jsonb_build_object('readerCount', s.total_readers) ELSE '{}'::jsonb END AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    LEFT JOIN public.reading_view_stats s ON s.edition_id = e.id
    WHERE e.status = 'published' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

CREATE OR REPLACE FUNCTION public.reading_public_edition(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb; readers bigint;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id AND status = 'prepared' AND verified_at IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  m := public._reading_meta(e);
  IF m IS NULL THEN RETURN NULL; END IF;
  SELECT total_readers INTO readers FROM public.reading_view_stats WHERE edition_id = e.id;
  RETURN jsonb_build_object(
    'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover', 'bookId', m->'bookId', 'pageCount', v.page_count,
    'locked', e.locked, 'lockedNote', e.locked_note
  ) || CASE WHEN coalesce(readers, 0) > 50 THEN jsonb_build_object('readerCount', readers) ELSE '{}'::jsonb END
    || jsonb_build_object('pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank,
                         'fit', jsonb_build_object('w', p.fit_width, 'h', p.fit_height),
                         'zoom', CASE WHEN p.zoom_key IS NULL THEN NULL ELSE jsonb_build_object('w', p.zoom_width, 'h', p.zoom_height) END) ORDER BY p.ord)
                       FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_editions(p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at,
      'locked', e.locked, 'lockedNote', e.locked_note
    ) || CASE WHEN coalesce(s.total_readers, 0) > 50 THEN jsonb_build_object('readerCount', s.total_readers) ELSE '{}'::jsonb END AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    LEFT JOIN public.reading_view_stats s ON s.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'preview' AND public._reading_preview_ok(p_key) AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_edition(p_key text, p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb; readers bigint;
BEGIN
  IF NOT public._reading_preview_ok(p_key) THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published' AND audience = 'preview';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id AND status = 'prepared' AND verified_at IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  m := public._reading_meta(e);
  IF m IS NULL THEN RETURN NULL; END IF;
  SELECT total_readers INTO readers FROM public.reading_view_stats WHERE edition_id = e.id;
  RETURN jsonb_build_object(
    'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover', 'bookId', m->'bookId', 'pageCount', v.page_count,
    'locked', e.locked, 'lockedNote', e.locked_note
  ) || CASE WHEN coalesce(readers, 0) > 50 THEN jsonb_build_object('readerCount', readers) ELSE '{}'::jsonb END
    || jsonb_build_object('pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank,
                         'fit', jsonb_build_object('w', p.fit_width, 'h', p.fit_height),
                         'zoom', CASE WHEN p.zoom_key IS NULL THEN NULL ELSE jsonb_build_object('w', p.zoom_width, 'h', p.zoom_height) END) ORDER BY p.ord)
                       FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

-- reading_admin_books picks up locked/lockedNote/totalReaders automatically through _reading_progress_json; no change needed.

-- A locked edition serves no image for any caller. The Worker refuses its manifest and page windows with 423 before it signs
-- anything; these two functions are the backstop that refuses the bytes themselves (the asset route then answers 404).
CREATE OR REPLACE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.locked = false
    AND e.audience = 'public'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.reading_preview_asset(p_key text, p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND e.locked = false
    AND e.audience = 'preview' AND public._reading_preview_ok(p_key)
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

COMMIT;

-- To verify after applying (run separately, read-only):
-- SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reading_editions' AND column_name LIKE 'locked%';
-- SELECT proname FROM pg_proc WHERE proname IN ('reading_admin_lock', 'reading_public_notice', 'reading_admin_set_notice', 'reading_record_view');
-- SELECT grantee, privilege_type FROM information_schema.role_routine_grants WHERE routine_name = 'reading_record_view';
