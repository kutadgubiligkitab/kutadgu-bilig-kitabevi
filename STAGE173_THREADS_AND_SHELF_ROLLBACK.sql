-- Rollback of Stage 173. The functions it replaced are put back as Stage 172 left them.
-- Deleted by this rollback: likes on replies, which books were recommended and picked, the closed state of topics, and the
-- notices about reply likes. Posts, replies, books, accounts and reading records are not touched.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'reading-shelf-refresh';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS reading_post_replies_open ON public.reading_post_replies;
DROP FUNCTION IF EXISTS private.reading_reply_open();
DROP FUNCTION IF EXISTS public.reading_shelf_marks();
DROP FUNCTION IF EXISTS private.reading_shelf_refresh();
DROP FUNCTION IF EXISTS public.reading_admin_recommend_set(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_admin_recommended();
DROP FUNCTION IF EXISTS public.reading_admin_posts(timestamptz, integer);
DROP FUNCTION IF EXISTS public.reading_admin_post_close(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_reply_like_set(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_thread(uuid, timestamptz, uuid, integer, uuid);
DROP FUNCTION IF EXISTS private.reading_reply_json(public.reading_post_replies, uuid, uuid);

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

DELETE FROM public.reading_notices WHERE kind = 'reply_like';
ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden'));
DELETE FROM public.push_outbox WHERE kind = 'reply_like';
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book',
    'post_like', 'post_hidden'));

ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS replies_closed_by;
ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS replies_closed_at;

DROP TABLE IF EXISTS public.reading_reply_likes;
DROP TABLE IF EXISTS public.reading_recommended;
DROP TABLE IF EXISTS private.reading_daily_pick;
DROP TABLE IF EXISTS private.reading_shelf_cache;
DROP INDEX IF EXISTS private.reading_view_sessions_day_idx;

NOTIFY pgrst, 'reload schema';

COMMIT;
