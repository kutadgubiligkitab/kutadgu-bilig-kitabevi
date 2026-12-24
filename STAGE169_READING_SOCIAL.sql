-- Stage 169: the reading section's forum, member pages, follow and block, author pages and notification list.
--
-- New tables and functions, plus additions to Stage 168 objects (new columns, a longer bio limit, two more message kinds,
-- and newer versions of some of its functions). Books, prices, stock, orders, payments, accounts, reviews, the reading
-- library and the catalog's author records are only read, never changed: author pages and merging are a layer of their own.
--
-- Every new table has row level security and no policy: the app and the admin reach them only through the functions below.
-- Safe to run again. Rollback: STAGE169_READING_SOCIAL_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_member_profiles') IS NULL THEN RAISE EXCEPTION 'Stage 169 requires Stage 168'; END IF;
  IF to_regclass('public.catalog_identities') IS NULL OR to_regclass('public.book_credits') IS NULL THEN
    RAISE EXCEPTION 'Stage 169 requires the catalog author records';
  END IF;
END
$$;

-- ---------------------------------------------------------------- additions to Stage 168 tables

-- member_key names a member to other people; the account id never leaves the database
ALTER TABLE public.reading_member_profiles ADD COLUMN IF NOT EXISTS member_key uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.reading_member_profiles ADD COLUMN IF NOT EXISTS photo_path text;
-- who may see «ئوقۇۋاتقانلىرى» and «ياقتۇرغانلىرى»; empty means what the Stage 168 switch (hide_reading) says
ALTER TABLE public.reading_member_profiles ADD COLUMN IF NOT EXISTS list_visibility text
  CHECK (list_visibility IN ('everyone', 'followers', 'me'));
CREATE UNIQUE INDEX IF NOT EXISTS reading_member_profiles_key_idx ON public.reading_member_profiles (member_key);
ALTER TABLE public.reading_member_profiles DROP CONSTRAINT IF EXISTS reading_member_profiles_bio_check;
ALTER TABLE public.reading_member_profiles ADD CONSTRAINT reading_member_profiles_bio_check CHECK (char_length(bio) <= 160);

ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS post_reply boolean NOT NULL DEFAULT true;
ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS follow_post boolean NOT NULL DEFAULT true;
ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS new_follower boolean NOT NULL DEFAULT true;
ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS author_book boolean NOT NULL DEFAULT true;

-- who caused a message, so that a block also stops what is already waiting to be sent
ALTER TABLE public.push_outbox ADD COLUMN IF NOT EXISTS actor_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book'));

-- ---------------------------------------------------------------- new tables

CREATE TABLE IF NOT EXISTS public.reading_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  topic text NOT NULL CHECK (topic IN ('books', 'history', 'language', 'other')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  edition_key text,
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'removed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz
);
CREATE INDEX IF NOT EXISTS reading_posts_new_idx ON public.reading_posts (created_at DESC) WHERE status = 'visible';
CREATE INDEX IF NOT EXISTS reading_posts_user_idx ON public.reading_posts (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reading_post_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.reading_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- the reply being answered; not a foreign key, so that a deleted one can still be shown as deleted
  reply_to_id uuid,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'removed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz
);
CREATE INDEX IF NOT EXISTS reading_post_replies_post_idx ON public.reading_post_replies (post_id, created_at);
CREATE INDEX IF NOT EXISTS reading_post_replies_user_idx ON public.reading_post_replies (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reading_follows (
  follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  followed_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, followed_id),
  CHECK (follower_id <> followed_id)
);
CREATE INDEX IF NOT EXISTS reading_follows_followed_idx ON public.reading_follows (followed_id);

-- reports of forum posts, replies and members (book comment reports stay in reading_comment_reports)
CREATE TABLE IF NOT EXISTS public.reading_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_type text NOT NULL CHECK (target_type IN ('post', 'reply', 'member')),
  target_id uuid NOT NULL,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  snapshot text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'removed', 'banned', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reading_reports_status_idx ON public.reading_reports (status, created_at DESC);

-- what the shop adds to a catalog author: biography and photo
CREATE TABLE IF NOT EXISTS public.reading_author_profiles (
  identity_id uuid PRIMARY KEY,
  bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 2000),
  photo_path text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- two spellings of one author: identity_id is shown as part of into_id. The catalog itself is not touched.
CREATE TABLE IF NOT EXISTS public.reading_author_merges (
  identity_id uuid PRIMARY KEY,
  into_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK (identity_id <> into_id)
);

CREATE TABLE IF NOT EXISTS public.reading_author_follows (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  author_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, author_id)
);
CREATE INDEX IF NOT EXISTS reading_author_follows_author_idx ON public.reading_author_follows (author_id);

-- free books whose authors' followers have already been told
CREATE TABLE IF NOT EXISTS public.reading_author_announced (
  edition_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- the list behind the bell
CREATE TABLE IF NOT EXISTS public.reading_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book')),
  title text NOT NULL,
  body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS reading_notices_user_idx ON public.reading_notices (user_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_posts', 'reading_post_replies', 'reading_follows', 'reading_reports', 'reading_author_profiles',
    'reading_author_merges', 'reading_author_follows', 'reading_author_announced', 'reading_notices'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;

-- the free books that are already out are not news
INSERT INTO public.reading_author_announced (edition_key)
SELECT e.edition_key FROM public.reading_editions e WHERE e.status = 'published' AND e.audience = 'public'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- helpers

CREATE OR REPLACE FUNCTION private.reading_blocked(p_a uuid, p_b uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_blocks b
    WHERE (b.blocker_id = p_a AND b.blocked_user_id = p_b) OR (b.blocker_id = p_b AND b.blocked_user_id = p_a))
$$;

-- everyone this person must not see and must not be seen by
CREATE OR REPLACE FUNCTION private.reading_hidden(p_user uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT b.blocked_user_id FROM public.reading_blocks b WHERE b.blocker_id = p_user
  UNION SELECT b.blocker_id FROM public.reading_blocks b WHERE b.blocked_user_id = p_user
$$;

CREATE OR REPLACE FUNCTION private.reading_has_link(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT regexp_replace(lower(coalesce(p, '')), U&'[\00AD\200B-\200F\2060\FEFF]', '', 'g')
    ~ '(https?\s*:\s*//|www\.|t\.me/|[a-z0-9][a-z0-9-]*\.(com|net|org|info|biz|io|me|ru|cn|tr|co|xyz|app|dev|link|ly|shop|site|online|top|tk|uk|de|us|gg|tv|cc|edu|gov|uz|kz|ai)([^a-z0-9]|$))'
$$;

-- trimmed text of a post or reply that passed the length, link and word rules
CREATE OR REPLACE FUNCTION private.reading_clean_text(p text, p_max integer)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE v text := btrim(coalesce(p, ''), E' \t\r\n');
BEGIN
  IF char_length(v) < 1 OR char_length(v) > p_max THEN RAISE EXCEPTION 'Text is empty or too long' USING errcode = '22023'; END IF;
  IF private.reading_has_link(v) THEN RAISE EXCEPTION 'Links are not allowed' USING errcode = 'P0606'; END IF;
  IF private.reading_has_bad_word(v) THEN RAISE EXCEPTION 'Text has a blocked word' USING errcode = 'P0603'; END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION private.reading_may_post(p_user uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = p_user AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = p_user) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
END
$$;

-- what others see of a member
CREATE OR REPLACE FUNCTION private.reading_person(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('key', m.member_key, 'name', coalesce(m.display_name, 'ئەزا'), 'photo', m.photo_path)
  FROM (SELECT 1) one LEFT JOIN public.reading_member_profiles m ON m.user_id = p_user
$$;

CREATE OR REPLACE FUNCTION private.reading_member_of(p_key uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT m.user_id FROM public.reading_member_profiles m WHERE m.member_key = p_key AND m.display_name IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION private.reading_visibility(p_user uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT coalesce(m.list_visibility, CASE WHEN m.hide_reading THEN 'me' ELSE 'everyone' END)
    FROM public.reading_member_profiles m WHERE m.user_id = p_user), 'everyone')
$$;

CREATE OR REPLACE FUNCTION private.reading_book_card(p_edition_key text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('editionId', e.edition_key, 'title', public._reading_meta(e)->>'title', 'cover', public._reading_meta(e)->>'cover')
  FROM public.reading_editions e
  WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public' AND public._reading_meta(e)->>'title' IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION private.reading_post_json(p public.reading_posts, p_viewer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('id', p.id, 'author', private.reading_person(p.user_id), 'topic', p.topic, 'title', p.title, 'body', p.body,
    'book', private.reading_book_card(p.edition_key), 'createdAt', p.created_at, 'edited', p.edited_at IS NOT NULL,
    'mine', coalesce(p.user_id = p_viewer, false),
    'editable', coalesce(p.user_id = p_viewer AND p.created_at > clock_timestamp() - interval '15 minutes', false),
    'replyCount', (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = p.id AND r.status = 'visible'
                   AND r.user_id NOT IN (SELECT private.reading_hidden(p_viewer))))
$$;

-- puts one notification into the list behind the bell and, when a phone is known, into the send queue
CREATE OR REPLACE FUNCTION private.reading_notify(p_user uuid, p_actor uuid, p_kind text, p_title text, p_body text, p_data jsonb, p_dedupe text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_user IS NULL OR p_user = p_actor OR (p_actor IS NOT NULL AND private.reading_blocked(p_user, p_actor)) THEN RETURN; END IF;
  IF NOT coalesce((SELECT CASE p_kind WHEN 'reply' THEN s.reply WHEN 'post_reply' THEN s.post_reply WHEN 'follow_post' THEN s.follow_post
                     WHEN 'follow' THEN s.new_follower ELSE s.author_book END
                   FROM public.push_settings s WHERE s.user_id = p_user), true) THEN RETURN; END IF;
  INSERT INTO public.reading_notices (user_id, actor_id, kind, title, body, data, dedupe_key)
  VALUES (p_user, p_actor, p_kind, p_title, p_body, p_data, p_dedupe) ON CONFLICT (dedupe_key) DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = p_user) THEN
    INSERT INTO public.push_outbox (kind, user_id, actor_id, title, body, data, dedupe_key)
    VALUES (p_kind, p_user, p_actor, p_title, p_body, p_data, p_dedupe) ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
END
$$;

-- ---------------------------------------------------------------- book comments (newer versions of Stage 168 functions)

CREATE OR REPLACE FUNCTION public.reading_comments_list(p_edition_key text, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50); v_items jsonb; v_count integer;
BEGIN
  IF NOT private.reading_edition_public(p_edition_key) THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false); END IF;
  WITH hidden AS (SELECT private.reading_hidden(v_uid) AS id),
  page AS (
    SELECT c.* FROM public.reading_comments c
    WHERE c.edition_key = p_edition_key AND c.parent_id IS NULL AND c.status = 'visible'
      AND (p_before IS NULL OR c.created_at < p_before) AND c.user_id NOT IN (SELECT id FROM hidden)
    ORDER BY c.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', private.reading_name(p.user_id), 'person', private.reading_person(p.user_id), 'body', p.body, 'createdAt', p.created_at,
      'mine', coalesce(p.user_id = v_uid, false),
      'replies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', private.reading_name(r.user_id), 'person', private.reading_person(r.user_id),
                    'body', r.body, 'createdAt', r.created_at, 'mine', coalesce(r.user_id = v_uid, false)) ORDER BY r.created_at)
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
  PERFORM private.reading_may_post(v_uid);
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
    IF NOT FOUND OR private.reading_blocked(v_uid, v_target.user_id) THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
    -- replies are one level deep: a reply to a reply sits under the same comment
    v_parent := coalesce(v_target.parent_id, v_target.id);
  END IF;
  INSERT INTO public.reading_comments (edition_key, user_id, parent_id, body) VALUES (p_edition_key, v_uid, v_parent, v_body) RETURNING id INTO v_id;
  IF v_target.id IS NOT NULL THEN
    PERFORM private.reading_notify(v_target.user_id, v_uid, 'reply', 'ئىنكاسىڭىزغا جاۋاب كەلدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'reply', 'editionId', p_edition_key, 'commentId', v_id), 'reply:' || v_id);
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

-- blocking works both ways and ends following in both directions
CREATE OR REPLACE FUNCTION private.reading_block(p_blocker uuid, p_blocked uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_new boolean;
BEGIN
  IF p_blocker = p_blocked THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  IF (SELECT count(*) FROM public.reading_blocks b WHERE b.blocker_id = p_blocker) >= 200 THEN RAISE EXCEPTION 'Block limit' USING errcode = 'P0605'; END IF;
  INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (p_blocker, p_blocked, private.reading_name(p_blocked))
  ON CONFLICT (blocker_id, blocked_user_id) DO NOTHING;
  v_new := FOUND;
  DELETE FROM public.reading_follows f
   WHERE (f.follower_id = p_blocker AND f.followed_id = p_blocked) OR (f.follower_id = p_blocked AND f.followed_id = p_blocker);
  RETURN v_new;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_comment_block(p_comment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); c public.reading_comments;
BEGIN
  PERFORM pg_advisory_xact_lock(88170, hashtext(v_uid::text));
  SELECT * INTO c FROM public.reading_comments x WHERE x.id = p_comment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING errcode = 'P0002'; END IF;
  IF private.reading_block(v_uid, c.user_id)
     AND NOT EXISTS (SELECT 1 FROM public.reading_comment_reports r WHERE r.reporter_id = v_uid AND r.comment_id = c.id) THEN
    INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_id, author_name, edition_key, snapshot, reason)
    VALUES (v_uid, c.id, c.user_id, private.reading_name(c.user_id), c.edition_key, c.body, 'blocked');
  END IF;
  RETURN jsonb_build_object('result', 'blocked');
END
$$;

-- ---------------------------------------------------------------- forum

CREATE OR REPLACE FUNCTION public.reading_posts_list(p_topic text DEFAULT NULL, p_following boolean DEFAULT false, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30); v_items jsonb; v_count integer;
BEGIN
  WITH page AS (
    SELECT p.* FROM public.reading_posts p
    WHERE p.status = 'visible' AND (p_topic IS NULL OR p.topic = p_topic) AND (p_before IS NULL OR p.created_at < p_before)
      AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))
      AND (NOT coalesce(p_following, false) OR EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = p.user_id))
    ORDER BY p.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(private.reading_post_json(page::public.reading_posts, v_uid) ORDER BY page.created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

-- one post with its replies, oldest first. A reply to a reply carries a short quote of what it answers.
CREATE OR REPLACE FUNCTION public.reading_post_get(p_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); p public.reading_posts; v_replies jsonb;
BEGIN
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible';
  IF NOT FOUND OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, p.user_id)) THEN RETURN jsonb_build_object('found', false); END IF;
  WITH hidden AS (SELECT private.reading_hidden(v_uid) AS id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'author', private.reading_person(r.user_id), 'body', r.body, 'createdAt', r.created_at,
      'edited', r.edited_at IS NOT NULL, 'mine', coalesce(r.user_id = v_uid, false),
      'editable', coalesce(r.user_id = v_uid AND r.created_at > clock_timestamp() - interval '15 minutes', false),
      'quote', CASE WHEN r.reply_to_id IS NULL THEN NULL ELSE coalesce(
          (SELECT jsonb_build_object('id', q.id, 'name', private.reading_name(q.user_id), 'text', left(regexp_replace(q.body, '\s+', ' ', 'g'), 80))
             FROM public.reading_post_replies q WHERE q.id = r.reply_to_id AND q.status = 'visible' AND q.user_id NOT IN (SELECT id FROM hidden)),
          jsonb_build_object('id', r.reply_to_id, 'deleted', true)) END
    ) ORDER BY r.created_at), '[]'::jsonb)
  INTO v_replies
  FROM (SELECT * FROM public.reading_post_replies x WHERE x.post_id = p.id AND x.status = 'visible' AND x.user_id NOT IN (SELECT id FROM hidden)
        ORDER BY x.created_at LIMIT 1000) r;
  RETURN jsonb_build_object('found', true, 'post', private.reading_post_json(p, v_uid), 'replies', v_replies);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text, p_title text, p_body text, p_edition_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_title text; v_body text; v_id uuid; f record;
BEGIN
  PERFORM pg_advisory_xact_lock(88172, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  IF p_topic IS NULL OR p_topic NOT IN ('books', 'history', 'language', 'other') THEN RAISE EXCEPTION 'Invalid topic' USING errcode = '22023'; END IF;
  v_title := private.reading_clean_text(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'), 100);
  v_body := private.reading_clean_text(p_body, 2000);
  IF p_edition_key IS NOT NULL AND NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '30 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key) VALUES (v_uid, p_topic, v_title, v_body, p_edition_key) RETURNING id INTO v_id;
  FOR f IN SELECT follower_id FROM public.reading_follows WHERE followed_id = v_uid LOOP
    PERFORM private.reading_notify(f.follower_id, v_uid, 'follow_post', 'ئەگەشكەن كىشىڭىز يازدى',
      private.reading_name(v_uid) || ': ' || left(v_title, 80), jsonb_build_object('type', 'post', 'postId', v_id),
      'follow-post:' || v_id || ':' || f.follower_id);
  END LOOP;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text, p_title text, p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; v_title text; v_body text;
BEGIN
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.user_id = v_uid AND x.status = 'visible' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p.created_at <= clock_timestamp() - interval '15 minutes' THEN RAISE EXCEPTION 'Too late to edit' USING errcode = 'P0607'; END IF;
  IF p_topic IS NULL OR p_topic NOT IN ('books', 'history', 'language', 'other') THEN RAISE EXCEPTION 'Invalid topic' USING errcode = '22023'; END IF;
  v_title := private.reading_clean_text(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'), 100);
  v_body := private.reading_clean_text(p_body, 2000);
  UPDATE public.reading_posts SET topic = p_topic, title = v_title, body = v_body, edited_at = clock_timestamp() WHERE id = p.id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_delete(p_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_posts p WHERE p.id = p_post_id AND p.user_id = v_uid;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'deleted' ELSE 'not_found' END);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_reply_add(p_post_id uuid, p_body text, p_reply_to uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; t public.reading_post_replies; v_body text; v_id uuid; v_short text; v_data jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(88173, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible';
  IF NOT FOUND OR private.reading_blocked(v_uid, p.user_id) THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p_reply_to IS NOT NULL THEN
    SELECT * INTO t FROM public.reading_post_replies x WHERE x.id = p_reply_to AND x.post_id = p.id AND x.status = 'visible';
    IF NOT FOUND OR private.reading_blocked(v_uid, t.user_id) THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  END IF;
  v_body := private.reading_clean_text(p_body, 2000);
  IF EXISTS (SELECT 1 FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '10 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 200 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_post_replies (post_id, user_id, reply_to_id, body) VALUES (p.id, v_uid, p_reply_to, v_body) RETURNING id INTO v_id;
  v_short := private.reading_name(v_uid) || ': ' || left(regexp_replace(v_body, '\s+', ' ', 'g'), 80);
  v_data := jsonb_build_object('type', 'post', 'postId', p.id, 'replyId', v_id);
  IF t.id IS NOT NULL THEN
    PERFORM private.reading_notify(t.user_id, v_uid, 'post_reply', 'ئىنكاسىڭىزغا جاۋاب كەلدى', v_short, v_data, 'post-reply:' || v_id || ':' || t.user_id);
  END IF;
  -- the writer of the post is told too, once
  IF t.id IS NULL OR t.user_id <> p.user_id THEN
    PERFORM private.reading_notify(p.user_id, v_uid, 'post_reply', 'يازمىڭىزغا جاۋاب كەلدى', v_short, v_data, 'post-reply:' || v_id || ':' || p.user_id);
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_reply_edit(p_reply_id uuid, p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); r public.reading_post_replies; v_body text;
BEGIN
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO r FROM public.reading_post_replies x WHERE x.id = p_reply_id AND x.user_id = v_uid AND x.status = 'visible' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  IF r.created_at <= clock_timestamp() - interval '15 minutes' THEN RAISE EXCEPTION 'Too late to edit' USING errcode = 'P0607'; END IF;
  v_body := private.reading_clean_text(p_body, 2000);
  UPDATE public.reading_post_replies SET body = v_body, edited_at = clock_timestamp() WHERE id = r.id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_reply_delete(p_reply_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_post_replies r WHERE r.id = p_reply_id AND r.user_id = v_uid;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'deleted' ELSE 'not_found' END);
END
$$;

-- ---------------------------------------------------------------- report, block, follow

CREATE OR REPLACE FUNCTION private.reading_report_add(p_reporter uuid, p_type text, p_target uuid, p_author uuid, p_snapshot text, p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.reporter_id = p_reporter AND r.target_type = p_type AND r.target_id = p_target
             AND r.status = 'open') THEN RETURN false; END IF;
  IF (SELECT count(*) FROM public.reading_reports r WHERE r.reporter_id = p_reporter AND r.created_at > now() - interval '24 hours') >= 30 THEN
    RAISE EXCEPTION 'Daily report limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_reports (reporter_id, target_type, target_id, author_id, author_name, snapshot, reason)
  VALUES (p_reporter, p_type, p_target, p_author, private.reading_name(p_author), p_snapshot, p_reason);
  RETURN true;
END
$$;

-- p_target is a post id, a reply id or a member key
CREATE OR REPLACE FUNCTION public.reading_report(p_type text, p_target uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_author uuid; v_text text; v_target uuid := p_target;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other') THEN
    RAISE EXCEPTION 'Invalid report reason' USING errcode = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(88169, hashtext(v_uid::text));
  IF p_type = 'post' THEN
    SELECT user_id, title || E'\n' || body INTO v_author, v_text FROM public.reading_posts WHERE id = p_target AND status = 'visible';
  ELSIF p_type = 'reply' THEN
    SELECT user_id, body INTO v_author, v_text FROM public.reading_post_replies WHERE id = p_target AND status = 'visible';
  ELSIF p_type = 'member' THEN
    SELECT m.user_id, coalesce(m.display_name, '') || E'\n' || m.bio INTO v_author, v_text FROM public.reading_member_profiles m WHERE m.member_key = p_target;
  ELSE
    RAISE EXCEPTION 'Invalid target' USING errcode = '22023';
  END IF;
  IF v_author IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF v_author = v_uid THEN RAISE EXCEPTION 'Own content' USING errcode = 'P0611'; END IF;
  -- a member report is about the person, so it is filed under the account
  IF p_type = 'member' THEN v_target := v_author; END IF;
  RETURN jsonb_build_object('result', CASE WHEN private.reading_report_add(v_uid, p_type, v_target, v_author, v_text, p_reason) THEN 'created' ELSE 'duplicate' END);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_block_member(p_member_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_other uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(88170, hashtext(v_uid::text));
  SELECT m.user_id INTO v_other FROM public.reading_member_profiles m WHERE m.member_key = p_member_key;
  IF v_other IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF private.reading_block(v_uid, v_other) THEN
    -- the shop hears about it, as with a blocked comment writer
    PERFORM private.reading_report_add(v_uid, 'member', v_other, v_other,
      (SELECT coalesce(m.display_name, '') || E'\n' || m.bio FROM public.reading_member_profiles m WHERE m.user_id = v_other), 'blocked');
  END IF;
  RETURN jsonb_build_object('result', 'blocked');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_follow_set(p_member_key uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_other uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(88174, hashtext(v_uid::text));
  v_other := private.reading_member_of(p_member_key);
  IF coalesce(p_on, false) THEN
    IF v_other IS NULL OR v_other = v_uid OR private.reading_blocked(v_uid, v_other) THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
    -- a follower has a name, so the person followed can see who it is
    IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = v_uid AND m.display_name IS NOT NULL) THEN
      RAISE EXCEPTION 'Choose a name first' USING errcode = 'P0601';
    END IF;
    IF (SELECT count(*) FROM public.reading_follows f WHERE f.follower_id = v_uid) >= 2000 THEN RAISE EXCEPTION 'Follow limit' USING errcode = 'P0605'; END IF;
    INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (v_uid, v_other) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM private.reading_notify(v_other, v_uid, 'follow', 'يېڭى ئەگەشكۈچى', private.reading_name(v_uid) || ' سىزگە ئەگەشتى',
        jsonb_build_object('type', 'member', 'memberKey', (SELECT member_key FROM public.reading_member_profiles WHERE user_id = v_uid)),
        'follow:' || v_uid || ':' || v_other);
    END IF;
  ELSE
    DELETE FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = v_other;
  END IF;
  RETURN jsonb_build_object('following', coalesce(p_on, false));
END
$$;

-- «ئەگەشكەنلىرىم» and «ماڭا ئەگەشكەنلەر»: names only
CREATE OR REPLACE FUNCTION public.reading_my_following()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object(
    'members', coalesce((SELECT jsonb_agg(private.reading_person(f.followed_id) ORDER BY f.created_at DESC)
      FROM public.reading_follows f WHERE f.follower_id = v_uid), '[]'::jsonb),
    'authors', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'name', i.display_name, 'photo', a.photo_path) ORDER BY f.created_at DESC)
      FROM public.reading_author_follows f
      JOIN public.catalog_identities i ON i.id = f.author_id
      LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id
      WHERE f.user_id = v_uid), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_my_followers()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(private.reading_person(f.follower_id) ORDER BY f.created_at DESC)
    FROM public.reading_follows f
    JOIN public.reading_member_profiles m ON m.user_id = f.follower_id AND m.display_name IS NOT NULL
    WHERE f.followed_id = v_uid), '[]'::jsonb);
END
$$;

-- ---------------------------------------------------------------- member pages and profile

CREATE OR REPLACE FUNCTION public.reading_member_page(p_member_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_owner uuid := private.reading_member_of(p_member_key); m public.reading_member_profiles; v_vis text; v_see boolean; v_following boolean;
BEGIN
  IF v_owner IS NULL OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, v_owner)) THEN RETURN jsonb_build_object('found', false); END IF;
  SELECT * INTO m FROM public.reading_member_profiles x WHERE x.user_id = v_owner;
  v_vis := private.reading_visibility(v_owner);
  v_following := EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = v_owner);
  v_see := coalesce(v_uid = v_owner, false) OR v_vis = 'everyone' OR (v_vis = 'followers' AND v_following);
  RETURN jsonb_build_object('found', true, 'person', private.reading_person(v_owner), 'bio', m.bio,
    'mine', coalesce(v_uid = v_owner, false), 'following', v_following, 'listsVisible', v_see,
    'reading', CASE WHEN v_see THEN coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(p.edition_key) AS card FROM public.reading_member_progress p
        WHERE p.user_id = v_owner AND p.finished_at IS NULL ORDER BY p.updated_at DESC LIMIT 50) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END,
    'liked', CASE WHEN v_see THEN coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(l.edition_key) AS card FROM public.reading_likes l
        WHERE l.user_id = v_owner ORDER BY l.created_at DESC LIMIT 100) x WHERE x.card IS NOT NULL), '[]'::jsonb) ELSE '[]'::jsonb END);
END
$$;

-- forum posts are always public
CREATE OR REPLACE FUNCTION public.reading_member_posts(p_member_key uuid, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_owner uuid := private.reading_member_of(p_member_key);
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30); v_items jsonb; v_count integer;
BEGIN
  IF v_owner IS NULL OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, v_owner)) THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false);
  END IF;
  WITH page AS (
    SELECT p.* FROM public.reading_posts p
    WHERE p.user_id = v_owner AND p.status = 'visible' AND (p_before IS NULL OR p.created_at < p_before)
    ORDER BY p.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(private.reading_post_json(page::public.reading_posts, v_uid) ORDER BY page.created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

CREATE OR REPLACE FUNCTION private.reading_profile_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('displayName', coalesce(m.display_name, ''), 'bio', coalesce(m.bio, ''), 'hideReading', coalesce(m.hide_reading, false),
    'rulesAccepted', m.rules_accepted_at IS NOT NULL, 'suggestedName', private.reading_suggested_name(p_user),
    'memberKey', m.member_key, 'photo', m.photo_path, 'visibility', private.reading_visibility(p_user))
  FROM (SELECT 1) one LEFT JOIN public.reading_member_profiles m ON m.user_id = p_user
$$;

CREATE OR REPLACE FUNCTION private.reading_check_name(p_name text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $$
DECLARE v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v) < 2 OR char_length(v) > 40 OR position('@' IN v) > 0 THEN RAISE EXCEPTION 'Invalid name' USING errcode = '22023'; END IF;
  IF private.reading_has_link(v) THEN RAISE EXCEPTION 'Links are not allowed' USING errcode = 'P0606'; END IF;
  IF private.reading_has_bad_word(v) THEN RAISE EXCEPTION 'Name has a blocked word' USING errcode = 'P0603'; END IF;
  RETURN v;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_profile_save(p_display_name text, p_bio text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name);
  v_bio text := btrim(regexp_replace(coalesce(p_bio, ''), '\s+', ' ', 'g'));
BEGIN
  IF char_length(v_bio) > 160 THEN RAISE EXCEPTION 'Bio is too long' USING errcode = '22023'; END IF;
  IF private.reading_has_link(v_bio) THEN RAISE EXCEPTION 'Links are not allowed' USING errcode = 'P0606'; END IF;
  IF private.reading_has_bad_word(v_bio) THEN RAISE EXCEPTION 'Bio has a blocked word' USING errcode = 'P0603'; END IF;
  INSERT INTO public.reading_member_profiles (user_id, display_name, bio) VALUES (v_uid, v_name, v_bio)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, bio = excluded.bio, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

-- the Stage 168 switch, still used by the installed app
CREATE OR REPLACE FUNCTION public.reading_privacy_set(p_hide boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  INSERT INTO public.reading_member_profiles (user_id, hide_reading, list_visibility)
  VALUES (v_uid, coalesce(p_hide, false), CASE WHEN p_hide THEN 'me' ELSE 'everyone' END)
  ON CONFLICT (user_id) DO UPDATE SET hide_reading = excluded.hide_reading, list_visibility = excluded.list_visibility, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_visibility_set(p_value text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF p_value IS NULL OR p_value NOT IN ('everyone', 'followers', 'me') THEN RAISE EXCEPTION 'Invalid value' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_member_profiles (user_id, hide_reading, list_visibility) VALUES (v_uid, p_value <> 'everyone', p_value)
  ON CONFLICT (user_id) DO UPDATE SET hide_reading = excluded.hide_reading, list_visibility = excluded.list_visibility, updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$$;

-- ---------------------------------------------------------------- profile photos

-- the folder a member may upload into (their member key, never the account id)
CREATE OR REPLACE FUNCTION public.reading_my_member_key()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT m.member_key FROM public.reading_member_profiles m WHERE m.user_id = auth.uid()
$$;

-- may this signed-in member put one more file at this path?
CREATE OR REPLACE FUNCTION public.reading_avatar_upload_ok(p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_key uuid := public.reading_my_member_key();
BEGIN
  IF v_key IS NULL OR p_name !~ ('^' || v_key::text || '/[A-Za-z0-9-]{8,60}\.jpg$') THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = auth.uid()) THEN RETURN false; END IF;
  RETURN (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'reading-avatars' AND o.name LIKE v_key::text || '/%') < 10;
END
$$;

-- p_path names an uploaded file, or is empty to remove the photo
CREATE OR REPLACE FUNCTION public.reading_photo_set(p_path text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_key uuid := public.reading_my_member_key(); v_path text := nullif(btrim(coalesce(p_path, '')), '');
BEGIN
  IF v_key IS NULL THEN RAISE EXCEPTION 'Save your name first' USING errcode = 'P0601'; END IF;
  IF v_path IS NOT NULL THEN
    PERFORM private.reading_may_post(v_uid);
    IF v_path NOT LIKE v_key::text || '/%'
       OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-avatars' AND o.name = v_path) THEN
      RAISE EXCEPTION 'Photo not found' USING errcode = 'P0002';
    END IF;
  END IF;
  UPDATE public.reading_member_profiles SET photo_path = v_path, updated_at = now() WHERE user_id = v_uid;
  RETURN private.reading_profile_json(v_uid);
END
$$;

-- uploaded files nothing points at any more: replaced or removed photos and those of deleted accounts
CREATE OR REPLACE FUNCTION private.reading_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-avatars' AND o.created_at < now() - interval '10 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.photo_path = o.name)
    AND NOT EXISTS (SELECT 1 FROM public.reading_author_profiles a WHERE a.photo_path = o.name)
  LIMIT 100
$$;

CREATE OR REPLACE FUNCTION public.reading_sender_orphans()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(n), '[]'::jsonb) FROM private.reading_orphan_files() AS n
$$;

-- ---------------------------------------------------------------- author pages

CREATE OR REPLACE FUNCTION private.reading_author_root(p_id uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT m.into_id FROM public.reading_author_merges m WHERE m.identity_id = p_id), p_id)
$$;

CREATE OR REPLACE FUNCTION private.reading_author_ids(p_root uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT p_root UNION SELECT m.identity_id FROM public.reading_author_merges m WHERE m.into_id = p_root
$$;

-- «نامەلۇم» (unknown) and «يېزىلمىغان» (not written) are in the catalog as author records but are nobody
CREATE OR REPLACE FUNCTION private.reading_author_placeholder(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT btrim(coalesce(p_name, '')) IN ('', 'نامەلۇم', 'يېزىلمىغان')
$$;

-- the authors of one free book, as catalog records
CREATE OR REPLACE FUNCTION private.reading_edition_authors(p_edition public.reading_editions)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT private.reading_author_root(x.id) FROM (
    SELECT c.identity_id AS id FROM public.book_credits c WHERE p_edition.kind = 'book' AND c.book_id = p_edition.book_id AND c.role = 'author'
    UNION ALL
    SELECT i.id FROM public.catalog_identities i WHERE p_edition.kind <> 'book' AND i.name_key = public.catalog_identity_key(p_edition.author)
  ) x
$$;

CREATE OR REPLACE FUNCTION public.reading_edition_authors(p_edition_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.display_name) ORDER BY i.display_name), '[]'::jsonb)
  FROM public.reading_editions e, LATERAL private.reading_edition_authors(e) a(id)
  JOIN public.catalog_identities i ON i.id = a.id
  WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public' AND NOT private.reading_author_placeholder(i.display_name)
$$;

CREATE OR REPLACE FUNCTION public.reading_author_page(p_author_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_root uuid := private.reading_author_root(p_author_id); v_name text; a public.reading_author_profiles;
BEGIN
  SELECT display_name INTO v_name FROM public.catalog_identities WHERE id = v_root;
  IF v_name IS NULL OR private.reading_author_placeholder(v_name) THEN RETURN jsonb_build_object('found', false); END IF;
  SELECT * INTO a FROM public.reading_author_profiles x WHERE x.identity_id = v_root;
  RETURN jsonb_build_object('found', true, 'id', v_root, 'name', v_name, 'bio', coalesce(a.bio, ''), 'photo', a.photo_path,
    'following', EXISTS (SELECT 1 FROM public.reading_author_follows f WHERE f.user_id = v_uid AND f.author_id = v_root),
    'free', coalesce((SELECT jsonb_agg(x.card) FROM (
        SELECT private.reading_book_card(e.edition_key) AS card FROM public.reading_editions e
        WHERE e.status = 'published' AND e.audience = 'public' AND EXISTS (SELECT 1 FROM private.reading_edition_authors(e) z(id) WHERE z.id = v_root)
        ORDER BY e.published_at DESC LIMIT 100) x WHERE x.card IS NOT NULL), '[]'::jsonb),
    'store', coalesce((SELECT jsonb_agg(x.item) FROM (
        SELECT jsonb_build_object('id', b.id, 'title', b.title, 'image', b.image_url) AS item FROM public.books b
        WHERE b.is_active AND b.submission_status = 'approved'
          AND EXISTS (SELECT 1 FROM public.book_credits c WHERE c.book_id = b.id AND c.role = 'author' AND c.identity_id IN (SELECT private.reading_author_ids(v_root)))
        ORDER BY b.title, b.id LIMIT 200) x), '[]'::jsonb));
END
$$;

-- for «ئىزدەش»: authors whose name (or a merged spelling) contains the words typed
CREATE OR REPLACE FUNCTION public.reading_authors_search(p_q text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH q AS (SELECT private.reading_norm(btrim(coalesce(p_q, ''))) AS s),
  hit AS (
    SELECT DISTINCT private.reading_author_root(i.id) AS id FROM public.catalog_identities i, q
    WHERE char_length(q.s) >= 2 AND position(q.s IN private.reading_norm(i.display_name)) > 0 AND NOT private.reading_author_placeholder(i.display_name)
      AND EXISTS (SELECT 1 FROM public.book_credits c WHERE c.identity_id = i.id AND c.role = 'author')
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.display_name, 'photo', x.photo_path) ORDER BY x.display_name), '[]'::jsonb)
  FROM (SELECT i.id, i.display_name, a.photo_path FROM hit JOIN public.catalog_identities i ON i.id = hit.id
        LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id ORDER BY i.display_name LIMIT 20) x
$$;

CREATE OR REPLACE FUNCTION public.reading_author_follow_set(p_author_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_root uuid := private.reading_author_root(p_author_id);
BEGIN
  IF coalesce(p_on, false) THEN
    IF NOT EXISTS (SELECT 1 FROM public.catalog_identities i WHERE i.id = v_root) THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
    IF (SELECT count(*) FROM public.reading_author_follows f WHERE f.user_id = v_uid) >= 500 THEN RAISE EXCEPTION 'Follow limit' USING errcode = 'P0605'; END IF;
    INSERT INTO public.reading_author_follows (user_id, author_id) VALUES (v_uid, v_root) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.reading_author_follows f WHERE f.user_id = v_uid AND f.author_id = v_root;
  END IF;
  RETURN jsonb_build_object('following', coalesce(p_on, false));
END
$$;

-- every author with the spellings merged into it, for the admin's list and duplicate finder
CREATE OR REPLACE FUNCTION public.reading_admin_authors()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(x.item ORDER BY x.name) FROM (
    SELECT i.display_name AS name, jsonb_build_object('id', i.id, 'name', i.display_name, 'bio', coalesce(a.bio, ''), 'photo', a.photo_path,
      'books', (SELECT count(DISTINCT c.book_id) FROM public.book_credits c WHERE c.role = 'author' AND c.identity_id IN (SELECT private.reading_author_ids(i.id))),
      'merged', coalesce((SELECT jsonb_agg(jsonb_build_object('id', j.id, 'name', j.display_name) ORDER BY j.display_name)
                 FROM public.reading_author_merges m JOIN public.catalog_identities j ON j.id = m.identity_id WHERE m.into_id = i.id), '[]'::jsonb)) AS item
    FROM public.catalog_identities i
    LEFT JOIN public.reading_author_profiles a ON a.identity_id = i.id
    WHERE NOT EXISTS (SELECT 1 FROM public.reading_author_merges m WHERE m.identity_id = i.id) AND NOT private.reading_author_placeholder(i.display_name)
      AND EXISTS (SELECT 1 FROM public.book_credits c WHERE c.role = 'author' AND c.identity_id IN (SELECT private.reading_author_ids(i.id)))
  ) x), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_author_save(p_author_id uuid, p_bio text, p_photo_path text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_bio text := btrim(coalesce(p_bio, '')); v_photo text := nullif(btrim(coalesce(p_photo_path, '')), '');
BEGIN
  PERFORM public._reading_require_admin();
  IF NOT EXISTS (SELECT 1 FROM public.catalog_identities i WHERE i.id = p_author_id) THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF char_length(v_bio) > 2000 OR (v_photo IS NOT NULL AND v_photo !~ '^authors/[A-Za-z0-9-]{8,60}\.jpg$') THEN
    RAISE EXCEPTION 'Invalid author details' USING errcode = '22023';
  END IF;
  INSERT INTO public.reading_author_profiles (identity_id, bio, photo_path) VALUES (p_author_id, v_bio, v_photo)
  ON CONFLICT (identity_id) DO UPDATE SET bio = excluded.bio, photo_path = excluded.photo_path, updated_at = now();
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the other spellings are shown as part of p_keep from now on; undone by reading_admin_author_unmerge
CREATE OR REPLACE FUNCTION public.reading_admin_author_merge(p_keep uuid, p_others uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); v_other uuid; v_done integer := 0;
BEGIN
  IF p_keep IS NULL OR coalesce(array_length(p_others, 1), 0) NOT BETWEEN 1 AND 20 OR p_keep = ANY (p_others) THEN
    RAISE EXCEPTION 'Invalid merge' USING errcode = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_author_merges m WHERE m.identity_id = p_keep) THEN RAISE EXCEPTION 'Already merged away' USING errcode = 'P0608'; END IF;
  FOREACH v_other IN ARRAY p_others LOOP
    IF NOT EXISTS (SELECT 1 FROM public.catalog_identities i WHERE i.id = v_other)
       OR NOT EXISTS (SELECT 1 FROM public.catalog_identities i WHERE i.id = p_keep) THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
    -- what was merged into the other spelling moves along with it
    UPDATE public.reading_author_merges SET into_id = p_keep WHERE into_id = v_other;
    INSERT INTO public.reading_author_merges (identity_id, into_id, created_by) VALUES (v_other, p_keep, v_admin)
    ON CONFLICT (identity_id) DO UPDATE SET into_id = excluded.into_id;
    INSERT INTO public.reading_author_follows (user_id, author_id) SELECT f.user_id, p_keep FROM public.reading_author_follows f WHERE f.author_id = v_other
    ON CONFLICT DO NOTHING;
    DELETE FROM public.reading_author_follows f WHERE f.author_id = v_other;
    v_done := v_done + 1;
  END LOOP;
  -- a biography or photo written for a merged spelling is kept when the main one has none
  INSERT INTO public.reading_author_profiles (identity_id, bio, photo_path)
  SELECT p_keep, a.bio, a.photo_path FROM public.reading_author_profiles a
  WHERE a.identity_id = ANY (p_others) AND (a.bio <> '' OR a.photo_path IS NOT NULL) ORDER BY a.updated_at DESC LIMIT 1
  ON CONFLICT (identity_id) DO UPDATE SET
    bio = CASE WHEN public.reading_author_profiles.bio = '' THEN excluded.bio ELSE public.reading_author_profiles.bio END,
    photo_path = coalesce(public.reading_author_profiles.photo_path, excluded.photo_path), updated_at = now();
  RETURN jsonb_build_object('merged', v_done);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_author_unmerge(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  DELETE FROM public.reading_author_merges WHERE identity_id = p_id;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'ok' ELSE 'not_found' END);
END
$$;

-- ---------------------------------------------------------------- the list behind the bell, and the switches

CREATE OR REPLACE FUNCTION public.reading_notices_list(p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50); v_items jsonb; v_count integer;
BEGIN
  WITH hidden AS (SELECT private.reading_hidden(v_uid) AS id),
  page AS (
    SELECT n.* FROM public.reading_notices n
    WHERE n.user_id = v_uid AND (p_before IS NULL OR n.created_at < p_before) AND (n.actor_id IS NULL OR n.actor_id NOT IN (SELECT id FROM hidden))
    ORDER BY n.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'title', p.title, 'body', p.body, 'data', p.data,
    'createdAt', p.created_at, 'read', p.read_at IS NOT NULL) ORDER BY p.created_at DESC), '[]'::jsonb) INTO v_count, v_items FROM page p;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit,
    'unread', (SELECT count(*) FROM public.reading_notices n WHERE n.user_id = v_uid AND n.read_at IS NULL
               AND (n.actor_id IS NULL OR n.actor_id NOT IN (SELECT private.reading_hidden(v_uid)))));
END
$$;

-- one notice, or all of them when p_id is empty
CREATE OR REPLACE FUNCTION public.reading_notices_read(p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  UPDATE public.reading_notices SET read_at = now() WHERE user_id = v_uid AND read_at IS NULL AND (p_id IS NULL OR id = p_id);
  RETURN jsonb_build_object('result', 'ok');
END
$$;

CREATE OR REPLACE FUNCTION public.reading_notify_settings_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN (SELECT jsonb_build_object('newBook', coalesce(s.new_book, true), 'reply', coalesce(s.reply, true), 'order', coalesce(s.order_updates, true),
      'postReply', coalesce(s.post_reply, true), 'followPost', coalesce(s.follow_post, true), 'follow', coalesce(s.new_follower, true),
      'authorBook', coalesce(s.author_book, true))
    FROM (SELECT 1) one LEFT JOIN public.push_settings s ON s.user_id = v_uid);
END
$$;

-- only the switches named in p_values change
CREATE OR REPLACE FUNCTION public.reading_notify_settings_set(p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v jsonb := coalesce(p_values, '{}'::jsonb);
BEGIN
  INSERT INTO public.push_settings (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.push_settings SET
    new_book = coalesce((v->>'newBook')::boolean, new_book), reply = coalesce((v->>'reply')::boolean, reply),
    order_updates = coalesce((v->>'order')::boolean, order_updates), post_reply = coalesce((v->>'postReply')::boolean, post_reply),
    follow_post = coalesce((v->>'followPost')::boolean, follow_post), new_follower = coalesce((v->>'follow')::boolean, new_follower),
    author_book = coalesce((v->>'authorBook')::boolean, author_book), updated_at = now()
  WHERE user_id = v_uid;
  RETURN public.reading_notify_settings_get();
END
$$;

-- ---------------------------------------------------------------- admin reports (newer versions of Stage 168 functions)

CREATE OR REPLACE FUNCTION public.reading_admin_community_counts()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN jsonb_build_object('openReports', (SELECT count(*) FROM public.reading_comment_reports r WHERE r.status = 'open')
    + (SELECT count(*) FROM public.reading_reports r WHERE r.status = 'open'));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_reports(p_open boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC) FROM (
    SELECT * FROM (
      SELECT r.created_at AS at, jsonb_build_object('id', r.id, 'kind', 'comment', 'author', r.author_name, 'body', r.snapshot, 'reason', r.reason,
        'status', r.status, 'createdAt', r.created_at, 'editionKey', r.edition_key,
        'title', coalesce((SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = r.edition_key), r.edition_key),
        'commentExists', EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = r.comment_id AND c.status = 'visible'),
        'authorExists', r.author_id IS NOT NULL,
        'authorBanned', EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id)) AS item
      FROM public.reading_comment_reports r WHERE (r.status = 'open') = coalesce(p_open, true)
      UNION ALL
      SELECT r.created_at, jsonb_build_object('id', r.id, 'kind', r.target_type, 'author', r.author_name, 'body', r.snapshot, 'reason', r.reason,
        'status', r.status, 'createdAt', r.created_at,
        'title', CASE r.target_type WHEN 'post' THEN 'سۆھبەت يازمىسى' WHEN 'reply' THEN 'سۆھبەت ئىنكاسى' ELSE 'ئەزا بېتى' END,
        'commentExists', CASE r.target_type
            WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = r.target_id AND p.status = 'visible')
            WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = r.target_id AND p.status = 'visible')
            ELSE false END,
        'photo', CASE WHEN r.target_type = 'member' THEN (SELECT m.photo_path FROM public.reading_member_profiles m WHERE m.user_id = r.author_id) END,
        'hasBio', r.target_type = 'member' AND EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = r.author_id AND m.bio <> ''),
        'authorExists', r.author_id IS NOT NULL,
        'authorBanned', EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id))
      FROM public.reading_reports r WHERE (r.status = 'open') = coalesce(p_open, true)
    ) u ORDER BY u.at DESC LIMIT 200) x), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_resolve_report(p_report_id uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); r public.reading_comment_reports; s public.reading_reports; v_status text;
  v_social boolean; v_author uuid; v_name text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('remove', 'ban', 'dismiss', 'remove_photo', 'clear_bio') THEN
    RAISE EXCEPTION 'Invalid action' USING errcode = '22023';
  END IF;
  SELECT * INTO r FROM public.reading_comment_reports x WHERE x.id = p_report_id FOR UPDATE;
  v_social := NOT FOUND;
  IF v_social THEN
    SELECT * INTO s FROM public.reading_reports x WHERE x.id = p_report_id FOR UPDATE;
    IF NOT FOUND OR s.status <> 'open' THEN RETURN jsonb_build_object('result', 'stale'); END IF;
    v_author := s.author_id; v_name := s.author_name;
  ELSE
    IF r.status <> 'open' THEN RETURN jsonb_build_object('result', 'stale'); END IF;
    v_author := r.author_id; v_name := r.author_name;
  END IF;

  -- a member's photo or biography can be taken down without closing the report
  IF p_action IN ('remove_photo', 'clear_bio') THEN
    IF NOT v_social OR s.target_type <> 'member' OR v_author IS NULL THEN RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
    IF p_action = 'remove_photo' THEN
      UPDATE public.reading_member_profiles SET photo_path = NULL, updated_at = now() WHERE user_id = v_author;
      RETURN jsonb_build_object('result', 'photo_removed');
    END IF;
    UPDATE public.reading_member_profiles SET bio = '', updated_at = now() WHERE user_id = v_author;
    RETURN jsonb_build_object('result', 'bio_cleared');
  END IF;

  IF p_action = 'ban' THEN
    IF v_author IS NULL THEN RETURN jsonb_build_object('result', 'no_author'); END IF;
    IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = v_author) THEN RETURN jsonb_build_object('result', 'protected'); END IF;
    INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (v_author, v_name, v_admin) ON CONFLICT DO NOTHING;
  END IF;
  v_status := CASE p_action WHEN 'ban' THEN 'banned' WHEN 'remove' THEN 'removed' ELSE 'dismissed' END;

  IF v_social THEN
    IF p_action <> 'dismiss' THEN
      IF s.target_type = 'post' THEN UPDATE public.reading_posts SET status = 'removed' WHERE id = s.target_id;
      ELSIF s.target_type = 'reply' THEN UPDATE public.reading_post_replies SET status = 'removed' WHERE id = s.target_id;
      END IF;
    END IF;
    UPDATE public.reading_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND target_type = s.target_type AND target_id = s.target_id;
  ELSE
    IF p_action <> 'dismiss' THEN UPDATE public.reading_comments SET status = 'removed' WHERE id = r.comment_id; END IF;
    UPDATE public.reading_comment_reports SET status = v_status, resolved_at = now(), resolved_by = v_admin
     WHERE status = 'open' AND (id = r.id OR (r.comment_id IS NOT NULL AND comment_id = r.comment_id));
  END IF;
  RETURN jsonb_build_object('result', v_status);
END
$$;

-- ---------------------------------------------------------------- sender and minute jobs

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
      AND CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true)
            WHEN 'post_reply' THEN coalesce(s.post_reply, true) WHEN 'follow_post' THEN coalesce(s.follow_post, true)
            WHEN 'follow' THEN coalesce(s.new_follower, true) WHEN 'author_book' THEN coalesce(s.author_book, true)
            ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

-- tells the followers of an author once, a few minutes after a free book of theirs came out; also tidies old rows
CREATE OR REPLACE FUNCTION private.reading_social_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v_title text; f record;
BEGIN
  FOR e IN SELECT x.* FROM public.reading_editions x
    WHERE x.status = 'published' AND x.audience = 'public' AND x.published_at < now() - interval '5 minutes'
      AND NOT EXISTS (SELECT 1 FROM public.reading_author_announced a WHERE a.edition_key = x.edition_key) LOOP
    v_title := public._reading_meta(e)->>'title';
    CONTINUE WHEN v_title IS NULL;
    INSERT INTO public.reading_author_announced (edition_key) VALUES (e.edition_key) ON CONFLICT DO NOTHING;
    FOR f IN SELECT DISTINCT ON (w.user_id) w.user_id, i.display_name
             FROM private.reading_edition_authors(e) a(id)
             JOIN public.reading_author_follows w ON w.author_id = a.id
             JOIN public.catalog_identities i ON i.id = a.id LOOP
      PERFORM private.reading_notify(f.user_id, NULL, 'author_book', 'يېڭى كىتاب',
        f.display_name || 'نىڭ «' || v_title || '» ناملىق كىتابى ھەقسىز ئوقۇشقا قوشۇلدى.',
        jsonb_build_object('type', 'new_book', 'editionId', e.edition_key), 'author-book:' || e.edition_key || ':' || f.user_id);
    END LOOP;
  END LOOP;
  DELETE FROM public.reading_notices WHERE created_at < now() - interval '90 days';
  DELETE FROM public.reading_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
END
$$;

-- run every minute: wakes the sender only when there is something to send or a file to remove
CREATE OR REPLACE FUNCTION private.reading_push_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c private.push_config;
BEGIN
  DELETE FROM public.push_outbox WHERE status IN ('sent', 'skipped', 'failed') AND done_at < now() - interval '30 days' AND kind <> 'new_book';
  DELETE FROM public.reading_comment_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes')
     AND NOT EXISTS (SELECT 1 FROM private.reading_orphan_files()) THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$$;

-- ---------------------------------------------------------------- photo storage

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reading-avatars', 'reading-avatars', true, 1048576, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

DROP POLICY IF EXISTS "reading avatars: member upload" ON storage.objects;
CREATE POLICY "reading avatars: member upload" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'reading-avatars' AND public.reading_avatar_upload_ok(name));

DROP POLICY IF EXISTS "reading avatars: admin author photos" ON storage.objects;
CREATE POLICY "reading avatars: admin author photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'reading-avatars' AND name LIKE 'authors/%' AND public.is_kutadgu_admin() AND (SELECT auth.jwt() ->> 'aal') = 'aal2');

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_posts_list', 'reading_post_get', 'reading_post_add', 'reading_post_edit',
        'reading_post_delete', 'reading_reply_add', 'reading_reply_edit', 'reading_reply_delete', 'reading_report', 'reading_block_member',
        'reading_follow_set', 'reading_my_following', 'reading_my_followers', 'reading_member_page', 'reading_member_posts',
        'reading_visibility_set', 'reading_my_member_key', 'reading_avatar_upload_ok', 'reading_photo_set', 'reading_sender_orphans',
        'reading_edition_authors', 'reading_author_page', 'reading_authors_search', 'reading_author_follow_set', 'reading_admin_authors',
        'reading_admin_author_save', 'reading_admin_author_merge', 'reading_admin_author_unmerge', 'reading_notices_list',
        'reading_notices_read', 'reading_notify_settings_get', 'reading_notify_settings_set']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_blocked', 'reading_hidden', 'reading_has_link', 'reading_clean_text',
        'reading_may_post', 'reading_person', 'reading_member_of', 'reading_visibility', 'reading_book_card', 'reading_post_json',
        'reading_notify', 'reading_block', 'reading_report_add', 'reading_orphan_files', 'reading_author_root', 'reading_author_ids',
        'reading_edition_authors', 'reading_social_tick', 'reading_author_placeholder']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname = 'reading_sender_orphans' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname IN ('reading_posts_list', 'reading_post_get', 'reading_member_page', 'reading_member_posts', 'reading_edition_authors',
        'reading_author_page', 'reading_authors_search') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- scheduling (skipped where the extension does not exist)

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('reading-social-tick', '* * * * *', 'SELECT private.reading_social_tick()');
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
