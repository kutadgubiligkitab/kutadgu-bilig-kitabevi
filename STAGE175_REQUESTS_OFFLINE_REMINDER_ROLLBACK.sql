-- Undoes STAGE175_REQUESTS_OFFLINE_REMINDER.sql. Book requests and their notifications are removed with the new tables;
-- nothing that existed before is touched.
BEGIN;

DELETE FROM public.reading_notices WHERE kind = 'request_added';
DELETE FROM public.push_outbox WHERE kind = 'request_added';

ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book',
    'post_like', 'post_hidden', 'reply_like'));

DROP FUNCTION IF EXISTS public.reading_request_add(text, text);
DROP FUNCTION IF EXISTS public.reading_admin_requests();
DROP FUNCTION IF EXISTS public.reading_admin_request_merge(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_admin_request_reject(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_request_added(uuid, text);
DROP FUNCTION IF EXISTS public.reading_download_manifest(text);
DROP FUNCTION IF EXISTS public.reading_download_pages(text, text[]);
DROP FUNCTION IF EXISTS public.reading_download_status(text[]);
DROP FUNCTION IF EXISTS public.reading_progress_sync(text, integer, integer, integer[], timestamptz);
DROP FUNCTION IF EXISTS private.reading_request_key(text);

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

DROP FUNCTION IF EXISTS private.reading_download_full(uuid, text);
DROP TABLE IF EXISTS public.reading_downloads;
DROP TABLE IF EXISTS public.reading_request_aliases;
DROP TABLE IF EXISTS public.reading_book_requests;
DROP TABLE IF EXISTS public.reading_request_groups;

NOTIFY pgrst, 'reload schema';

COMMIT;
