-- Stage 173: reply threads and the reading book list. Likes on replies, replies in pages, closing a topic (kept by the
-- database itself), recommended books, the book of the day and the most read books.
--
-- No existing post, reply, book, account, price, stock, order or payment is changed. reading_posts gains two empty
-- columns, two allowed values are added to two text columns, and everything else is new. Every new table has row level
-- security and no policy, or lives in the private schema. Safe to run again. Rollback: STAGE173_THREADS_AND_SHELF_ROLLBACK.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_post_likes') IS NULL THEN RAISE EXCEPTION 'Stage 173 requires Stage 172'; END IF;
END
$$;

-- ---------------------------------------------------------------- new tables

-- a row stays when a like is taken back, so that liking again does not send the writer a second message
CREATE TABLE IF NOT EXISTS public.reading_reply_likes (
  reply_id uuid NOT NULL REFERENCES public.reading_post_replies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (reply_id, user_id)
);
CREATE INDEX IF NOT EXISTS reading_reply_likes_user_idx ON public.reading_reply_likes (user_id, created_at DESC);

-- «تەۋسىيە»: a book is recommended while it has a row
CREATE TABLE IF NOT EXISTS public.reading_recommended (
  edition_id uuid PRIMARY KEY REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_reply_likes', 'reading_recommended'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$$;

-- «بۈگۈنكى كىتاب»: one book per Istanbul day, kept so that everyone sees the same one all day
CREATE TABLE IF NOT EXISTS private.reading_daily_pick (
  day date PRIMARY KEY,
  edition_key text NOT NULL
);
-- the most read and most liked books, worked out once an hour
CREATE TABLE IF NOT EXISTS private.reading_shelf_cache (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  popular text[] NOT NULL DEFAULT '{}',
  read_order text[] NOT NULL DEFAULT '{}',
  like_order text[] NOT NULL DEFAULT '{}',
  computed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.reading_daily_pick, private.reading_shelf_cache FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS reading_view_sessions_day_idx ON private.reading_view_sessions (day, edition_id);

-- ---------------------------------------------------------------- additions to existing tables

ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS replies_closed_at timestamptz;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS replies_closed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book',
    'post_like', 'post_hidden', 'reply_like'));

-- ---------------------------------------------------------------- closed topics

-- whatever path a reply takes, the table itself refuses it on a closed topic
CREATE OR REPLACE FUNCTION private.reading_reply_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_closed timestamptz;
BEGIN
  -- the lock makes a close and a reply at the same moment take turns
  SELECT p.replies_closed_at INTO v_closed FROM public.reading_posts p WHERE p.id = NEW.post_id FOR SHARE;
  IF v_closed IS NOT NULL THEN RAISE EXCEPTION 'Replies are closed' USING errcode = 'P0612'; END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS reading_post_replies_open ON public.reading_post_replies;
CREATE TRIGGER reading_post_replies_open BEFORE INSERT ON public.reading_post_replies
  FOR EACH ROW EXECUTE FUNCTION private.reading_reply_open();

-- as in Stage 172, with 'closed' added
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
    'question', p.is_question, 'helpfulReplyId', p.helpful_reply_id, 'source', p.source, 'hidden', p.status = 'hidden',
    'closed', p.replies_closed_at IS NOT NULL)
$$;

-- ---------------------------------------------------------------- replies in pages

CREATE OR REPLACE FUNCTION private.reading_reply_json(r public.reading_post_replies, p_viewer uuid, p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('id', r.id, 'author', private.reading_person(r.user_id), 'body', r.body, 'createdAt', r.created_at,
    'edited', r.edited_at IS NOT NULL, 'mine', coalesce(r.user_id = p_viewer, false), 'hidden', r.status = 'hidden',
    'editable', coalesce(r.user_id = p_viewer AND r.status = 'visible' AND r.created_at > clock_timestamp() - interval '15 minutes', false),
    'owner', r.user_id = p_owner,
    'likeCount', (SELECT count(*) FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.active),
    'liked', EXISTS (SELECT 1 FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.user_id = p_viewer AND l.active),
    'quote', CASE WHEN r.reply_to_id IS NULL THEN NULL ELSE coalesce(
        (SELECT jsonb_build_object('id', q.id, 'name', private.reading_name(q.user_id), 'text', left(regexp_replace(q.body, '\s+', ' ', 'g'), 80))
           FROM public.reading_post_replies q WHERE q.id = r.reply_to_id AND q.status = 'visible'
             AND q.user_id NOT IN (SELECT private.reading_hidden(p_viewer))),
        jsonb_build_object('id', r.reply_to_id, 'deleted', true)) END)
$$;

-- one post and one page of its replies, oldest first. The cursor is the last reply of the page before. p_focus makes the
-- first page long enough to hold the reply a notification is about. The answer marked as helpful also comes on its own.
CREATE OR REPLACE FUNCTION public.reading_thread(p_post_id uuid, p_after_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 20, p_focus uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := auth.uid(); p public.reading_posts; v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_hidden uuid[]; v_replies jsonb; v_count integer; v_helpful jsonb; f public.reading_post_replies;
BEGIN
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid));
  IF NOT FOUND OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, p.user_id)) THEN RETURN jsonb_build_object('found', false); END IF;
  v_hidden := ARRAY(SELECT private.reading_hidden(v_uid));
  IF p_focus IS NOT NULL AND p_after_at IS NULL THEN
    SELECT * INTO f FROM public.reading_post_replies x WHERE x.id = p_focus AND x.post_id = p.id;
    IF FOUND THEN
      SELECT least(greatest(v_limit, count(*)::integer), 1000) INTO v_limit FROM public.reading_post_replies x
       WHERE x.post_id = p.id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid))
         AND NOT (x.user_id = ANY (v_hidden)) AND (x.created_at, x.id) <= (f.created_at, f.id);
    END IF;
  END IF;
  WITH page AS (
    SELECT x AS r, x.created_at AS at, x.id AS rid FROM public.reading_post_replies x
    WHERE x.post_id = p.id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid)) AND NOT (x.user_id = ANY (v_hidden))
      AND (p_after_at IS NULL OR (x.created_at, x.id) > (p_after_at, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    ORDER BY x.created_at, x.id LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(private.reading_reply_json(page.r, v_uid, p.user_id) ORDER BY page.at, page.rid), '[]'::jsonb)
  INTO v_count, v_replies FROM page;
  IF v_count > v_limit THEN v_replies := v_replies - v_limit; END IF;
  IF p_after_at IS NULL AND p.helpful_reply_id IS NOT NULL THEN
    SELECT private.reading_reply_json(x, v_uid, p.user_id) INTO v_helpful FROM public.reading_post_replies x
     WHERE x.id = p.helpful_reply_id AND x.status = 'visible' AND NOT (x.user_id = ANY (v_hidden));
  END IF;
  RETURN jsonb_build_object('found', true, 'post', private.reading_post_json(p, v_uid), 'replies', v_replies,
    'helpful', v_helpful, 'more', v_count > v_limit);
END
$$;

-- ---------------------------------------------------------------- likes on replies

CREATE OR REPLACE FUNCTION public.reading_reply_like_set(p_reply_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_uid uuid := private.reading_member(); r public.reading_post_replies; p public.reading_posts; v_new boolean := false;
  v_count integer; v_others integer; v_text text; v_short text; v_data jsonb; v_unread boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(88178, hashtext(v_uid::text));
  SELECT * INTO r FROM public.reading_post_replies x WHERE x.id = p_reply_id AND x.status = 'visible';
  IF NOT FOUND THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = r.post_id AND x.status = 'visible';
  IF NOT FOUND OR private.reading_blocked(v_uid, r.user_id) OR private.reading_blocked(v_uid, p.user_id) THEN
    RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002';
  END IF;
  IF coalesce(p_on, false) THEN
    IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = v_uid) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
    UPDATE public.reading_reply_likes SET active = true WHERE reply_id = r.id AND user_id = v_uid;
    IF NOT FOUND THEN
      IF (SELECT count(*) FROM public.reading_reply_likes l WHERE l.user_id = v_uid AND l.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
        RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
      END IF;
      INSERT INTO public.reading_reply_likes (reply_id, user_id) VALUES (r.id, v_uid);
      v_new := true;
    END IF;
  ELSE
    UPDATE public.reading_reply_likes SET active = false WHERE reply_id = r.id AND user_id = v_uid;
  END IF;
  SELECT count(*) INTO v_count FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.active;

  -- one message per reply, however many like it; the same switch and pace as likes on posts
  IF v_new AND r.user_id <> v_uid AND coalesce((SELECT s.post_like FROM public.push_settings s WHERE s.user_id = r.user_id), true) THEN
    SELECT count(*) INTO v_others FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.active AND l.user_id NOT IN (v_uid, r.user_id);
    v_text := private.reading_name(v_uid) || CASE WHEN v_others > 0 THEN ' ۋە باشقا ' || v_others || ' كىشى' ELSE '' END || ' ئىنكاسىڭىزنى ياقتۇردى';
    v_short := left(regexp_replace(r.body, '\s+', ' ', 'g'), 80);
    v_data := jsonb_build_object('type', 'post', 'postId', p.id, 'replyId', r.id);
    v_unread := EXISTS (SELECT 1 FROM public.reading_notices n WHERE n.dedupe_key = 'reply-like:' || r.id AND n.read_at IS NULL);
    INSERT INTO public.reading_notices (user_id, actor_id, kind, title, body, data, dedupe_key)
    VALUES (r.user_id, v_uid, 'reply_like', v_text, v_short, v_data, 'reply-like:' || r.id)
    ON CONFLICT (dedupe_key) DO UPDATE SET actor_id = excluded.actor_id, title = excluded.title, body = excluded.body,
      created_at = clock_timestamp(), read_at = NULL;
    IF NOT v_unread AND EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = r.user_id) THEN
      INSERT INTO public.push_outbox (kind, user_id, actor_id, title, body, data, dedupe_key)
      VALUES ('reply_like', r.user_id, v_uid, v_text, v_short, v_data, 'reply-like:' || r.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24'))
      ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
  END IF;
  RETURN jsonb_build_object('liked', coalesce(p_on, false), 'count', v_count);
END
$$;

-- as in Stage 172, with 'reply_like' under the switch for likes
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
            WHEN 'post_like' THEN coalesce(s.post_like, true) WHEN 'reply_like' THEN coalesce(s.post_like, true)
            WHEN 'post_hidden' THEN true
            ELSE coalesce(s.order_updates, true) END
  ), '[]'::jsonb));
END
$$;

-- ---------------------------------------------------------------- admin: close a topic, recommend a book

CREATE OR REPLACE FUNCTION public.reading_admin_post_close(p_post_id uuid, p_closed boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_admin uuid := public._reading_require_admin();
BEGIN
  IF p_closed IS NULL THEN RAISE EXCEPTION 'Invalid value' USING errcode = '22023'; END IF;
  UPDATE public.reading_posts SET replies_closed_at = CASE WHEN p_closed THEN coalesce(replies_closed_at, clock_timestamp()) END,
      replies_closed_by = CASE WHEN p_closed THEN v_admin END
   WHERE id = p_post_id AND status <> 'removed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('closed', p_closed);
END
$$;

-- the forum page of the admin: newest topics first
CREATE OR REPLACE FUNCTION public.reading_admin_posts(p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50); v_items jsonb; v_count integer;
BEGIN
  PERFORM public._reading_require_admin();
  WITH page AS (
    SELECT p FROM public.reading_posts p WHERE p.status <> 'removed' AND (p_before IS NULL OR p.created_at < p_before)
    ORDER BY p.created_at DESC LIMIT v_limit + 1
  )
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('id', (page.p).id, 'author', private.reading_name((page.p).user_id),
      'topic', (page.p).topic, 'text', left(regexp_replace(coalesce(nullif((page.p).title, ''), (page.p).body), '\s+', ' ', 'g'), 160),
      'createdAt', (page.p).created_at, 'hidden', (page.p).status = 'hidden', 'closed', (page.p).replies_closed_at IS NOT NULL,
      'replyCount', (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = (page.p).id AND r.status = 'visible'))
    ORDER BY (page.p).created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_recommended()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(r.edition_id ORDER BY r.created_at) FROM public.reading_recommended r), '[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_admin_recommend_set(p_edition_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  IF p_on IS NULL OR NOT EXISTS (SELECT 1 FROM public.reading_editions e WHERE e.id = p_edition_id) THEN
    RAISE EXCEPTION 'Book not found' USING errcode = 'P0002';
  END IF;
  IF p_on THEN
    INSERT INTO public.reading_recommended (edition_id) VALUES (p_edition_id) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.reading_recommended WHERE edition_id = p_edition_id;
  END IF;
  RETURN jsonb_build_object('recommended', p_on);
END
$$;

-- ---------------------------------------------------------------- the reading book list: orders and highlights

CREATE OR REPLACE FUNCTION private.reading_shelf_refresh()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_reads text[]; v_popular text[]; v_likes text[];
BEGIN
  -- readers of the last 30 days; the hashes are only counted, never read
  v_reads := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT s.edition_id, count(*) AS n FROM private.reading_view_sessions s
          WHERE s.day > (now() AT TIME ZONE 'utc')::date - 30 GROUP BY s.edition_id) v ON v.edition_id = e.id
    LEFT JOIN public.reading_view_stats t ON t.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, coalesce(t.total_readers, 0) DESC, e.edition_key);
  -- the ribbon needs real readers: at least ten reads in the thirty days, and never more than ten books
  v_popular := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT s.edition_id, count(*) AS n FROM private.reading_view_sessions s
          WHERE s.day > (now() AT TIME ZONE 'utc')::date - 30 GROUP BY s.edition_id HAVING count(*) >= 10) v ON v.edition_id = e.id
    LEFT JOIN public.reading_view_stats t ON t.edition_id = e.id
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, coalesce(t.total_readers, 0) DESC, e.edition_key
    LIMIT 10);
  v_likes := ARRAY(
    SELECT e.edition_key FROM public.reading_editions e
    JOIN (SELECT l.edition_key, count(*) AS n FROM public.reading_likes l GROUP BY l.edition_key) v ON v.edition_key = e.edition_key
    WHERE e.status = 'published' AND e.audience = 'public'
    ORDER BY v.n DESC, e.edition_key);
  INSERT INTO private.reading_shelf_cache (id, popular, read_order, like_order, computed_at)
  VALUES (true, v_popular, v_reads, v_likes, now())
  ON CONFLICT (id) DO UPDATE SET popular = excluded.popular, read_order = excluded.read_order, like_order = excluded.like_order,
    computed_at = excluded.computed_at;
END
$$;

-- what the list needs besides the books themselves: only which books and in what order, never a number. Today's book is
-- chosen at the first call of the Istanbul day: the recommended one that has waited longest.
CREATE OR REPLACE FUNCTION public.reading_shelf_marks()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_day date := (now() AT TIME ZONE 'Europe/Istanbul')::date; v_today text; c private.reading_shelf_cache; v_recommended text[];
  v_open text[];
BEGIN
  SELECT * INTO c FROM private.reading_shelf_cache;
  IF NOT FOUND OR c.computed_at < now() - interval '2 hours' THEN
    PERFORM private.reading_shelf_refresh();
    SELECT * INTO c FROM private.reading_shelf_cache;
  END IF;
  -- newest recommendation first
  v_recommended := ARRAY(SELECT e.edition_key FROM public.reading_recommended r JOIN public.reading_editions e ON e.id = r.edition_id
    WHERE e.status = 'published' AND e.audience = 'public' ORDER BY r.created_at DESC, e.edition_key);
  -- a locked book cannot be opened, so it is never the book of the day
  v_open := ARRAY(SELECT e.edition_key FROM public.reading_recommended r JOIN public.reading_editions e ON e.id = r.edition_id
    WHERE e.status = 'published' AND e.audience = 'public' AND NOT e.locked ORDER BY r.created_at, e.edition_key);
  SELECT d.edition_key INTO v_today FROM private.reading_daily_pick d WHERE d.day = v_day;
  IF v_today IS NULL OR NOT (v_today = ANY (v_open)) THEN
    SELECT k.key INTO v_today FROM unnest(v_open) WITH ORDINALITY AS k(key, n)
     ORDER BY (SELECT max(d.day) FROM private.reading_daily_pick d WHERE d.edition_key = k.key AND d.day < v_day) NULLS FIRST, k.n
     LIMIT 1;
    IF v_today IS NOT NULL THEN
      INSERT INTO private.reading_daily_pick (day, edition_key) VALUES (v_day, v_today)
      ON CONFLICT (day) DO UPDATE SET edition_key = excluded.edition_key;
      DELETE FROM private.reading_daily_pick WHERE day < v_day - 400;
    END IF;
  END IF;
  RETURN jsonb_build_object('recommended', to_jsonb(v_recommended), 'today', v_today, 'popular', to_jsonb(c.popular),
    'reads', to_jsonb(c.read_order), 'likes', to_jsonb(c.like_order));
END
$$;

SELECT private.reading_shelf_refresh();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('reading-shelf-refresh', '17 * * * *', 'SELECT private.reading_shelf_refresh()');
  END IF;
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_thread', 'reading_reply_like_set', 'reading_sender_claim',
        'reading_admin_post_close', 'reading_admin_posts', 'reading_admin_recommended', 'reading_admin_recommend_set', 'reading_shelf_marks']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_reply_open', 'reading_post_json', 'reading_reply_json', 'reading_shelf_refresh']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname = 'reading_sender_claim' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname IN ('reading_thread', 'reading_shelf_marks') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
