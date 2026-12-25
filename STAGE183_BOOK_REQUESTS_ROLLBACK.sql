-- Undo STAGE183_BOOK_REQUESTS.sql: the request feature of Stage 175 as it was.
-- Lost: the links to cover photos (the minute job then removes the files), admin notes, and the separate listing of two requests
-- with one title and different authors (they are put together). Requests themselves stay.
BEGIN;

-- the old rule keeps one open request for one title
CREATE TEMPORARY TABLE stage183_twins ON COMMIT DROP AS
  SELECT id, first_value(id) OVER (PARTITION BY norm_key ORDER BY created_at, id) AS keep FROM public.reading_request_groups WHERE status = 'open';
INSERT INTO public.reading_book_requests (group_id, user_id, title, author, created_at)
  SELECT t.keep, r.user_id, r.title, r.author, r.created_at FROM public.reading_book_requests r JOIN stage183_twins t ON t.id = r.group_id
  WHERE t.id <> t.keep ON CONFLICT DO NOTHING;
UPDATE public.reading_request_aliases a SET group_id = t.keep FROM stage183_twins t WHERE a.group_id = t.id AND t.id <> t.keep;
DELETE FROM public.reading_request_groups g USING stage183_twins t WHERE g.id = t.id AND t.id <> t.keep;
DROP INDEX IF EXISTS public.reading_request_groups_title_idx;
CREATE UNIQUE INDEX IF NOT EXISTS reading_request_groups_open_idx ON public.reading_request_groups (norm_key) WHERE status = 'open';

DROP FUNCTION IF EXISTS public.reading_request_add(text, text, text);
DROP FUNCTION IF EXISTS public.reading_request_image_begin();
DROP FUNCTION IF EXISTS public.reading_request_image_approve(text);
DROP FUNCTION IF EXISTS public.reading_my_requests();
DROP FUNCTION IF EXISTS public.reading_request_cancel(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_request_delete(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_request_added(uuid, text, text);

CREATE OR REPLACE FUNCTION public.reading_request_add(p_title text, p_author text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := private.reading_member();
  v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_author text := nullif(btrim(regexp_replace(coalesce(p_author, ''), '\s+', ' ', 'g')), '');
  v_key text; v_group uuid;
BEGIN
  IF length(v_title) NOT BETWEEN 1 AND 200 OR length(coalesce(v_author, '')) > 120 THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
  v_key := private.reading_request_key(v_title);
  IF length(v_key) NOT BETWEEN 1 AND 600 THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
  -- one request at a time for one member, so the daily number cannot be passed
  PERFORM pg_advisory_xact_lock(88175, hashtext(v_uid::text));
  SELECT g.id INTO v_group FROM public.reading_request_groups g WHERE g.status = 'open' AND g.norm_key = v_key;
  IF v_group IS NULL THEN
    SELECT g.id INTO v_group FROM public.reading_request_aliases a
      JOIN public.reading_request_groups g ON g.id = a.group_id AND g.status = 'open' WHERE a.norm_key = v_key;
  END IF;
  -- the same member asking for the same book again counts once
  IF EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = v_group AND r.user_id = v_uid) THEN
    RETURN jsonb_build_object('result', 'ok');
  END IF;
  IF (SELECT count(*) FROM public.reading_book_requests r WHERE r.user_id = v_uid
        AND r.created_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul') >= 5 THEN
    RETURN jsonb_build_object('result', 'limit');
  END IF;
  IF v_group IS NULL THEN
    INSERT INTO public.reading_request_groups (norm_key, title, author) VALUES (v_key, v_title, v_author)
    ON CONFLICT (norm_key) WHERE status = 'open' DO UPDATE SET norm_key = excluded.norm_key
    RETURNING id INTO v_group;
  END IF;
  INSERT INTO public.reading_book_requests (group_id, user_id, title, author) VALUES (v_group, v_uid, v_title, v_author)
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin();
BEGIN
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM public.reading_request_groups g WHERE g.status = 'open'
      AND EXISTS (SELECT 1 FROM public.reading_book_requests r WHERE r.group_id = g.id)),
    'items', coalesce((SELECT jsonb_agg(x.item ORDER BY x.n DESC, x.created_at) FROM (
      SELECT count(*) AS n, g.created_at, jsonb_build_object('id', g.id, 'title', g.title,
          'author', coalesce(g.author, min(r.author)), 'count', count(*), 'createdAt', g.created_at,
          'spellings', coalesce((SELECT jsonb_agg(s.t) FROM (SELECT DISTINCT r2.title AS t FROM public.reading_book_requests r2
              WHERE r2.group_id = g.id AND r2.title <> g.title ORDER BY 1 LIMIT 5) s), '[]'::jsonb)) AS item
      FROM public.reading_request_groups g JOIN public.reading_book_requests r ON r.group_id = g.id
      WHERE g.status = 'open'
      GROUP BY g.id
      ORDER BY count(*) DESC, g.created_at LIMIT 500) x), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_request_merge(p_into uuid, p_from uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_from_key text;
BEGIN
  IF p_into IS NULL OR p_from IS NULL OR p_into = p_from THEN RAISE EXCEPTION 'Choose two different requests' USING errcode = '22023'; END IF;
  PERFORM 1 FROM public.reading_request_groups g WHERE g.id IN (p_into, p_from) ORDER BY g.id FOR UPDATE;
  IF (SELECT count(*) FROM public.reading_request_groups g WHERE g.id IN (p_into, p_from) AND g.status = 'open') <> 2 THEN
    RETURN jsonb_build_object('result', 'gone');
  END IF;
  SELECT norm_key INTO v_from_key FROM public.reading_request_groups WHERE id = p_from;
  INSERT INTO public.reading_book_requests (group_id, user_id, title, author, created_at)
    SELECT p_into, r.user_id, r.title, r.author, r.created_at FROM public.reading_book_requests r WHERE r.group_id = p_from
    ON CONFLICT DO NOTHING;
  UPDATE public.reading_request_aliases SET group_id = p_into WHERE group_id = p_from;
  INSERT INTO public.reading_request_aliases (norm_key, group_id) VALUES (v_from_key, p_into)
    ON CONFLICT (norm_key) DO UPDATE SET group_id = excluded.group_id;
  DELETE FROM public.reading_request_groups WHERE id = p_from;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_request_added(p_id uuid, p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_admin uuid := public._reading_require_admin();
  v_title text; v_body text; v_data jsonb; v_key text; r record; v_n integer := 0;
BEGIN
  SELECT public._reading_meta(e)->>'title' INTO v_title FROM public.reading_editions e
    WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public';
  IF v_title IS NULL THEN RAISE EXCEPTION 'That book is not in the reading section' USING errcode = '22023'; END IF;
  UPDATE public.reading_request_groups SET status = 'added', edition_key = p_edition_key, closed_at = now(), closed_by = v_admin
    WHERE id = p_id AND status = 'open';
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  v_body := 'سىز تەلەپ قىلغان كىتاب قوشۇلدى: ' || v_title;
  v_data := jsonb_build_object('type', 'new_book', 'editionId', p_edition_key);
  FOR r IN SELECT q.user_id FROM public.reading_book_requests q WHERE q.group_id = p_id LOOP
    v_key := 'request:' || p_id || ':' || r.user_id;
    INSERT INTO public.reading_notices (user_id, kind, title, body, data, dedupe_key)
      VALUES (r.user_id, 'request_added', 'يېڭى كىتاب', v_body, v_data, v_key) ON CONFLICT (dedupe_key) DO NOTHING;
    v_n := v_n + 1;
    -- the phone notification follows the member's «يېڭى كىتاب» switch; the bell shows it either way
    IF coalesce((SELECT s.new_book FROM public.push_settings s WHERE s.user_id = r.user_id), true)
       AND EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = r.user_id) THEN
      INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
        VALUES ('request_added', r.user_id, 'يېڭى كىتاب', v_body, v_data, v_key) ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('result', 'ok', 'told', v_n);
END
$$;

CREATE OR REPLACE FUNCTION private.reading_post_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-post-images' AND o.created_at < now() - interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = o.name AND p.status <> 'removed')
  LIMIT 100
$$;

ALTER TABLE public.reading_book_requests DROP COLUMN IF EXISTS image_path;
ALTER TABLE public.reading_request_groups DROP COLUMN IF EXISTS note;
DROP TABLE IF EXISTS public.reading_request_images;
DROP TABLE IF EXISTS public.reading_request_uses;

DELETE FROM public.reading_forum_features WHERE feature = 'requests';
ALTER TABLE public.reading_forum_features DROP CONSTRAINT IF EXISTS reading_forum_features_feature_check;
ALTER TABLE public.reading_forum_features ADD CONSTRAINT reading_forum_features_feature_check
  CHECK (feature IN ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules', 'style'));

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_request_add', 'reading_admin_requests', 'reading_admin_request_merge',
        'reading_admin_request_added']))
      OR (n.nspname = 'private' AND p.proname = 'reading_post_orphan_files')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.proname <> 'reading_post_orphan_files' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
