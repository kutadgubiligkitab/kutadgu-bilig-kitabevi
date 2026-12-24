-- STAGE175: book requests, offline reading and the reading time of a page.
-- Additive. New tables and functions; two CHECK lists get one more kind; three functions are replaced by newer copies of themselves.
-- No existing row is changed or removed. Undo with STAGE175_REQUESTS_OFFLINE_REMINDER_ROLLBACK.sql.
BEGIN;

-- ---------------------------------------------------------------- book requests («بۇ كىتابنى قوشۇڭ»)

CREATE TABLE IF NOT EXISTS public.reading_request_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  norm_key text NOT NULL CHECK (length(norm_key) BETWEEN 1 AND 600),
  title text NOT NULL,
  author text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'added', 'rejected')),
  edition_key text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS reading_request_groups_open_idx ON public.reading_request_groups (norm_key) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS public.reading_book_requests (
  group_id uuid NOT NULL REFERENCES public.reading_request_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  author text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS reading_book_requests_user_idx ON public.reading_book_requests (user_id, created_at DESC);

-- spellings the admin has put together by hand
CREATE TABLE IF NOT EXISTS public.reading_request_aliases (
  norm_key text PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES public.reading_request_groups(id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------- offline reading: which books a member has downloaded
-- One row for each book a member ever downloaded. Downloading it again does not add one, so it does not count again.
CREATE TABLE IF NOT EXISTS public.reading_downloads (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, edition_key)
);
CREATE INDEX IF NOT EXISTS reading_downloads_day_idx ON public.reading_downloads (user_id, day);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_request_groups', 'reading_book_requests', 'reading_request_aliases', 'reading_downloads'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;

-- a requested book that was added has a notification of its own
ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like', 'request_added'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book',
    'post_like', 'post_hidden', 'reply_like', 'request_added'));

-- ---------------------------------------------------------------- helpers

-- The same spelling rule the shop-book link uses (admin-reading-link.js): spaces, punctuation, marks and the letters people type
-- for each other do not make two names different.
CREATE OR REPLACE FUNCTION private.reading_request_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT regexp_replace(
    translate(
      btrim(regexp_replace(
        translate(
          regexp_replace(lower(normalize(coalesce(p, ''), NFKC)),
            U&'[\00AD\0610-\061A\0640\064B-\065F\0670\06D6-\06ED\200B-\200F\202A-\202E\2066-\2069\FEFF]', '', 'g'),
          U&'\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9',
          '01234567890123456789'),
        U&'([^[:alnum:]]|[\060C\061B\061F\06D4])+', ' ', 'g')),
      U&'\064A\06CC\06D0\06C8\0647\06BE\0629\06C0\06C1\0643\0622\0623\0625\0671',
      U&'\0649\0649\0649\06C7\06D5\06D5\06D5\06D5\06D5\06A9\0627\0627\0627\0627'),
    U&'(^| )\0626', '\1', 'g')
$$;

-- ---------------------------------------------------------------- member: ask for a book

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

-- ---------------------------------------------------------------- admin: the list, joining two, closing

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

CREATE OR REPLACE FUNCTION public.reading_admin_request_reject(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin();
BEGIN
  UPDATE public.reading_request_groups SET status = 'rejected', closed_at = now(), closed_by = v_admin WHERE id = p_id AND status = 'open';
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the book is now in the reading section: everyone who asked for it is told once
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

-- ---------------------------------------------------------------- the bell and the sender know the new kind

-- as in Stage 172, with a requested book under «يېڭى كىتابلار»
CREATE OR REPLACE FUNCTION public.reading_bell_list(p_tab text DEFAULT 'all', p_after_read boolean DEFAULT NULL,
  p_after_at timestamptz DEFAULT NULL, p_limit integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50); v_items jsonb; v_count integer;
BEGIN
  IF p_tab IS NULL OR p_tab NOT IN ('all', 'talk', 'books') THEN RAISE EXCEPTION 'Invalid tab' USING errcode = '22023'; END IF;
  WITH hidden AS (SELECT private.reading_hidden(v_uid) AS id),
  page AS (
    SELECT n.* FROM public.reading_notices n
    WHERE n.user_id = v_uid AND (n.actor_id IS NULL OR n.actor_id NOT IN (SELECT id FROM hidden))
      AND (p_tab = 'all' OR (p_tab = 'books') = (n.kind IN ('author_book', 'request_added')))
      AND (p_after_at IS NULL OR ((n.read_at IS NOT NULL), p_after_at) > (coalesce(p_after_read, false), n.created_at))
    ORDER BY (n.read_at IS NOT NULL), n.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'title', p.title, 'body', p.body, 'data', p.data,
    'createdAt', p.created_at, 'read', p.read_at IS NOT NULL) ORDER BY (p.read_at IS NOT NULL), p.created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page p;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit, 'books', private.reading_bell_json(v_uid));
END
$$;

-- as in Stage 173, with a requested book under the «يېڭى كىتاب» switch
CREATE OR REPLACE FUNCTION public.reading_sender_claim()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_ids bigint[];
BEGIN
  -- a message older than a day is no longer news; one that was tried twice is given up
  UPDATE public.push_outbox SET status = 'skipped', done_at = now() WHERE status = 'queued' AND created_at < now() - interval '24 hours';
  UPDATE public.push_outbox SET status = 'failed', done_at = now() WHERE status = 'sending' AND attempts >= 2 AND claimed_at < now() - interval '10 minutes';
  WITH picked AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.status = 'queued' OR (o.status = 'sending' AND o.claimed_at < now() - interval '10 minutes')
    ORDER BY o.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.push_outbox o SET status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.id
  )
  SELECT array_agg(id) INTO v_ids FROM claimed;
  RETURN jsonb_build_object('ids', coalesce(to_jsonb(v_ids), '[]'::jsonb), 'messages', coalesce((
    SELECT jsonb_agg(jsonb_build_object('outboxId', o.id, 'token', t.token, 'title', o.title, 'body', o.body, 'data', o.data) ORDER BY o.id)
    FROM public.push_outbox o
    JOIN public.push_tokens t ON o.user_id IS NULL OR t.user_id = o.user_id
    LEFT JOIN public.push_settings s ON s.user_id = t.user_id
    WHERE o.id = ANY (coalesce(v_ids, '{}'::bigint[]))
      AND (o.actor_id IS NULL OR NOT private.reading_blocked(t.user_id, o.actor_id))
      AND CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'request_added' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true)
            WHEN 'post_reply' THEN coalesce(s.post_reply, true) WHEN 'follow_post' THEN coalesce(s.follow_post, true)
            WHEN 'follow' THEN coalesce(s.new_follower, true) WHEN 'author_book' THEN coalesce(s.author_book, true)
            WHEN 'post_like' THEN coalesce(s.post_like, true) WHEN 'reply_like' THEN coalesce(s.post_like, true)
            WHEN 'post_hidden' THEN true
            ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

-- ---------------------------------------------------------------- offline reading

-- at most 3 different books a day, the day starting at midnight in Istanbul; a book downloaded before is never counted again
CREATE OR REPLACE FUNCTION private.reading_download_full(p_uid uuid, p_edition_key text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.reading_downloads d WHERE d.user_id = p_uid AND d.edition_key = p_edition_key)
    AND (SELECT count(*) FROM public.reading_downloads d
          WHERE d.user_id = p_uid AND d.day = (now() AT TIME ZONE 'Europe/Istanbul')::date) >= 3
$$;

-- what a signed-in member needs to keep one book: its pages and their sizes. The signed links come from the Worker.
CREATE OR REPLACE FUNCTION public.reading_download_manifest(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); e public.reading_editions; v public.reading_versions; m jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published' AND audience = 'public';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id AND status = 'prepared' AND verified_at IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  m := public._reading_meta(e);
  IF m IS NULL THEN RETURN NULL; END IF;
  IF e.locked THEN RETURN jsonb_build_object('locked', true); END IF;
  RETURN jsonb_build_object(
    'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
    'bookId', m->'bookId', 'pageCount', v.page_count,
    -- so the app can say so before it starts
    'dailyLimit', private.reading_download_full(v_uid, e.edition_key),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank,
                         'fit', jsonb_build_object('w', p.fit_width, 'h', p.fit_height, 'bytes', coalesce(p.fit_bytes, 0)),
                         'zoom', CASE WHEN p.zoom_key IS NULL THEN NULL
                                 ELSE jsonb_build_object('w', p.zoom_width, 'h', p.zoom_height, 'bytes', coalesce(p.zoom_bytes, 0)) END) ORDER BY p.ord)
                       FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

-- asked before the Worker signs pages for this member; the first call for a new book uses one of the day's three
CREATE OR REPLACE FUNCTION public.reading_download_pages(p_edition_key text, p_page_ids text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := private.reading_member();
  v_version text; v_vid uuid; v_locked boolean; v_ids text[];
BEGIN
  IF coalesce(array_length(p_page_ids, 1), 0) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Between 1 and 20 pages' USING errcode = '22023'; END IF;
  SELECT v.version, v.id, e.locked INTO v_version, v_vid, v_locked FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public' AND public._reading_meta(e) IS NOT NULL;
  IF v_vid IS NULL THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  IF v_locked THEN RETURN jsonb_build_object('result', 'locked'); END IF;
  SELECT coalesce(array_agg(p.page_id ORDER BY p.ord), '{}') INTO v_ids FROM public.reading_pages p
    WHERE p.version_id = v_vid AND p.page_id = ANY (p_page_ids);
  IF cardinality(v_ids) = 0 THEN RETURN jsonb_build_object('result', 'ok', 'version', v_version, 'ids', '[]'::jsonb); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_downloads d WHERE d.user_id = v_uid AND d.edition_key = p_edition_key) THEN
    -- one new book at a time for one member, so two started together cannot both take the last place
    PERFORM pg_advisory_xact_lock(88176, hashtext(v_uid::text));
    IF private.reading_download_full(v_uid, p_edition_key) THEN RETURN jsonb_build_object('result', 'limit'); END IF;
    INSERT INTO public.reading_downloads (user_id, edition_key, day)
      VALUES (v_uid, p_edition_key, (now() AT TIME ZONE 'Europe/Istanbul')::date) ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('result', 'ok', 'version', v_version, 'ids', to_jsonb(v_ids));
END
$$;

-- what became of the books a device holds: still there (and which version), locked, or taken out of the reading section
CREATE OR REPLACE FUNCTION public.reading_download_status(p_edition_keys text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF coalesce(array_length(p_edition_keys, 1), 0) > 1000 THEN RAISE EXCEPTION 'Too many books' USING errcode = '22023'; END IF;
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(jsonb_build_object('editionId', k.key,
      'state', CASE WHEN x.version IS NULL THEN 'removed' WHEN x.locked THEN 'locked' ELSE 'ok' END, 'version', x.version))
    FROM (SELECT DISTINCT unnest(p_edition_keys) AS key) k
    LEFT JOIN LATERAL (SELECT v.version, e.locked FROM public.reading_editions e
      JOIN public.reading_versions v ON v.id = e.published_version_id AND v.status = 'prepared' AND v.verified_at IS NOT NULL
      WHERE e.edition_key = k.key AND e.status = 'published' AND e.audience = 'public' AND public._reading_meta(e) IS NOT NULL) x ON true),
    '[]'::jsonb));
END
$$;

-- ---------------------------------------------------------------- the newest reading position wins

-- reading_progress_save for a place that may have been read a while ago (without internet)
CREATE OR REPLACE FUNCTION public.reading_progress_sync(p_edition_key text, p_page_number integer, p_page_count integer, p_seen integer[], p_read_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := private.reading_member();
  v_at timestamptz := least(coalesce(p_read_at, now()), now());
  v_old public.reading_member_progress; v_result jsonb;
BEGIN
  -- read before the member cleared everything: it stays cleared
  IF EXISTS (SELECT 1 FROM public.reading_history_clears c WHERE c.user_id = v_uid AND c.cleared_at >= v_at) THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  PERFORM pg_advisory_xact_lock(88171, hashtext(v_uid::text || p_edition_key));
  SELECT * INTO v_old FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key;
  v_result := public.reading_progress_save(p_edition_key,
    CASE WHEN v_old.updated_at > v_at THEN v_old.page_number ELSE p_page_number END, p_page_count, p_seen);
  IF v_result->>'result' = 'ok' THEN
    -- the time of the place, not of its arrival; a book taken off the list after it was read stays off
    UPDATE public.reading_member_progress p SET updated_at = greatest(coalesce(v_old.updated_at, v_at), v_at),
        hidden_at = CASE WHEN v_old.hidden_at > v_at THEN v_old.hidden_at END
      WHERE p.user_id = v_uid AND p.edition_key = p_edition_key;
  END IF;
  RETURN v_result;
END
$$;

-- as in Stage 168, with the place and its time
CREATE OR REPLACE FUNCTION public.reading_book_state(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object(
    'liked', EXISTS (SELECT 1 FROM public.reading_likes l WHERE l.user_id = v_uid AND l.edition_key = p_edition_key),
    'bookmarks', coalesce((SELECT jsonb_agg(jsonb_build_object('pageId', b.page_id, 'pageNumber', b.page_number,
        'ts', floor(extract(epoch FROM b.created_at) * 1000)::bigint) ORDER BY b.created_at)
      FROM public.reading_bookmarks b WHERE b.user_id = v_uid AND b.edition_key = p_edition_key), '[]'::jsonb),
    -- where the member last was, and when: another device opens the book there if that is newer than its own place
    'position', (SELECT jsonb_build_object('pageNumber', p.page_number, 'readAt', floor(extract(epoch FROM p.updated_at) * 1000)::bigint)
      FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key));
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_request_add', 'reading_admin_requests', 'reading_admin_request_merge',
        'reading_admin_request_reject', 'reading_admin_request_added', 'reading_download_manifest', 'reading_download_pages',
        'reading_download_status', 'reading_progress_sync']))
       OR (n.nspname = 'private' AND p.proname IN ('reading_request_key', 'reading_download_full'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname = 'public' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
