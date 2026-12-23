-- Stage 168: the reading section's community and notifications.
--
-- New tables and functions only. No existing table, row, book, price, stock, order, payment or member record is changed.
-- The one thing added to an existing table is an AFTER UPDATE trigger on public.orders: when an order first becomes
-- 'shipped' it puts one message into a send queue. It cannot change the order, and an error inside it is swallowed, so
-- it can never stop an order update.
--
-- Every table has row level security and no policy: the app and the admin reach them only through the functions below.
-- Safe to run again. Rollback: STAGE168_READING_COMMUNITY_ROLLBACK.sql.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

-- ---------------------------------------------------------------- tables

CREATE TABLE IF NOT EXISTS public.reading_member_profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 2 AND 40),
  bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 120),
  hide_reading boolean NOT NULL DEFAULT false,
  rules_accepted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.reading_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_key text NOT NULL CHECK (edition_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.reading_comments(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'removed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_comments_edition_idx ON public.reading_comments (edition_key, created_at DESC) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS reading_comments_parent_idx ON public.reading_comments (parent_id);
CREATE INDEX IF NOT EXISTS reading_comments_user_idx ON public.reading_comments (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reading_likes (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, edition_key)
);

CREATE TABLE IF NOT EXISTS public.reading_comment_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  comment_id uuid REFERENCES public.reading_comments(id) ON DELETE SET NULL,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  edition_key text NOT NULL,
  snapshot text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'removed', 'banned', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reading_comment_reports_status_idx ON public.reading_comment_reports (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reading_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (blocker_id, blocked_user_id)
);

CREATE TABLE IF NOT EXISTS public.reading_comment_bans (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.reading_bad_words (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  word text NOT NULL UNIQUE CHECK (char_length(word) BETWEEN 2 AND 60),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.reading_quotes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  source text NOT NULL DEFAULT '' CHECK (char_length(source) <= 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.reading_bookmarks (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL,
  page_id text NOT NULL CHECK (char_length(page_id) BETWEEN 1 AND 100),
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, edition_key, page_id)
);

CREATE TABLE IF NOT EXISTS public.reading_member_progress (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL,
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 5000),
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 5000),
  seen integer[] NOT NULL DEFAULT '{}',
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, edition_key)
);

CREATE TABLE IF NOT EXISTS public.push_tokens (
  token text PRIMARY KEY CHECK (token ~ '^Expo(nent)?PushToken\[[^]]{1,200}\]$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON public.push_tokens (user_id);

CREATE TABLE IF NOT EXISTS public.push_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  new_book boolean NOT NULL DEFAULT true,
  reply boolean NOT NULL DEFAULT true,
  order_updates boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.push_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup')),
  -- null only for new_book, which goes to every member who keeps it switched on
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  done_at timestamptz,
  CHECK ((kind = 'new_book') = (user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS push_outbox_status_idx ON public.push_outbox (status, id);

CREATE TABLE IF NOT EXISTS public.push_tickets (
  ticket_id text PRIMARY KEY,
  token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.push_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  secret text NOT NULL,
  function_url text NOT NULL
);
INSERT INTO private.push_config (id, secret, function_url)
VALUES (true, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'https://fxlojnqwyojqjskfggmh.supabase.co/functions/v1/send-push')
ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_member_profiles', 'reading_comments', 'reading_likes', 'reading_comment_reports', 'reading_blocks',
    'reading_comment_bans', 'reading_bad_words', 'reading_quotes', 'reading_bookmarks', 'reading_member_progress', 'push_tokens',
    'push_settings', 'push_outbox', 'push_tickets'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;
ALTER TABLE private.push_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.push_config FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- helpers

CREATE OR REPLACE FUNCTION private.reading_member()
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE v uuid := auth.uid();
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'Authentication required' USING errcode = '42501'; END IF;
  RETURN v;
END
$$;

-- lower case, without harakat, tatweel and invisible joiners; letters repeated three or more times count once
CREATE OR REPLACE FUNCTION private.reading_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT regexp_replace(
    regexp_replace(lower(translate(coalesce(p, ''), 'İI', 'ii')), U&'[\0640\064B-\065F\0670\00AD\200B-\200F\2060\FEFF]', '', 'g'),
    '(.)\1{2,}', '\1', 'g')
$$;

-- A listed word matches a whole word. A trailing * also matches words that begin with it (for suffixes).
CREATE OR REPLACE FUNCTION private.reading_has_bad_word(p text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  WITH t AS (
    SELECT ' ' || btrim(regexp_replace(private.reading_norm(p), U&'[[:space:][:punct:]\060C\061B\061F\06D4\00AB\00BB\2018\2019\201C\201D\2026\2013\2014]+', ' ', 'g')) || ' ' AS s
  )
  SELECT EXISTS (
    SELECT 1 FROM public.reading_bad_words w, t
    WHERE CASE WHEN right(w.word, 1) = '*' THEN position(' ' || private.reading_norm(rtrim(w.word, '*')) IN t.s) > 0
               ELSE position(' ' || private.reading_norm(w.word) || ' ' IN t.s) > 0 END
  )
$$;

CREATE OR REPLACE FUNCTION private.reading_edition_public(p_edition_key text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_editions e WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public')
$$;

CREATE OR REPLACE FUNCTION private.reading_name(p_user uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT m.display_name FROM public.reading_member_profiles m WHERE m.user_id = p_user), 'ئەزا')
$$;

-- ---------------------------------------------------------------- comments, likes, reports, blocks

CREATE OR REPLACE FUNCTION public.reading_comments_list(p_edition_key text, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50); v_items jsonb; v_count integer;
BEGIN
  IF NOT private.reading_edition_public(p_edition_key) THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false); END IF;
  WITH hidden AS (SELECT b.blocked_user_id AS id FROM public.reading_blocks b WHERE b.blocker_id = v_uid),
  page AS (
    SELECT c.* FROM public.reading_comments c
    WHERE c.edition_key = p_edition_key AND c.parent_id IS NULL AND c.status = 'visible'
      AND (p_before IS NULL OR c.created_at < p_before) AND c.user_id NOT IN (SELECT id FROM hidden)
    ORDER BY c.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', private.reading_name(p.user_id), 'body', p.body, 'createdAt', p.created_at, 'mine', coalesce(p.user_id = v_uid, false),
      'replies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', private.reading_name(r.user_id), 'body', r.body,
                    'createdAt', r.created_at, 'mine', coalesce(r.user_id = v_uid, false)) ORDER BY r.created_at)
                  FROM public.reading_comments r
                  WHERE r.parent_id = p.id AND r.status = 'visible' AND r.user_id NOT IN (SELECT id FROM hidden)), '[]'::jsonb)
    ) ORDER BY p.created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page p;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_add(p_edition_key text, p_body text, p_parent_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_body text := btrim(coalesce(p_body, '')); v_target public.reading_comments; v_parent uuid; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(88168, hashtext(v_uid::text));
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = v_uid AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid) THEN RAISE EXCEPTION 'Commenting is not allowed' USING errcode = 'P0602'; END IF;
  IF NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN RAISE EXCEPTION 'Comment is empty or too long' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v_body) THEN RAISE EXCEPTION 'Comment has a blocked word' USING errcode = 'P0603'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '15 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_comments c WHERE c.user_id = v_uid AND c.created_at > clock_timestamp() - interval '24 hours') >= 100 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  IF p_parent_id IS NOT NULL THEN
    SELECT * INTO v_target FROM public.reading_comments c WHERE c.id = p_parent_id AND c.edition_key = p_edition_key AND c.status = 'visible';
    IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
    -- replies are one level deep: a reply to a reply sits under the same comment
    v_parent := coalesce(v_target.parent_id, v_target.id);
  END IF;
  INSERT INTO public.reading_comments (edition_key, user_id, parent_id, body) VALUES (p_edition_key, v_uid, v_parent, v_body) RETURNING id INTO v_id;
  IF v_target.id IS NOT NULL AND v_target.user_id <> v_uid
     AND NOT EXISTS (SELECT 1 FROM public.reading_blocks b WHERE b.blocker_id = v_target.user_id AND b.blocked_user_id = v_uid) THEN
    INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
    VALUES ('reply', v_target.user_id, 'ئىنكاسىڭىزغا جاۋاب كەلدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'reply', 'editionId', p_edition_key, 'commentId', v_id), 'reply:' || v_id)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_delete(p_comment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_comments c WHERE c.id = p_comment_id AND c.user_id = v_uid;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'deleted' ELSE 'not_found' END);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_report(p_comment_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); c public.reading_comments;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other') THEN
    RAISE EXCEPTION 'Invalid report reason' USING errcode = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(88169, hashtext(v_uid::text));
  SELECT * INTO c FROM public.reading_comments x WHERE x.id = p_comment_id AND x.status = 'visible';
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
  IF c.user_id = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.comment_id = c.id) THEN
    RETURN jsonb_build_object('result', 'duplicate');
  END IF;
  IF (SELECT count(*) FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.created_at > now() - interval '24 hours') >= 30 THEN
    RAISE EXCEPTION 'Daily report limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_id, author_name, edition_key, snapshot, reason)
  VALUES (v_uid, c.id, c.user_id, private.reading_name(c.user_id), c.edition_key, c.body, p_reason);
  RETURN jsonb_build_object('result', 'created');
END
$$;

-- Blocking hides the writer at once and tells the shop, through the report list.
CREATE OR REPLACE FUNCTION public.reading_comment_block(p_comment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); c public.reading_comments; v_name text;
BEGIN
  PERFORM pg_advisory_xact_lock(88170, hashtext(v_uid::text));
  SELECT * INTO c FROM public.reading_comments x WHERE x.id = p_comment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
  IF c.user_id = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  IF (SELECT count(*) FROM public.reading_blocks b WHERE b.blocker_id = v_uid) >= 200 THEN RAISE EXCEPTION 'Block limit' USING errcode = 'P0605'; END IF;
  v_name := private.reading_name(c.user_id);
  INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (v_uid, c.user_id, v_name)
  ON CONFLICT (blocker_id, blocked_user_id) DO NOTHING;
  IF FOUND AND NOT EXISTS (SELECT 1 FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.comment_id = c.id) THEN
    INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_id, author_name, edition_key, snapshot, reason)
    VALUES (v_uid, c.id, c.user_id, v_name, c.edition_key, c.body, 'blocked');
  END IF;
  RETURN jsonb_build_object('result', 'blocked');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_my_blocks()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.blocked_name) ORDER BY b.created_at DESC)
    FROM public.reading_blocks b WHERE b.blocker_id = v_uid), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_unblock(p_block_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_blocks b WHERE b.id = p_block_id AND b.blocker_id = v_uid;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_like_set(p_edition_key text, p_liked boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF coalesce(p_liked, false) THEN
    IF NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
    INSERT INTO public.reading_likes (user_id, edition_key) VALUES (v_uid, p_edition_key) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.reading_likes l WHERE l.user_id = v_uid AND l.edition_key = p_edition_key;
  END IF;
  RETURN jsonb_build_object('liked', coalesce(p_liked, false));
END
$$;

-- ---------------------------------------------------------------- profile, progress, bookmarks

-- the name offered at first: the account's own name, unless it looks like an e-mail address
CREATE OR REPLACE FUNCTION private.reading_suggested_name(p_user uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN n IS NULL OR position('@' IN n) > 0 OR char_length(n) < 2 THEN '' ELSE left(n, 40) END
  FROM (SELECT (SELECT btrim(p.full_name) FROM public.profiles p WHERE p.id = p_user) AS n) x
$$;

CREATE OR REPLACE FUNCTION private.reading_profile_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('displayName', coalesce(m.display_name, ''), 'bio', coalesce(m.bio, ''), 'hideReading', coalesce(m.hide_reading, false),
    'rulesAccepted', m.rules_accepted_at IS NOT NULL, 'suggestedName', private.reading_suggested_name(p_user))
  FROM (SELECT 1) one LEFT JOIN public.reading_member_profiles m ON m.user_id = p_user
$$;

CREATE OR REPLACE FUNCTION private.reading_check_name(p_name text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v) < 2 OR char_length(v) > 40 OR position('@' IN v) > 0 THEN RAISE EXCEPTION 'Invalid name' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v) THEN RAISE EXCEPTION 'Name has a blocked word' USING errcode = 'P0603'; END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_profile_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN private.reading_profile_json(private.reading_member());
END
$$;

CREATE OR REPLACE FUNCTION public.reading_rules_accept(p_display_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name);
BEGIN
  INSERT INTO public.reading_member_profiles AS m (user_id, display_name, rules_accepted_at) VALUES (v_uid, v_name, now())
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, rules_accepted_at = coalesce(m.rules_accepted_at, now()), updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_profile_save(p_display_name text, p_bio text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name);
  v_bio text := btrim(regexp_replace(coalesce(p_bio, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v_bio) > 120 THEN RAISE EXCEPTION 'Bio is too long' USING errcode = '22023'; END IF;
  IF private.reading_has_bad_word(v_bio) THEN RAISE EXCEPTION 'Bio has a blocked word' USING errcode = 'P0603'; END IF;
  INSERT INTO public.reading_member_profiles (user_id, display_name, bio) VALUES (v_uid, v_name, v_bio)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, bio = excluded.bio, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_privacy_set(p_hide boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  INSERT INTO public.reading_member_profiles (user_id, hide_reading) VALUES (v_uid, coalesce(p_hide, false))
  ON CONFLICT (user_id) DO UPDATE SET hide_reading = excluded.hide_reading, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_book_state(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object(
    'liked', EXISTS (SELECT 1 FROM public.reading_likes l WHERE l.user_id = v_uid AND l.edition_key = p_edition_key),
    'bookmarks', coalesce((SELECT jsonb_agg(jsonb_build_object('pageId', b.page_id, 'pageNumber', b.page_number,
        'ts', floor(extract(epoch FROM b.created_at) * 1000)::bigint) ORDER BY b.created_at)
      FROM public.reading_bookmarks b WHERE b.user_id = v_uid AND b.edition_key = p_edition_key), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_bookmark_set(p_edition_key text, p_page_id text, p_page_number integer, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF coalesce(p_on, false) THEN
    IF NOT private.reading_edition_public(p_edition_key) THEN RETURN jsonb_build_object('result', 'ignored'); END IF;
    IF (SELECT count(*) FROM public.reading_bookmarks b WHERE b.user_id = v_uid AND b.edition_key = p_edition_key) >= 1000 THEN
      RETURN jsonb_build_object('result', 'ignored');
    END IF;
    INSERT INTO public.reading_bookmarks (user_id, edition_key, page_id, page_number) VALUES (v_uid, p_edition_key, p_page_id, p_page_number)
    ON CONFLICT (user_id, edition_key, page_id) DO UPDATE SET page_number = excluded.page_number;
  ELSE
    DELETE FROM public.reading_bookmarks b WHERE b.user_id = v_uid AND b.edition_key = p_edition_key AND b.page_id = p_page_id;
  END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- p_seen are pages that stayed on screen for a few seconds. A book counts as read once its last page is among them and
-- at least 80% of its pages are.
CREATE OR REPLACE FUNCTION public.reading_progress_save(p_edition_key text, p_page_number integer, p_page_count integer, p_seen integer[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_seen integer[]; v_number integer;
BEGIN
  IF p_page_count IS NULL OR p_page_count < 1 OR p_page_count > 5000 OR NOT private.reading_edition_public(p_edition_key)
     OR coalesce(array_length(p_seen, 1), 0) > 5000 THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  IF (SELECT count(*) FROM public.reading_member_progress p WHERE p.user_id = v_uid) >= 500
     AND NOT EXISTS (SELECT 1 FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key) THEN
    RETURN jsonb_build_object('result', 'ignored');
  END IF;
  v_number := least(greatest(coalesce(p_page_number, 1), 1), p_page_count);
  PERFORM pg_advisory_xact_lock(88171, hashtext(v_uid::text || p_edition_key));
  SELECT coalesce(array_agg(n ORDER BY n), '{}') INTO v_seen FROM (
    SELECT DISTINCT n FROM unnest(coalesce((SELECT p.seen FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.edition_key = p_edition_key), '{}'::integer[])
      || coalesce(p_seen, '{}'::integer[])) AS n WHERE n BETWEEN 1 AND p_page_count
  ) s;
  INSERT INTO public.reading_member_progress AS m (user_id, edition_key, page_number, page_count, seen, finished_at)
  VALUES (v_uid, p_edition_key, v_number, p_page_count, v_seen,
    CASE WHEN p_page_count = ANY (v_seen) AND cardinality(v_seen) >= ceil(p_page_count * 0.8) THEN now() END)
  ON CONFLICT (user_id, edition_key) DO UPDATE SET page_number = excluded.page_number, page_count = excluded.page_count, seen = excluded.seen,
    finished_at = coalesce(m.finished_at, excluded.finished_at), updated_at = now();
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_my_page()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
  v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul';
BEGIN
  RETURN jsonb_build_object(
    'profile', private.reading_profile_json(v_uid),
    'stats', (SELECT jsonb_build_object(
        'booksRead', count(*) FILTER (WHERE p.finished_at IS NOT NULL),
        'pagesRead', coalesce(sum(cardinality(p.seen)), 0),
        'booksThisMonth', count(*) FILTER (WHERE p.finished_at >= v_month))
      FROM public.reading_member_progress p WHERE p.user_id = v_uid),
    'reading', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('editionId', p.edition_key, 'pageNumber', p.page_number, 'pageCount', p.page_count) AS item
        FROM public.reading_member_progress p WHERE p.user_id = v_uid AND p.finished_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x), '[]'::jsonb),
    'liked', coalesce((SELECT jsonb_agg(l.edition_key ORDER BY l.created_at DESC) FROM public.reading_likes l WHERE l.user_id = v_uid), '[]'::jsonb),
    'comments', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('id', c.id, 'editionId', c.edition_key, 'body', c.body, 'createdAt', c.created_at, 'isReply', c.parent_id IS NOT NULL) AS item
        FROM public.reading_comments c WHERE c.user_id = v_uid AND c.status = 'visible' ORDER BY c.created_at DESC LIMIT 50) x), '[]'::jsonb));
END
$$;

-- ---------------------------------------------------------------- daily quote

-- one quote a day, the same for everyone, going round the list; the day starts at midnight in Istanbul
CREATE OR REPLACE FUNCTION public.reading_daily_quote(p_day date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH q AS (SELECT body, source, row_number() OVER (ORDER BY id) - 1 AS n, count(*) OVER () AS total FROM public.reading_quotes)
  SELECT jsonb_build_object('body', q.body, 'source', q.source) FROM q
  WHERE q.n = mod(mod(coalesce(CASE WHEN auth.uid() IS NOT NULL AND public.is_kutadgu_admin() THEN p_day END, (now() AT TIME ZONE 'Europe/Istanbul')::date) - DATE '2026-01-01', q.total::integer) + q.total::integer, q.total::integer)
$$;

-- ---------------------------------------------------------------- push: members

CREATE OR REPLACE FUNCTION public.reading_push_register(p_token text, p_platform text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\[[^]]{1,200}\]$' OR p_platform NOT IN ('ios', 'android') THEN
    RAISE EXCEPTION 'Invalid token' USING errcode = '22023';
  END IF;
  -- a token names one phone: it moves to whoever is signed in on that phone now
  INSERT INTO public.push_tokens (token, user_id, platform) VALUES (p_token, v_uid, p_platform)
  ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, updated_at = now();
  DELETE FROM public.push_tokens t WHERE t.user_id = v_uid AND t.token NOT IN (
    SELECT x.token FROM public.push_tokens x WHERE x.user_id = v_uid ORDER BY x.updated_at DESC LIMIT 10);
  INSERT INTO public.push_settings (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_push_unregister(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.push_tokens t WHERE t.token = p_token AND t.user_id = v_uid;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION private.reading_push_settings_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('newBook', coalesce(s.new_book, true), 'reply', coalesce(s.reply, true), 'order', coalesce(s.order_updates, true))
  FROM (SELECT 1) one LEFT JOIN public.push_settings s ON s.user_id = p_user
$$;

CREATE OR REPLACE FUNCTION public.reading_push_settings_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN private.reading_push_settings_json(private.reading_member());
END
$$;

CREATE OR REPLACE FUNCTION public.reading_push_settings_set(p_new_book boolean, p_reply boolean, p_order boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  INSERT INTO public.push_settings (user_id, new_book, reply, order_updates) VALUES (v_uid, coalesce(p_new_book, true), coalesce(p_reply, true), coalesce(p_order, true))
  ON CONFLICT (user_id) DO UPDATE SET new_book = excluded.new_book, reply = excluded.reply, order_updates = excluded.order_updates, updated_at = now();
  RETURN private.reading_push_settings_json(v_uid);
END
$$;

-- ---------------------------------------------------------------- push: order shipped (read only on orders)

CREATE OR REPLACE FUNCTION private.reading_push_order_shipped()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  BEGIN
    INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
    VALUES ('order_shipped', NEW.user_id, 'قۇتادغۇبىلىك كىتابخانىسى', 'زاكازىڭىز يولغا چىقتى',
      jsonb_build_object('type', 'order', 'orderNo', NEW.order_no), 'order-shipped:' || NEW.id)
    ON CONFLICT (dedupe_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a notification is never a reason to refuse an order change
  END;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS orders_push_shipped ON public.orders;
CREATE TRIGGER orders_push_shipped AFTER UPDATE OF status ON public.orders
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'shipped' AND NEW.user_id IS NOT NULL
  AND NEW.delivery_method IS DISTINCT FROM 'دۇكاندىن ئېلىش')
EXECUTE FUNCTION private.reading_push_order_shipped();

-- ---------------------------------------------------------------- admin

CREATE OR REPLACE FUNCTION public.reading_admin_community_counts()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object('openReports', (SELECT count(*) FROM public.reading_comment_reports r WHERE r.status = 'open'));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_reports(p_open boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(x.item) FROM (
    SELECT jsonb_build_object('id', r.id, 'author', r.author_name, 'body', r.snapshot, 'reason', r.reason, 'status', r.status,
      'createdAt', r.created_at, 'editionKey', r.edition_key,
      'title', coalesce((SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = r.edition_key), r.edition_key),
      'commentExists', EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = r.comment_id AND c.status = 'visible'),
      'authorExists', r.author_id IS NOT NULL,
      'authorBanned', EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id)) AS item
    FROM public.reading_comment_reports r
    WHERE (r.status = 'open') = coalesce(p_open, true)
    ORDER BY r.created_at DESC LIMIT 200) x), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_resolve_report(p_report_id uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); r public.reading_comment_reports; v_status text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('remove', 'ban', 'dismiss') THEN RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  SELECT * INTO r FROM public.reading_comment_reports x WHERE x.id = p_report_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'open' THEN RETURN jsonb_build_object('result', 'stale'); END IF;
  IF p_action = 'dismiss' THEN
    v_status := 'dismissed';
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (id = r.id OR (r.comment_id IS NOT NULL AND comment_id = r.comment_id));
  ELSE
    IF p_action = 'ban' THEN
      IF r.author_id IS NULL THEN RETURN jsonb_build_object('result', 'no_author'); END IF;
      IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = r.author_id) THEN RETURN jsonb_build_object('result', 'protected'); END IF;
      INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (r.author_id, r.author_name, v_admin) ON CONFLICT DO NOTHING;
    END IF;
    v_status := CASE WHEN p_action = 'ban' THEN 'banned' ELSE 'removed' END;
    UPDATE public.reading_comments SET status = 'removed' WHERE id = r.comment_id;
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (id = r.id OR (r.comment_id IS NOT NULL AND comment_id = r.comment_id));
  END IF;
  RETURN jsonb_build_object('result', v_status);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_bans()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('userId', b.user_id, 'name', b.display_name, 'createdAt', b.created_at) ORDER BY b.created_at DESC)
    FROM public.reading_comment_bans b), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_unban(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  DELETE FROM public.reading_comment_bans WHERE user_id = p_user_id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_words()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'word', w.word) ORDER BY w.word) FROM public.reading_bad_words w), '[]'::jsonb);
END
$$;

-- several words can be given at once, separated by commas or new lines
CREATE OR REPLACE FUNCTION public.reading_admin_word_add(p_words text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_added integer;
BEGIN
  PERFORM public._reading_require_admin();
  INSERT INTO public.reading_bad_words (word)
  SELECT DISTINCT w FROM (
    SELECT btrim(regexp_replace(private.reading_norm(part), '\s+', ' ', 'g')) AS w
    FROM regexp_split_to_table(coalesce(p_words, ''), U&'[,\060C\000A\000D]+') AS part) x
  WHERE char_length(rtrim(w, '*')) >= 2 AND char_length(w) <= 60
  ON CONFLICT (word) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN jsonb_build_object('added', v_added);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_word_delete(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  DELETE FROM public.reading_bad_words WHERE id = p_id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_quotes()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'body', q.body, 'source', q.source) ORDER BY q.id DESC) FROM public.reading_quotes q), '[]'::jsonb),
    'today', public.reading_daily_quote(NULL));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_quote_save(p_id bigint, p_body text, p_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_body text := btrim(coalesce(p_body, '')); v_source text := btrim(coalesce(p_source, '')); v_id bigint;
BEGIN
  PERFORM public._reading_require_admin();
  IF char_length(v_body) < 1 OR char_length(v_body) > 500 OR char_length(v_source) > 160 THEN RAISE EXCEPTION 'Invalid quote' USING errcode = '22023'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.reading_quotes (body, source) VALUES (v_body, v_source) RETURNING id INTO v_id;
  ELSE
    UPDATE public.reading_quotes SET body = v_body, source = v_source, updated_at = now() WHERE id = p_id RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_quote_delete(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  DELETE FROM public.reading_quotes WHERE id = p_id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- what «ئۇقتۇرۇش ئەۋەتىش» would send, for the admin to see before confirming
CREATE OR REPLACE FUNCTION public.reading_admin_new_book_preview(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v_title text;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions x WHERE x.id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Edition not found' USING errcode = 'P0002'; END IF;
  v_title := public._reading_meta(e)->>'title';
  IF e.status <> 'published' OR e.audience <> 'public' OR e.locked OR v_title IS NULL THEN RETURN jsonb_build_object('ready', false); END IF;
  RETURN jsonb_build_object('ready', true, 'title', 'يېڭى كىتاب', 'body', '«' || v_title || '» ھەقسىز ئوقۇشقا قوشۇلدى.',
    'devices', (SELECT count(*) FROM public.push_tokens t LEFT JOIN public.push_settings s ON s.user_id = t.user_id WHERE coalesce(s.new_book, true)),
    'sentAt', (SELECT o.created_at FROM public.push_outbox o WHERE o.dedupe_key = 'new-book:' || e.edition_key));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_new_book_send(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE p jsonb; v_key text;
BEGIN
  PERFORM public._reading_require_admin();
  p := public.reading_admin_new_book_preview(p_edition_id);
  IF NOT (p->>'ready')::boolean THEN RETURN jsonb_build_object('result', 'not_ready'); END IF;
  SELECT edition_key INTO v_key FROM public.reading_editions WHERE id = p_edition_id;
  INSERT INTO public.push_outbox (kind, title, body, data, dedupe_key)
  VALUES ('new_book', p->>'title', p->>'body', jsonb_build_object('type', 'new_book', 'editionId', v_key), 'new-book:' || v_key)
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'queued' ELSE 'already' END);
END
$$;

-- «دۇكاندىن ئالسىڭىز بولىدۇ» for a shop pickup order. Reads the order; changes nothing about it.
CREATE OR REPLACE FUNCTION public.reading_admin_pickup_preview(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE o record;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT id, user_id, status, delivery_method, order_no INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING errcode = 'P0002'; END IF;
  IF o.delivery_method IS DISTINCT FROM 'دۇكاندىن ئېلىش' OR o.user_id IS NULL OR o.status = 'cancelled' THEN RETURN jsonb_build_object('ready', false); END IF;
  RETURN jsonb_build_object('ready', true, 'title', 'قۇتادغۇبىلىك كىتابخانىسى', 'body', 'زاكازىڭىزنى دۇكاندىن ئالسىڭىز بولىدۇ',
    'devices', (SELECT count(*) FROM public.push_tokens t LEFT JOIN public.push_settings s ON s.user_id = t.user_id
                WHERE t.user_id = o.user_id AND coalesce(s.order_updates, true)),
    'sentAt', (SELECT x.created_at FROM public.push_outbox x WHERE x.dedupe_key = 'order-pickup:' || o.id));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_pickup_send(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE p jsonb; o record;
BEGIN
  PERFORM public._reading_require_admin();
  p := public.reading_admin_pickup_preview(p_order_id);
  IF NOT (p->>'ready')::boolean THEN RETURN jsonb_build_object('result', 'not_ready'); END IF;
  SELECT id, user_id, order_no INTO o FROM public.orders WHERE id = p_order_id;
  INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
  VALUES ('order_pickup', o.user_id, p->>'title', p->>'body', jsonb_build_object('type', 'order', 'orderNo', o.order_no), 'order-pickup:' || o.id)
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'queued' ELSE 'already' END);
END
$$;

-- ---------------------------------------------------------------- push: the sender (service role only)

CREATE OR REPLACE FUNCTION public.reading_sender_check(p_secret text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, private
AS $$
  SELECT EXISTS (SELECT 1 FROM private.push_config c WHERE c.secret = p_secret)
$$;

-- takes queued messages and returns one entry per phone that should get each of them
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
      AND CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true) ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

-- p_tickets: [{ticketId, token}] accepted by Expo; p_bad_tokens: phones Expo no longer knows; p_failed: ids to try again
CREATE OR REPLACE FUNCTION public.reading_sender_finish(p_ids bigint[], p_tickets jsonb, p_bad_tokens text[], p_failed bigint[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.push_tickets (ticket_id, token)
  SELECT x->>'ticketId', x->>'token' FROM jsonb_array_elements(coalesce(p_tickets, '[]'::jsonb)) AS x
  WHERE x->>'ticketId' IS NOT NULL AND x->>'token' IS NOT NULL ON CONFLICT DO NOTHING;
  DELETE FROM public.push_tokens WHERE token = ANY (coalesce(p_bad_tokens, '{}'::text[]));
  UPDATE public.push_outbox SET status = 'sent', done_at = now()
   WHERE id = ANY (coalesce(p_ids, '{}'::bigint[])) AND NOT id = ANY (coalesce(p_failed, '{}'::bigint[])) AND status = 'sending';
  UPDATE public.push_outbox SET status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'queued' END, done_at = CASE WHEN attempts >= 2 THEN now() END
   WHERE id = ANY (coalesce(p_failed, '{}'::bigint[])) AND status = 'sending';
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- tickets old enough for Expo to have a receipt
CREATE OR REPLACE FUNCTION public.reading_sender_receipts()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('ticketId', x.ticket_id, 'token', x.token)), '[]'::jsonb)
  FROM (SELECT ticket_id, token FROM public.push_tickets WHERE created_at < now() - interval '15 minutes' ORDER BY created_at LIMIT 300) x
$$;

CREATE OR REPLACE FUNCTION public.reading_sender_receipts_done(p_ticket_ids text[], p_bad_tokens text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.push_tickets WHERE ticket_id = ANY (coalesce(p_ticket_ids, '{}'::text[])) OR created_at < now() - interval '2 days';
  DELETE FROM public.push_tokens WHERE token = ANY (coalesce(p_bad_tokens, '{}'::text[]));
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- run every minute: wakes the sender only when there is something to do
CREATE OR REPLACE FUNCTION private.reading_push_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c private.push_config;
BEGIN
  DELETE FROM public.push_outbox WHERE status IN ('sent', 'skipped', 'failed') AND done_at < now() - interval '30 days' AND kind <> 'new_book';
  DELETE FROM public.reading_comment_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes') THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_comments_list', 'reading_comment_add', 'reading_comment_delete', 'reading_comment_report',
        'reading_comment_block', 'reading_my_blocks', 'reading_unblock', 'reading_like_set', 'reading_profile_get', 'reading_rules_accept',
        'reading_profile_save', 'reading_privacy_set', 'reading_book_state', 'reading_bookmark_set', 'reading_progress_save', 'reading_my_page',
        'reading_daily_quote', 'reading_push_register', 'reading_push_unregister', 'reading_push_settings_get', 'reading_push_settings_set',
        'reading_admin_community_counts', 'reading_admin_reports', 'reading_admin_resolve_report', 'reading_admin_bans', 'reading_admin_unban',
        'reading_admin_words', 'reading_admin_word_add', 'reading_admin_word_delete', 'reading_admin_quotes', 'reading_admin_quote_save',
        'reading_admin_quote_delete', 'reading_admin_new_book_preview', 'reading_admin_new_book_send', 'reading_admin_pickup_preview',
        'reading_admin_pickup_send', 'reading_sender_check', 'reading_sender_claim', 'reading_sender_finish', 'reading_sender_receipts',
        'reading_sender_receipts_done']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_member', 'reading_norm', 'reading_has_bad_word', 'reading_edition_public',
        'reading_name', 'reading_suggested_name', 'reading_profile_json', 'reading_check_name', 'reading_push_settings_json',
        'reading_push_order_shipped', 'reading_push_tick']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname LIKE 'reading\_sender\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname IN ('reading_comments_list', 'reading_daily_quote') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- the basic word list (only when the list is empty)

INSERT INTO public.reading_bad_words (word)
SELECT w FROM unnest(ARRAY[
  'fuck*', 'fucking', 'motherfuck*', 'shit', 'shitty', 'bullshit', 'bitch*', 'asshole*', 'ass', 'bastard', 'cunt*', 'dick', 'dickhead',
  'pussy', 'whore*', 'slut*', 'nigger*', 'faggot*', 'retard',
  'amk', 'aq', 'amina', 'amına', 'amcik*', 'amcık*', 'orospu*', 'piç', 'siktir*', 'sik', 'sikeyim*', 'sikerim*', 'sikik*', 'yarak*', 'yarrak*',
  'göt', 'götveren*', 'ibne*', 'kahpe*', 'pezevenk*', 'gavat*', 'kaltak*', 'şerefsiz*', 'serefsiz*'
]) AS w
WHERE NOT EXISTS (SELECT 1 FROM public.reading_bad_words)
ON CONFLICT (word) DO NOTHING;

-- ---------------------------------------------------------------- scheduling (skipped where the extensions do not exist)

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_net;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('reading-push-tick', '* * * * *', 'SELECT private.reading_push_tick()');
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
