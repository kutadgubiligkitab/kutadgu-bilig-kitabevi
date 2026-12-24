-- Stage 172: the forum upgrade. Likes, saves, one checked picture per post, questions, a source line for «ئايەت ۋە ھەدىس»,
-- two new topics, hiding after three reports, a mixed feed, and clearing the list behind the bell.
--
-- No existing post, reply, account, book, price, stock, order or payment is changed. Existing tables gain columns, and the
-- allowed values of some text columns are widened. Every new table has row level security and no policy.
-- Safe to run again. Rollback: STAGE172_FORUM_UPGRADE_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_posts') IS NULL THEN RAISE EXCEPTION 'Stage 172 requires Stage 169'; END IF;
END
$$;

-- ---------------------------------------------------------------- new tables

-- a row stays when a like is taken back, so that liking again does not send the writer a second message
CREATE TABLE IF NOT EXISTS public.reading_post_likes (
  post_id uuid NOT NULL REFERENCES public.reading_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS reading_post_likes_user_idx ON public.reading_post_likes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reading_post_saves (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES public.reading_posts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS reading_post_saves_post_idx ON public.reading_post_saves (post_id);

-- pictures for posts. A post may only carry a row that the server marked as checked.
CREATE TABLE IF NOT EXISTS public.reading_post_images (
  path text PRIMARY KEY CHECK (path ~ '^p/[0-9a-f-]{36}\.jpg$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  approved boolean NOT NULL DEFAULT false,
  width integer,
  height integer,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_post_images_user_idx ON public.reading_post_images (user_id, created_at DESC);

-- what a member has cleared or read of the new-book notices, which each device works out for itself
CREATE TABLE IF NOT EXISTS public.reading_bell_state (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  books_cleared_at timestamptz,
  hidden_days date[] NOT NULL DEFAULT '{}',
  read_days date[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_post_likes', 'reading_post_saves', 'reading_post_images', 'reading_bell_state'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------- additions to existing tables

ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS image_path text;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS is_question boolean NOT NULL DEFAULT false;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS helpful_reply_id uuid REFERENCES public.reading_post_replies(id) ON DELETE SET NULL;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT '' CHECK (char_length(source) <= 200);
CREATE UNIQUE INDEX IF NOT EXISTS reading_posts_image_idx ON public.reading_posts (image_path) WHERE image_path IS NOT NULL;

-- a post no longer needs a title (the old rule asked for at least one letter)
ALTER TABLE public.reading_posts ALTER COLUMN title SET DEFAULT '';
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_title_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_title_check CHECK (char_length(title) <= 100);
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_topic_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_topic_check
  CHECK (topic IN ('books', 'history', 'language', 'other', 'verse', 'sayings'));
-- 'hidden': taken out of sight by reports, waiting for the shop
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_status_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_status_check CHECK (status IN ('visible', 'removed', 'hidden'));
ALTER TABLE public.reading_post_replies DROP CONSTRAINT IF EXISTS reading_post_replies_status_check;
ALTER TABLE public.reading_post_replies ADD CONSTRAINT reading_post_replies_status_check CHECK (status IN ('visible', 'removed', 'hidden'));

ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book',
    'post_like', 'post_hidden'));
ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS post_like boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------- posts: what a viewer sees

CREATE OR REPLACE FUNCTION private.reading_post_json(p public.reading_posts, p_viewer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('id', p.id, 'author', private.reading_person(p.user_id), 'topic', p.topic, 'title', p.title, 'body', p.body,
    'book', private.reading_book_card(p.edition_key), 'createdAt', p.created_at, 'edited', p.edited_at IS NOT NULL,
    'mine', coalesce(p.user_id = p_viewer, false),
    'editable', coalesce(p.user_id = p_viewer AND p.created_at > clock_timestamp() - interval '15 minutes', false),
    'replyCount', (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = p.id AND r.status = 'visible'
                   AND r.user_id NOT IN (SELECT private.reading_hidden(p_viewer))),
    'likeCount', (SELECT count(*) FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.active),
    'liked', EXISTS (SELECT 1 FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.user_id = p_viewer AND l.active),
    'saved', EXISTS (SELECT 1 FROM public.reading_post_saves s WHERE s.post_id = p.id AND s.user_id = p_viewer),
    'image', (SELECT jsonb_build_object('path', i.path, 'width', i.width, 'height', i.height) FROM public.reading_post_images i
              WHERE i.path = p.image_path AND i.approved),
    'question', p.is_question, 'helpfulReplyId', p.helpful_reply_id, 'source', p.source, 'hidden', p.status = 'hidden')
$$;

-- one post with its replies, oldest first. A hidden post or reply is seen only by the person who wrote it.
CREATE OR REPLACE FUNCTION public.reading_post_get(p_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); p public.reading_posts; v_replies jsonb;
BEGIN
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid));
  IF NOT FOUND OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, p.user_id)) THEN RETURN jsonb_build_object('found', false); END IF;
  WITH hidden AS (SELECT private.reading_hidden(v_uid) AS id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'author', private.reading_person(r.user_id), 'body', r.body, 'createdAt', r.created_at,
      'edited', r.edited_at IS NOT NULL, 'mine', coalesce(r.user_id = v_uid, false), 'hidden', r.status = 'hidden',
      'editable', coalesce(r.user_id = v_uid AND r.status = 'visible' AND r.created_at > clock_timestamp() - interval '15 minutes', false),
      'quote', CASE WHEN r.reply_to_id IS NULL THEN NULL ELSE coalesce(
          (SELECT jsonb_build_object('id', q.id, 'name', private.reading_name(q.user_id), 'text', left(regexp_replace(q.body, '\s+', ' ', 'g'), 80))
             FROM public.reading_post_replies q WHERE q.id = r.reply_to_id AND q.status = 'visible' AND q.user_id NOT IN (SELECT id FROM hidden)),
          jsonb_build_object('id', r.reply_to_id, 'deleted', true)) END
    ) ORDER BY r.created_at), '[]'::jsonb)
  INTO v_replies
  FROM (SELECT * FROM public.reading_post_replies x WHERE x.post_id = p.id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid))
        AND x.user_id NOT IN (SELECT id FROM hidden) ORDER BY x.created_at LIMIT 1000) r;
  RETURN jsonb_build_object('found', true, 'post', private.reading_post_json(p, v_uid), 'replies', v_replies);
END
$$;

-- posts by their ids, in the order asked for (the rest of a mixed feed)
CREATE OR REPLACE FUNCTION public.reading_posts_by_ids(p_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF coalesce(array_length(p_ids, 1), 0) > 50 THEN RAISE EXCEPTION 'Too many posts' USING errcode = '22023'; END IF;
  RETURN jsonb_build_object('items', coalesce((
    SELECT jsonb_agg(private.reading_post_json(p, v_uid) ORDER BY array_position(p_ids, p.id))
    FROM public.reading_posts p
    WHERE p.id = ANY (p_ids) AND p.status = 'visible' AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))), '[]'::jsonb));
END
$$;

-- The first page of «سۆھبەت»: the reader's own posts of the last day on top, then new posts mixed with older ones of the
-- last week that are liked or answered. p_seed is new on each open, so the order is not the same twice. 'queue' holds the
-- rest of that mix; posts older than 'olderBefore' follow by date through reading_posts_list.
CREATE OR REPLACE FUNCTION public.reading_feed(p_topic text DEFAULT NULL, p_following boolean DEFAULT false, p_seed integer DEFAULT 0, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30); v_now timestamptz := clock_timestamp();
  v_ids uuid[]; v_oldest timestamptz;
BEGIN
  WITH base AS (
    SELECT p.id, p.user_id, p.created_at, row_number() OVER (ORDER BY p.created_at DESC) AS n
    FROM public.reading_posts p
    WHERE p.status = 'visible' AND (p_topic IS NULL OR p.topic = p_topic)
      AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))
      AND (NOT coalesce(p_following, false) OR EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = p.user_id))
    ORDER BY p.created_at DESC LIMIT 200
  ), cand AS (
    -- the last week, and never fewer than the newest forty
    SELECT * FROM base WHERE created_at >= v_now - interval '7 days' OR n <= 40
  ), scored AS (
    SELECT c.id, c.created_at,
      coalesce(c.user_id = v_uid AND c.created_at > v_now - interval '24 hours', false) AS own,
      1.0 / (1 + extract(epoch FROM v_now - c.created_at) / 64800.0)
      + 0.8 * least(1.0, ln(1 + (SELECT count(*) FROM public.reading_post_likes l WHERE l.post_id = c.id AND l.active)
                            + 2 * (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = c.id AND r.status = 'visible'))::numeric / ln(20.0))
      + 0.6 * (('x' || substr(md5(c.id::text || coalesce(p_seed, 0)::text), 1, 7))::bit(28)::integer / 268435455.0) AS score
    FROM cand c
  )
  SELECT array_agg(s.id ORDER BY s.own DESC, CASE WHEN s.own THEN extract(epoch FROM s.created_at) ELSE s.score END DESC, s.id),
         min(s.created_at)
  INTO v_ids, v_oldest FROM scored s;

  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(private.reading_post_json(p, v_uid) ORDER BY array_position(v_ids, p.id))
                       FROM public.reading_posts p WHERE p.id = ANY (v_ids[1:v_limit])), '[]'::jsonb),
    'queue', coalesce(to_jsonb(v_ids[v_limit + 1:]), '[]'::jsonb),
    'olderBefore', v_oldest,
    'more', coalesce(array_length(v_ids, 1), 0) > v_limit OR EXISTS (
      SELECT 1 FROM public.reading_posts p WHERE p.status = 'visible' AND p.created_at < v_oldest
        AND (p_topic IS NULL OR p.topic = p_topic) AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))
        AND (NOT coalesce(p_following, false) OR EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = v_uid AND f.followed_id = p.user_id))));
END
$$;

-- ---------------------------------------------------------------- posts: writing

-- A picture is asked for here, checked and stored by the server, then marked as approved (service role only).
CREATE OR REPLACE FUNCTION public.reading_post_image_begin()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_path text;
BEGIN
  PERFORM pg_advisory_xact_lock(88175, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  -- every try counts, refused pictures too
  IF (SELECT count(*) FROM public.reading_post_images i WHERE i.user_id = v_uid AND i.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  v_path := 'p/' || gen_random_uuid()::text || '.jpg';
  INSERT INTO public.reading_post_images (path, user_id) VALUES (v_path, v_uid);
  RETURN jsonb_build_object('path', v_path);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_image_approve(p_path text, p_width integer, p_height integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.reading_post_images SET approved = true, width = p_width, height = p_height WHERE path = p_path;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'ok' ELSE 'not_found' END);
END
$$;

-- the older four-argument forms are replaced by forms with more optional arguments, which the installed app still matches
DROP FUNCTION IF EXISTS public.reading_post_add(text, text, text, text);
DROP FUNCTION IF EXISTS public.reading_post_edit(uuid, text, text, text);

CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text, p_title text DEFAULT NULL, p_body text DEFAULT NULL, p_edition_key text DEFAULT NULL,
  p_image_path text DEFAULT NULL, p_question boolean DEFAULT false, p_source text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_body text; v_source text := btrim(regexp_replace(coalesce(p_source, ''), '\s+', ' ', 'g')); v_id uuid; f record;
BEGIN
  PERFORM pg_advisory_xact_lock(88172, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  IF p_topic IS NULL OR p_topic NOT IN ('books', 'history', 'language', 'other', 'verse', 'sayings') THEN
    RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
  END IF;
  IF v_title <> '' THEN v_title := private.reading_clean_text(v_title, 100); END IF;
  v_body := private.reading_clean_text(p_body, 2000);
  IF p_topic <> 'verse' THEN v_source := ''; END IF;
  IF v_source <> '' THEN v_source := private.reading_clean_text(v_source, 200); END IF;
  IF p_edition_key IS NOT NULL AND NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  -- only a checked picture of this member, not yet on another post
  IF p_image_path IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM public.reading_post_images i WHERE i.path = p_image_path AND i.user_id = v_uid AND i.approved
                   AND i.created_at > clock_timestamp() - interval '24 hours')
       OR EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.image_path = p_image_path)
       OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'reading-post-images' AND o.name = p_image_path)) THEN
    RAISE EXCEPTION 'Picture not found' USING errcode = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '30 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_posts x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key, image_path, is_question, source)
  VALUES (v_uid, p_topic, v_title, v_body, p_edition_key, p_image_path, coalesce(p_question, false), v_source) RETURNING id INTO v_id;
  FOR f IN SELECT follower_id FROM public.reading_follows WHERE followed_id = v_uid LOOP
    PERFORM private.reading_notify(f.follower_id, v_uid, 'follow_post', 'ئەگەشكەن كىشىڭىز يازدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(coalesce(nullif(v_title, ''), v_body), '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'post', 'postId', v_id), 'follow-post:' || v_id || ':' || f.follower_id);
  END LOOP;
  RETURN jsonb_build_object('id', v_id);
END
$$;

-- an empty p_title, p_question or p_source keeps what the post has
CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text, p_title text DEFAULT NULL, p_body text DEFAULT NULL,
  p_question boolean DEFAULT NULL, p_source text DEFAULT NULL, p_remove_image boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; v_title text; v_body text; v_source text; v_question boolean;
BEGIN
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.user_id = v_uid AND x.status = 'visible' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p.created_at <= clock_timestamp() - interval '15 minutes' THEN RAISE EXCEPTION 'Too late to edit' USING errcode = 'P0607'; END IF;
  IF p_topic IS NULL OR p_topic NOT IN ('books', 'history', 'language', 'other', 'verse', 'sayings') THEN
    RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
  END IF;
  v_title := coalesce(btrim(regexp_replace(p_title, '\s+', ' ', 'g')), p.title);
  IF v_title <> '' AND v_title <> p.title THEN v_title := private.reading_clean_text(v_title, 100); END IF;
  v_body := private.reading_clean_text(p_body, 2000);
  v_source := coalesce(btrim(regexp_replace(p_source, '\s+', ' ', 'g')), p.source);
  IF p_topic <> 'verse' THEN v_source := ''; END IF;
  IF v_source <> '' THEN v_source := private.reading_clean_text(v_source, 200); END IF;
  v_question := coalesce(p_question, p.is_question);
  UPDATE public.reading_posts SET topic = p_topic, title = v_title, body = v_body, source = v_source, is_question = v_question,
    helpful_reply_id = CASE WHEN v_question THEN helpful_reply_id END,
    image_path = CASE WHEN coalesce(p_remove_image, false) THEN NULL ELSE image_path END,
    edited_at = clock_timestamp() WHERE id = p.id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- the asker marks the answer that helped; an empty reply id takes the mark away
CREATE OR REPLACE FUNCTION public.reading_post_helpful_set(p_post_id uuid, p_reply_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF p_reply_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.reading_post_replies r
       WHERE r.id = p_reply_id AND r.post_id = p_post_id AND r.status = 'visible') THEN
    RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002';
  END IF;
  UPDATE public.reading_posts SET helpful_reply_id = p_reply_id
   WHERE id = p_post_id AND user_id = v_uid AND is_question AND status = 'visible';
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- likes and saved posts

CREATE OR REPLACE FUNCTION public.reading_post_like_set(p_post_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; v_new boolean := false; v_count integer; v_others integer;
  v_text text; v_unread boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(88176, hashtext(v_uid::text));
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible';
  IF NOT FOUND OR private.reading_blocked(v_uid, p.user_id) THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF coalesce(p_on, false) THEN
    IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
    UPDATE public.reading_post_likes SET active = true WHERE post_id = p.id AND user_id = v_uid;
    IF NOT FOUND THEN
      IF (SELECT count(*) FROM public.reading_post_likes l WHERE l.user_id = v_uid AND l.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
        RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
      END IF;
      INSERT INTO public.reading_post_likes (post_id, user_id) VALUES (p.id, v_uid);
      v_new := true;
    END IF;
  ELSE
    UPDATE public.reading_post_likes SET active = false WHERE post_id = p.id AND user_id = v_uid;
  END IF;
  SELECT count(*) INTO v_count FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.active;

  -- one message per post, however many like it
  IF v_new AND p.user_id <> v_uid AND coalesce((SELECT s.post_like FROM public.push_settings s WHERE s.user_id = p.user_id), true) THEN
    SELECT count(*) INTO v_others FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.active AND l.user_id NOT IN (v_uid, p.user_id);
    v_text := private.reading_name(v_uid) || CASE WHEN v_others > 0 THEN ' ۋە باشقا ' || v_others || ' كىشى' ELSE '' END || ' يازمىڭىزنى ياقتۇردى';
    v_unread := EXISTS (SELECT 1 FROM public.reading_notices n WHERE n.dedupe_key = 'like:' || p.id AND n.read_at IS NULL);
    INSERT INTO public.reading_notices (user_id, actor_id, kind, title, body, data, dedupe_key)
    VALUES (p.user_id, v_uid, 'post_like', v_text, left(regexp_replace(coalesce(nullif(p.title, ''), p.body), '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'post', 'postId', p.id), 'like:' || p.id)
    ON CONFLICT (dedupe_key) DO UPDATE SET actor_id = excluded.actor_id, title = excluded.title, body = excluded.body,
      created_at = clock_timestamp(), read_at = NULL;
    -- the phone is told only when the writer has seen the earlier one, and at most once an hour per post
    IF NOT v_unread AND EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = p.user_id) THEN
      INSERT INTO public.push_outbox (kind, user_id, actor_id, title, body, data, dedupe_key)
      VALUES ('post_like', p.user_id, v_uid, v_text, left(regexp_replace(coalesce(nullif(p.title, ''), p.body), '\s+', ' ', 'g'), 80),
        jsonb_build_object('type', 'post', 'postId', p.id), 'like:' || p.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24'))
      ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
  END IF;
  RETURN jsonb_build_object('liked', coalesce(p_on, false), 'count', v_count);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_save_set(p_post_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF coalesce(p_on, false) THEN
    IF NOT EXISTS (SELECT 1 FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible') THEN
      RAISE EXCEPTION 'Post not found' USING errcode = 'P0002';
    END IF;
    IF (SELECT count(*) FROM public.reading_post_saves s WHERE s.user_id = v_uid) >= 1000 THEN RAISE EXCEPTION 'Save limit' USING errcode = 'P0605'; END IF;
    INSERT INTO public.reading_post_saves (user_id, post_id) VALUES (v_uid, p_post_id) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.reading_post_saves WHERE user_id = v_uid AND post_id = p_post_id;
  END IF;
  RETURN jsonb_build_object('saved', coalesce(p_on, false));
END
$$;

-- «ساقلانغانلار»: only the member's own list, newest saved first
CREATE OR REPLACE FUNCTION public.reading_saved_posts(p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30); v_items jsonb; v_count integer;
BEGIN
  WITH page AS (
    SELECT p, s.created_at AS saved_at FROM public.reading_post_saves s JOIN public.reading_posts p ON p.id = s.post_id
    WHERE s.user_id = v_uid AND p.status = 'visible' AND (p_before IS NULL OR s.created_at < p_before)
      AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))
    ORDER BY s.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(private.reading_post_json(page.p, v_uid) || jsonb_build_object('savedAt', page.saved_at)
    ORDER BY page.saved_at DESC), '[]'::jsonb) INTO v_count, v_items FROM page;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

-- ---------------------------------------------------------------- three reports hide a post or a reply

CREATE OR REPLACE FUNCTION private.reading_auto_hide(p_type text, p_target uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_count integer; v_author uuid; v_post uuid; v_title text; v_body text := 'بىر قانچە ئەزا خەۋەر قىلغانلىقتىن، تەكشۈرۈلگۈچە باشقىلارغا كۆرۈنمەيدۇ.';
  v_data jsonb;
BEGIN
  IF p_type NOT IN ('post', 'reply') THEN RETURN; END IF;
  -- different members; someone whose report the shop already turned down does not count again for the same text
  SELECT count(DISTINCT r.reporter_id) INTO v_count FROM public.reading_reports r
   WHERE r.target_type = p_type AND r.target_id = p_target AND r.status = 'open'
     AND NOT EXISTS (SELECT 1 FROM public.reading_reports d WHERE d.target_type = p_type AND d.target_id = p_target
                     AND d.status = 'dismissed' AND d.reporter_id = r.reporter_id);
  IF v_count < 3 THEN RETURN; END IF;
  IF p_type = 'post' THEN
    UPDATE public.reading_posts SET status = 'hidden' WHERE id = p_target AND status = 'visible' RETURNING user_id, id INTO v_author, v_post;
    v_title := 'يازمىڭىز ۋاقتىنچە يوشۇرۇلدى';
  ELSE
    UPDATE public.reading_post_replies SET status = 'hidden' WHERE id = p_target AND status = 'visible' RETURNING user_id, post_id INTO v_author, v_post;
    v_title := 'ئىنكاسىڭىز ۋاقتىنچە يوشۇرۇلدى';
  END IF;
  IF v_author IS NULL THEN RETURN; END IF;
  v_data := jsonb_build_object('type', 'post', 'postId', v_post);
  INSERT INTO public.reading_notices (user_id, kind, title, body, data, dedupe_key)
  VALUES (v_author, 'post_hidden', v_title, v_body, v_data, 'hidden:' || p_target || ':' || gen_random_uuid()) ON CONFLICT (dedupe_key) DO NOTHING;
  IF EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = v_author) THEN
    INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
    VALUES ('post_hidden', v_author, v_title, v_body, v_data, 'hidden:' || p_target || ':' || gen_random_uuid());
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.reading_report(p_type text, p_target uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); v_author uuid; v_text text; v_target uuid := p_target; v_new boolean;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other') THEN
    RAISE EXCEPTION 'Invalid report reason' USING errcode = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(88169, hashtext(v_uid::text));
  -- two reports of one text at the same moment must see each other
  PERFORM pg_advisory_xact_lock(88177, hashtext(p_target::text));
  IF p_type = 'post' THEN
    SELECT user_id, CASE WHEN title = '' THEN body ELSE title || E'\n' || body END INTO v_author, v_text
      FROM public.reading_posts WHERE id = p_target AND status = 'visible';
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
  v_new := private.reading_report_add(v_uid, p_type, v_target, v_author, v_text, p_reason);
  IF v_new THEN PERFORM private.reading_auto_hide(p_type, v_target); END IF;
  RETURN jsonb_build_object('result', CASE WHEN v_new THEN 'created' ELSE 'duplicate' END);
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
            WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = r.target_id AND p.status IN ('visible', 'hidden'))
            WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = r.target_id AND p.status IN ('visible', 'hidden'))
            ELSE false END,
        'hidden', CASE r.target_type
            WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = r.target_id AND p.status = 'hidden')
            WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = r.target_id AND p.status = 'hidden')
            ELSE false END,
        'image', CASE WHEN r.target_type = 'post' THEN (SELECT p.image_path FROM public.reading_posts p WHERE p.id = r.target_id AND p.status <> 'removed') END,
        'photo', CASE WHEN r.target_type = 'member' THEN (SELECT m.photo_path FROM public.reading_member_profiles m WHERE m.user_id = r.author_id) END,
        'hasBio', r.target_type = 'member' AND EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = r.author_id AND m.bio <> ''),
        'authorExists', r.author_id IS NOT NULL,
        'authorBanned', EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = r.author_id))
      FROM public.reading_reports r WHERE (r.status = 'open') = coalesce(p_open, true)
    ) u ORDER BY u.at DESC LIMIT 200) x), '[]'::jsonb);
END
$$;

-- 'restore' («ئەسلىگە قايتۇرۇش») shows a hidden text again; 'dismiss' does the same for a hidden one
CREATE OR REPLACE FUNCTION public.reading_admin_resolve_report(p_report_id uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin(); r public.reading_comment_reports; s public.reading_reports; v_status text;
  v_social boolean; v_author uuid; v_name text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('remove', 'ban', 'dismiss', 'restore', 'remove_photo', 'clear_bio') THEN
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

  IF p_action = 'restore' AND (NOT v_social OR s.target_type = 'member') THEN RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  IF p_action = 'ban' THEN
    IF v_author IS NULL THEN RETURN jsonb_build_object('result', 'no_author'); END IF;
    IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = v_author) THEN RETURN jsonb_build_object('result', 'protected'); END IF;
    INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (v_author, v_name, v_admin) ON CONFLICT DO NOTHING;
  END IF;
  v_status := CASE p_action WHEN 'ban' THEN 'banned' WHEN 'remove' THEN 'removed' ELSE 'dismissed' END;

  IF v_social THEN
    IF p_action IN ('remove', 'ban') THEN
      IF s.target_type = 'post' THEN UPDATE public.reading_posts SET status = 'removed' WHERE id = s.target_id;
      ELSIF s.target_type = 'reply' THEN
        UPDATE public.reading_post_replies SET status = 'removed' WHERE id = s.target_id;
        UPDATE public.reading_posts SET helpful_reply_id = NULL WHERE helpful_reply_id = s.target_id;
      END IF;
    ELSIF s.target_type = 'post' THEN UPDATE public.reading_posts SET status = 'visible' WHERE id = s.target_id AND status = 'hidden';
    ELSIF s.target_type = 'reply' THEN UPDATE public.reading_post_replies SET status = 'visible' WHERE id = s.target_id AND status = 'hidden';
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

-- ---------------------------------------------------------------- the list behind the bell

CREATE OR REPLACE FUNCTION private.reading_bell_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('booksClearedAt', s.books_cleared_at, 'hiddenDays', coalesce(to_jsonb(s.hidden_days), '[]'::jsonb),
    'readDays', coalesce(to_jsonb(s.read_days), '[]'::jsonb))
  FROM (SELECT 1) one LEFT JOIN public.reading_bell_state s ON s.user_id = p_user
$$;

-- unread first, then newest first. p_tab: 'all', 'talk' or 'books'. The cursor is the last row of the page before.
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
      AND (p_tab = 'all' OR (p_tab = 'books') = (n.kind = 'author_book'))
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

-- swiping one away
CREATE OR REPLACE FUNCTION public.reading_notice_delete(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_notices WHERE id = p_id AND user_id = v_uid;
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'ok' ELSE 'not_found' END);
END
$$;

-- «ھەممىسىنى تازىلاش»: the member's own notices, and the new books up to now
CREATE OR REPLACE FUNCTION public.reading_notices_clear()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_notices WHERE user_id = v_uid;
  INSERT INTO public.reading_bell_state (user_id, books_cleared_at) VALUES (v_uid, clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE SET books_cleared_at = excluded.books_cleared_at, hidden_days = '{}', read_days = '{}', updated_at = now();
  RETURN private.reading_bell_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_bell_state_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN private.reading_bell_json(v_uid);
END
$$;

-- one day of new books swiped away, or days that have been opened
CREATE OR REPLACE FUNCTION public.reading_bell_state_set(p_hide_day date DEFAULT NULL, p_read_days date[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF coalesce(array_length(p_read_days, 1), 0) > 30 THEN RAISE EXCEPTION 'Too many days' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_bell_state (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.reading_bell_state s SET
    hidden_days = ARRAY(SELECT DISTINCT d FROM unnest(s.hidden_days || p_hide_day) d WHERE d IS NOT NULL ORDER BY d DESC LIMIT 30),
    read_days = ARRAY(SELECT DISTINCT d FROM unnest(s.read_days || coalesce(p_read_days, '{}')) d WHERE d IS NOT NULL ORDER BY d DESC LIMIT 30),
    updated_at = now()
  WHERE s.user_id = v_uid;
  RETURN private.reading_bell_json(v_uid);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_notify_settings_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN (SELECT jsonb_build_object('newBook', coalesce(s.new_book, true), 'reply', coalesce(s.reply, true), 'order', coalesce(s.order_updates, true),
      'postReply', coalesce(s.post_reply, true), 'followPost', coalesce(s.follow_post, true), 'follow', coalesce(s.new_follower, true),
      'authorBook', coalesce(s.author_book, true), 'postLike', coalesce(s.post_like, true))
    FROM (SELECT 1) one LEFT JOIN public.push_settings s ON s.user_id = v_uid);
END
$$;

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
    author_book = coalesce((v->>'authorBook')::boolean, author_book), post_like = coalesce((v->>'postLike')::boolean, post_like),
    updated_at = now()
  WHERE user_id = v_uid;
  RETURN public.reading_notify_settings_get();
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
            WHEN 'post_like' THEN coalesce(s.post_like, true) WHEN 'post_hidden' THEN true
            ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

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
  -- only the newest ten new-book notices of each member are kept
  DELETE FROM public.reading_notices n USING (
    SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC) AS rn FROM public.reading_notices WHERE kind = 'author_book'
  ) old WHERE n.id = old.id AND old.rn > 10;
  DELETE FROM public.reading_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  -- records of pictures that no post carries
  DELETE FROM public.reading_post_images i WHERE i.created_at < now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = i.path AND p.status <> 'removed');
END
$$;

-- uploaded post pictures that no post shows any more: never posted, or the post was deleted or removed
CREATE OR REPLACE FUNCTION private.reading_post_orphan_files()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'reading-post-images' AND o.created_at < now() - interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.image_path = o.name AND p.status <> 'removed')
  LIMIT 100
$$;

CREATE OR REPLACE FUNCTION public.reading_sender_post_orphans()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(n), '[]'::jsonb) FROM private.reading_post_orphan_files() AS n
$$;

CREATE OR REPLACE FUNCTION private.reading_push_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE c private.push_config;
BEGIN
  DELETE FROM public.push_outbox WHERE status IN ('sent', 'skipped', 'failed') AND done_at < now() - interval '30 days' AND kind <> 'new_book';
  DELETE FROM public.reading_comment_reports WHERE status <> 'open' AND resolved_at < now() - interval '30 days';
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE status = 'queued' OR (status = 'sending' AND claimed_at < now() - interval '10 minutes'))
     AND NOT EXISTS (SELECT 1 FROM public.push_tickets WHERE created_at < now() - interval '15 minutes')
     AND NOT EXISTS (SELECT 1 FROM private.reading_orphan_files())
     AND NOT EXISTS (SELECT 1 FROM private.reading_post_orphan_files()) THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM private.push_config;
  PERFORM net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', c.secret));
END
$$;

-- ---------------------------------------------------------------- picture storage (no policy: only the server writes)

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reading-post-images', 'reading-post-images', true, 2097152, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_post_get', 'reading_posts_by_ids', 'reading_feed', 'reading_post_image_begin',
        'reading_post_image_approve', 'reading_post_add', 'reading_post_edit', 'reading_post_helpful_set', 'reading_post_like_set',
        'reading_post_save_set', 'reading_saved_posts', 'reading_report', 'reading_admin_reports', 'reading_admin_resolve_report',
        'reading_bell_list', 'reading_notice_delete', 'reading_notices_clear', 'reading_bell_state_get', 'reading_bell_state_set',
        'reading_notify_settings_get', 'reading_notify_settings_set', 'reading_sender_claim', 'reading_sender_post_orphans']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_post_json', 'reading_auto_hide', 'reading_bell_json',
        'reading_social_tick', 'reading_push_tick', 'reading_post_orphan_files']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname IN ('reading_post_image_approve', 'reading_sender_claim', 'reading_sender_post_orphans') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname IN ('reading_post_get', 'reading_posts_by_ids', 'reading_feed') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
