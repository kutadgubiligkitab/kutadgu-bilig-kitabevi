-- STAGE183: book requests grow. Needs Stages 175, 178A and 181. Safe to run again.
-- A request may carry a photo of the cover; two requests are the same book when the title matches and, where both name one, the
-- author; a member sees and can cancel their own requests; the admin may leave a note when a book arrives, and delete a request.
-- All of it works only for members who have the «requests» switch (admin only at first). The others keep what Stage 175 gave them.
-- Undo with STAGE183_BOOK_REQUESTS_ROLLBACK.sql.
BEGIN;

ALTER TABLE public.reading_forum_features DROP CONSTRAINT IF EXISTS reading_forum_features_feature_check;
ALTER TABLE public.reading_forum_features ADD CONSTRAINT reading_forum_features_feature_check
  CHECK (feature IN ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules', 'style', 'requests'));
INSERT INTO public.reading_forum_features (feature, mode) VALUES ('requests', 'admin') ON CONFLICT (feature) DO NOTHING;

ALTER TABLE public.reading_request_groups ADD COLUMN IF NOT EXISTS note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300);
ALTER TABLE public.reading_book_requests ADD COLUMN IF NOT EXISTS image_path text CHECK (image_path IS NULL OR image_path ~ '^r/[0-9a-f-]{36}\.jpg$');

-- cover photos, kept beside the «سۆھبەت» pictures (bucket reading-post-images, under r/) and checked the same way
CREATE TABLE IF NOT EXISTS public.reading_request_images (
  path text PRIMARY KEY CHECK (path ~ '^r/[0-9a-f-]{36}\.jpg$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_request_images_user_idx ON public.reading_request_images (user_id, created_at DESC);

-- when each request was made, for the daily number: cancelling a request does not give the place back
CREATE TABLE IF NOT EXISTS public.reading_request_uses (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_request_uses_user_idx ON public.reading_request_uses (user_id, created_at DESC);
INSERT INTO public.reading_request_uses (user_id, created_at)
  SELECT r.user_id, r.created_at FROM public.reading_book_requests r
  WHERE r.created_at > now() - interval '2 days' AND NOT EXISTS (SELECT 1 FROM public.reading_request_uses);

-- no table is read or written directly: members and the admin go through the functions below
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_request_images', 'reading_request_uses'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;

-- two open requests may now share a title (two authors); adding is kept to one at a time per title by a lock instead
DROP INDEX IF EXISTS public.reading_request_groups_open_idx;
CREATE INDEX IF NOT EXISTS reading_request_groups_title_idx ON public.reading_request_groups (norm_key) WHERE status = 'open';

-- ---------------------------------------------------------------- member: ask, see, cancel

DROP FUNCTION IF EXISTS public.reading_request_add(text, text);
CREATE OR REPLACE FUNCTION public.reading_request_add(p_title text, p_author text DEFAULT NULL, p_image_path text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := private.reading_member();
  v_new boolean := private.reading_feature('requests', v_uid);
  v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_author text := nullif(btrim(regexp_replace(coalesce(p_author, ''), '\s+', ' ', 'g')), '');
  v_image text := CASE WHEN v_new THEN p_image_path END;
  v_key text; v_author_key text; v_group uuid;
BEGIN
  IF length(v_title) NOT BETWEEN 1 AND 200 OR length(coalesce(v_author, '')) > 120 THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
  v_key := private.reading_request_key(v_title);
  IF length(v_key) NOT BETWEEN 1 AND 600 THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
  v_author_key := nullif(private.reading_request_key(v_author), '');
  -- one request at a time for one member (the daily number), and for one title (so it is not listed twice)
  PERFORM pg_advisory_xact_lock(88175, hashtext(v_uid::text));
  PERFORM pg_advisory_xact_lock(88177, hashtext(v_key));
  -- a photo must be the member's own, checked and stored, and not on another request
  IF v_image IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM public.reading_request_images i WHERE i.path = v_image AND i.user_id = v_uid AND i.approved)
       OR EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.image_path = v_image)
       OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-post-images' AND o.name = v_image)) THEN
    RETURN jsonb_build_object('result', 'invalid');
  END IF;
  -- the open request for this book: the member's own first, then one naming the same author, then the oldest
  SELECT g.id INTO v_group FROM public.reading_request_groups g
  WHERE g.status = 'open'
    AND (g.norm_key = v_key OR g.id IN (SELECT a.group_id FROM public.reading_request_aliases a WHERE a.norm_key = v_key))
    AND (NOT v_new OR v_author_key IS NULL OR g.author IS NULL OR private.reading_request_key(g.author) = v_author_key)
  ORDER BY EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = g.id AND r.user_id = v_uid) DESC,
    coalesce(private.reading_request_key(g.author) = v_author_key, false) DESC, (g.norm_key = v_key) DESC, g.created_at
  LIMIT 1 FOR UPDATE OF g;
  -- the same member asking for the same book again counts once; what was left out before may be added
  IF EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = v_group AND r.user_id = v_uid) THEN
    IF v_new THEN
      UPDATE public.reading_book_requests r SET author = coalesce(r.author, v_author), image_path = coalesce(r.image_path, v_image)
        WHERE r.group_id = v_group AND r.user_id = v_uid;
      UPDATE public.reading_request_groups g SET author = v_author WHERE g.id = v_group AND g.author IS NULL AND v_author IS NOT NULL;
    END IF;
    RETURN jsonb_build_object('result', 'ok');
  END IF;
  DELETE FROM public.reading_request_uses u WHERE u.user_id = v_uid AND u.created_at < now() - interval '2 days';
  IF (SELECT count(*) FROM public.reading_request_uses u WHERE u.user_id = v_uid
        AND u.created_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul') >= 5 THEN
    RETURN jsonb_build_object('result', 'limit');
  END IF;
  IF v_group IS NULL THEN
    INSERT INTO public.reading_request_groups (norm_key, title, author) VALUES (v_key, v_title, v_author) RETURNING id INTO v_group;
  ELSIF v_new THEN
    UPDATE public.reading_request_groups g SET author = v_author WHERE g.id = v_group AND g.author IS NULL AND v_author IS NOT NULL;
  END IF;
  INSERT INTO public.reading_book_requests (group_id, user_id, title, author, image_path) VALUES (v_group, v_uid, v_title, v_author, v_image);
  INSERT INTO public.reading_request_uses (user_id) VALUES (v_uid);
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the Worker asks for a name before it looks at a photo
CREATE OR REPLACE FUNCTION public.reading_request_image_begin()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_path text := 'r/' || gen_random_uuid()::text || '.jpg';
BEGIN
  IF NOT private.reading_feature('requests', v_uid) THEN RAISE EXCEPTION 'Not allowed' USING errcode = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(88178, hashtext(v_uid::text));
  DELETE FROM public.reading_request_images i WHERE i.user_id = v_uid AND i.created_at < now() - interval '48 hours'
    AND NOT EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.image_path = i.path);
  IF (SELECT count(*) FROM public.reading_request_images i WHERE i.user_id = v_uid AND i.created_at > clock_timestamp() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'Too many photos today' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_request_images (path, user_id) VALUES (v_path, v_uid);
  RETURN jsonb_build_object('path', v_path);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_request_image_approve(p_path text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.reading_request_images SET approved = true WHERE path = p_path;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the member's own requests; a quietly closed one is simply not there
CREATE OR REPLACE FUNCTION public.reading_my_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF NOT private.reading_feature('requests', v_uid) THEN RAISE EXCEPTION 'Not allowed' USING errcode = '42501'; END IF;
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC) FROM (
    SELECT r.created_at AS at, jsonb_build_object('id', g.id, 'title', r.title, 'author', r.author, 'image', r.image_path,
        'status', CASE g.status WHEN 'added' THEN 'arrived' ELSE 'waiting' END,
        -- only a book that can still be opened has a way to it
        'editionId', (SELECT e.edition_key FROM public.reading_editions e WHERE g.status = 'added' AND e.edition_key = g.edition_key
            AND e.status = 'published' AND e.audience = 'public' AND public._reading_meta(e) IS NOT NULL),
        'note', CASE WHEN g.status = 'added' THEN g.note END, 'createdAt', r.created_at) AS item
    FROM public.reading_book_requests r JOIN public.reading_request_groups g ON g.id = r.group_id
    WHERE r.user_id = v_uid AND g.status IN ('open', 'added')
    ORDER BY r.created_at DESC LIMIT 100) x), '[]'::jsonb));
END
$$;

-- only a request still waiting; the last one asking takes the request with them
CREATE OR REPLACE FUNCTION public.reading_request_cancel(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF NOT private.reading_feature('requests', v_uid) THEN RAISE EXCEPTION 'Not allowed' USING errcode = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(88175, hashtext(v_uid::text));
  PERFORM 1 FROM public.reading_request_groups g WHERE g.id = p_id AND g.status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  DELETE FROM public.reading_book_requests r WHERE r.group_id = p_id AND r.user_id = v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  DELETE FROM public.reading_request_groups g WHERE g.id = p_id
    AND NOT EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = p_id);
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- admin

-- the open ones, most asked first, and the last closed ones
CREATE OR REPLACE FUNCTION public.reading_admin_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin();
BEGIN
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM public.reading_request_groups g WHERE g.status = 'open'
      AND EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = g.id)),
    'items', coalesce((SELECT jsonb_agg(x.item ORDER BY x.n DESC, x.first_at) FROM (
      SELECT count(*) AS n, min(r.created_at) AS first_at, jsonb_build_object('id', g.id, 'title', g.title,
          'author', coalesce(g.author, min(r.author)), 'count', count(*), 'createdAt', min(r.created_at), 'lastAt', max(r.created_at),
          'image', (array_agg(r.image_path ORDER BY r.created_at) FILTER (WHERE r.image_path IS NOT NULL))[1],
          'spellings', coalesce((SELECT jsonb_agg(s.t) FROM (SELECT DISTINCT r2.title AS t FROM public.reading_book_requests r2
              WHERE r2.group_id = g.id AND r2.title <> g.title ORDER BY 1 LIMIT 5) s), '[]'::jsonb)) AS item
      FROM public.reading_request_groups g JOIN public.reading_book_requests r ON r.group_id = g.id
      WHERE g.status = 'open'
      GROUP BY g.id
      ORDER BY count(*) DESC, min(r.created_at) LIMIT 500) x), '[]'::jsonb),
    'done', coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC) FROM (
      SELECT coalesce(g.closed_at, g.created_at) AS at, jsonb_build_object('id', g.id, 'title', g.title, 'author', g.author,
          'status', CASE g.status WHEN 'added' THEN 'added' ELSE 'closed' END, 'note', g.note, 'closedAt', g.closed_at,
          'bookTitle', (SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = g.edition_key),
          'count', (SELECT count(*) FROM public.reading_book_requests r WHERE r.group_id = g.id),
          'createdAt', coalesce((SELECT min(r.created_at) FROM public.reading_book_requests r WHERE r.group_id = g.id), g.created_at),
          'lastAt', coalesce((SELECT max(r.created_at) FROM public.reading_book_requests r WHERE r.group_id = g.id), g.created_at),
          'image', (SELECT r.image_path FROM public.reading_book_requests r WHERE r.group_id = g.id AND r.image_path IS NOT NULL ORDER BY r.created_at LIMIT 1)) AS item
      FROM public.reading_request_groups g WHERE g.status <> 'open'
      ORDER BY coalesce(g.closed_at, g.created_at) DESC LIMIT 100) x), '[]'::jsonb));
END
$$;

-- as in Stage 175, keeping the photos and the author
CREATE OR REPLACE FUNCTION public.reading_admin_request_merge(p_into uuid, p_from uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_from_key text; v_from_author text;
BEGIN
  IF p_into IS NULL OR p_from IS NULL OR p_into = p_from THEN RAISE EXCEPTION 'Choose two different requests' USING errcode = '22023'; END IF;
  PERFORM 1 FROM public.reading_request_groups g WHERE g.id IN (p_into, p_from) ORDER BY g.id FOR UPDATE;
  IF (SELECT count(*) FROM public.reading_request_groups g WHERE g.id IN (p_into, p_from) AND g.status = 'open') <> 2 THEN
    RETURN jsonb_build_object('result', 'gone');
  END IF;
  SELECT norm_key, author INTO v_from_key, v_from_author FROM public.reading_request_groups WHERE id = p_from;
  INSERT INTO public.reading_book_requests AS t (group_id, user_id, title, author, image_path, created_at)
    SELECT p_into, r.user_id, r.title, r.author, r.image_path, r.created_at FROM public.reading_book_requests r WHERE r.group_id = p_from
    ON CONFLICT (group_id, user_id) DO UPDATE SET author = coalesce(t.author, excluded.author), image_path = coalesce(t.image_path, excluded.image_path);
  UPDATE public.reading_request_groups SET author = coalesce(author, v_from_author) WHERE id = p_into;
  UPDATE public.reading_request_aliases SET group_id = p_into WHERE group_id = p_from;
  INSERT INTO public.reading_request_aliases (norm_key, group_id) VALUES (v_from_key, p_into)
    ON CONFLICT (norm_key) DO UPDATE SET group_id = excluded.group_id;
  DELETE FROM public.reading_request_groups WHERE id = p_from;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the book is now in the reading section: everyone who asked for it is told once
DROP FUNCTION IF EXISTS public.reading_admin_request_added(uuid, text);
CREATE OR REPLACE FUNCTION public.reading_admin_request_added(p_id uuid, p_edition_key text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_admin uuid := public._reading_require_admin();
  v_note text := nullif(btrim(coalesce(p_note, ''), E' \t\r\n'), '');
  v_title text; v_head text; v_body text; v_data jsonb; v_key text; r record; v_n integer := 0;
BEGIN
  IF length(coalesce(v_note, '')) > 300 THEN RAISE EXCEPTION 'The note is too long' USING errcode = '22023'; END IF;
  SELECT public._reading_meta(e)->>'title' INTO v_title FROM public.reading_editions e
    WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public';
  IF v_title IS NULL THEN RAISE EXCEPTION 'That book is not in the reading section' USING errcode = '22023'; END IF;
  UPDATE public.reading_request_groups SET status = 'added', edition_key = p_edition_key, note = v_note, closed_at = now(), closed_by = v_admin
    WHERE id = p_id AND status = 'open';
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  v_data := jsonb_build_object('type', 'new_book', 'editionId', p_edition_key);
  FOR r IN SELECT q.user_id FROM public.reading_book_requests q WHERE q.group_id = p_id LOOP
    v_key := 'request:' || p_id || ':' || r.user_id;
    IF private.reading_feature('requests', r.user_id) THEN
      v_head := 'تەلەپ قىلغان كىتابىڭىز كەلدى';
      v_body := v_title;
    ELSE
      v_head := 'يېڭى كىتاب';
      v_body := 'سىز تەلەپ قىلغان كىتاب قوشۇلدى: ' || v_title;
    END IF;
    INSERT INTO public.reading_notices (user_id, kind, title, body, data, dedupe_key)
      VALUES (r.user_id, 'request_added', v_head, v_body, v_data, v_key) ON CONFLICT (dedupe_key) DO NOTHING;
    v_n := v_n + 1;
    -- the phone notification follows the member's «يېڭى كىتاب» switch; the bell shows it either way
    IF coalesce((SELECT s.new_book FROM public.push_settings s WHERE s.user_id = r.user_id), true)
       AND EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = r.user_id) THEN
      INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
        VALUES ('request_added', r.user_id, v_head, v_body, v_data, v_key) ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('result', 'ok', 'told', v_n);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_request_delete(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin();
BEGIN
  DELETE FROM public.reading_request_groups WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- tidying: a request's photo is kept as long as its request

CREATE OR REPLACE FUNCTION private.reading_post_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-post-images' AND o.created_at < now() - interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = o.name AND p.status <> 'removed')
    AND NOT EXISTS (SELECT 1 FROM public.reading_book_requests q WHERE q.image_path = o.name)
  LIMIT 100
$$;

-- ---------------------------------------------------------------- who may call what

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_request_add', 'reading_request_image_begin', 'reading_request_image_approve',
        'reading_my_requests', 'reading_request_cancel', 'reading_admin_requests', 'reading_admin_request_merge', 'reading_admin_request_added',
        'reading_admin_request_delete']))
      OR (n.nspname = 'private' AND p.proname = 'reading_post_orphan_files')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.proname = 'reading_request_image_approve' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname <> 'reading_post_orphan_files' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
