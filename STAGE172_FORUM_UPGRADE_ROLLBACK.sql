-- Undoes Stage 172. Run it only after the app and the website are back on the versions that do not use Stage 172.
--
-- It removes what Stage 172 added (likes, saved posts, post pictures' records, question marks, source lines, what was cleared
-- under the bell) and puts the Stage 169 functions and rules back. No post or reply is deleted, but posts written after
-- Stage 172 are adjusted to fit the old rules: a post without a title gets its first line as title, the two new topics become
-- «باشقا», and a text that is hidden for review stays out of sight (marked removed).
-- The picture files stay in the 'reading-post-images' bucket: Supabase does not let SQL delete stored files. Delete the
-- bucket in the dashboard if wanted.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.reading_post_likes') IS NULL THEN RAISE EXCEPTION 'Stage 172 is not applied'; END IF;
END
$$;

-- ---------------------------------------------------------------- fit newer rows into the old rules

UPDATE public.reading_posts SET title = left(btrim(regexp_replace(body, '\s+', ' ', 'g')), 100) WHERE title = '';
UPDATE public.reading_posts SET topic = 'other' WHERE topic IN ('verse', 'sayings');
UPDATE public.reading_posts SET status = 'removed' WHERE status = 'hidden';
UPDATE public.reading_post_replies SET status = 'removed' WHERE status = 'hidden';
DELETE FROM public.reading_notices WHERE kind IN ('post_like', 'post_hidden');
DELETE FROM public.push_outbox WHERE kind IN ('post_like', 'post_hidden');

ALTER TABLE public.reading_posts ALTER COLUMN title DROP DEFAULT;
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_title_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_title_check CHECK (char_length(title) BETWEEN 1 AND 100);
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_topic_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_topic_check CHECK (topic IN ('books', 'history', 'language', 'other'));
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_status_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_status_check CHECK (status IN ('visible', 'removed'));
ALTER TABLE public.reading_post_replies DROP CONSTRAINT IF EXISTS reading_post_replies_status_check;
ALTER TABLE public.reading_post_replies ADD CONSTRAINT reading_post_replies_status_check CHECK (status IN ('visible', 'removed'));
ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check
  CHECK (kind IN ('reply', 'post_reply', 'follow_post', 'follow', 'author_book'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check
  CHECK (kind IN ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book'));

-- ---------------------------------------------------------------- functions

DROP FUNCTION IF EXISTS public.reading_post_add(text, text, text, text, text, boolean, text);
DROP FUNCTION IF EXISTS public.reading_post_edit(uuid, text, text, text, boolean, text, boolean);
DROP FUNCTION IF EXISTS public.reading_feed(text, boolean, integer, integer);
DROP FUNCTION IF EXISTS public.reading_posts_by_ids(uuid[]);
DROP FUNCTION IF EXISTS public.reading_post_image_begin();
DROP FUNCTION IF EXISTS public.reading_post_image_approve(text, integer, integer);
DROP FUNCTION IF EXISTS public.reading_post_helpful_set(uuid, uuid);
DROP FUNCTION IF EXISTS public.reading_post_like_set(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_post_save_set(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_saved_posts(timestamptz, integer);
DROP FUNCTION IF EXISTS public.reading_bell_list(text, boolean, timestamptz, integer);
DROP FUNCTION IF EXISTS public.reading_notice_delete(uuid);
DROP FUNCTION IF EXISTS public.reading_notices_clear();
DROP FUNCTION IF EXISTS public.reading_bell_state_get();
DROP FUNCTION IF EXISTS public.reading_bell_state_set(date, date[]);
DROP FUNCTION IF EXISTS public.reading_sender_post_orphans();
DROP FUNCTION IF EXISTS private.reading_post_orphan_files();
DROP FUNCTION IF EXISTS private.reading_auto_hide(text, uuid);
DROP FUNCTION IF EXISTS private.reading_bell_json(uuid);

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

-- ---------------------------------------------------------------- columns and tables of Stage 172

ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS image_path, DROP COLUMN IF EXISTS is_question,
  DROP COLUMN IF EXISTS helpful_reply_id, DROP COLUMN IF EXISTS source;
ALTER TABLE public.push_settings DROP COLUMN IF EXISTS post_like;
DROP TABLE IF EXISTS public.reading_post_likes;
DROP TABLE IF EXISTS public.reading_post_saves;
DROP TABLE IF EXISTS public.reading_post_images;
DROP TABLE IF EXISTS public.reading_bell_state;

-- ---------------------------------------------------------------- privileges of the two functions created again

REVOKE ALL ON FUNCTION public.reading_post_add(text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_add(text, text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.reading_post_edit(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_edit(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
