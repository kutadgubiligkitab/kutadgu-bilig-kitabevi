-- Undoes Stage 178A. Removes only what that stage added. What is lost: report notes, the four new report reasons
-- (kept as "other"), bans that have an end (bans without one stay), the rules text and the feature switches.
-- A text the shop had hidden stays hidden (book comments, which could not be hidden before, are removed).

BEGIN;

DROP FUNCTION IF EXISTS public.reading_forum_config();
DROP FUNCTION IF EXISTS public.reading_admin_report_cards(boolean);
DROP FUNCTION IF EXISTS public.reading_admin_moderate(text, uuid, text);
DROP FUNCTION IF EXISTS public.reading_admin_ban(text, uuid, integer);
DROP FUNCTION IF EXISTS public.reading_admin_forum_settings();
DROP FUNCTION IF EXISTS public.reading_admin_feature_set(text, text);
DROP FUNCTION IF EXISTS public.reading_admin_rules_save(text, boolean);
DROP FUNCTION IF EXISTS public.reading_rules_accept(text, integer);
DROP FUNCTION IF EXISTS public.reading_report(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.reading_comment_report(uuid, text, text);
DROP FUNCTION IF EXISTS private.reading_report_add(uuid, text, uuid, uuid, text, text, text);

UPDATE public.reading_reports SET reason = 'other' WHERE reason IN ('political', 'factional', 'insult');
UPDATE public.reading_comment_reports SET reason = 'other' WHERE reason IN ('political', 'factional', 'insult');
UPDATE public.reading_reports SET status = 'removed' WHERE status = 'hidden';
UPDATE public.reading_comment_reports SET status = 'removed' WHERE status = 'hidden';
UPDATE public.reading_comments SET status = 'removed' WHERE status = 'hidden';
DELETE FROM public.reading_comment_bans WHERE expires_at IS NOT NULL;

CREATE OR REPLACE FUNCTION private.reading_may_post(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = p_user AND m.rules_accepted_at IS NOT NULL AND m.display_name IS NOT NULL) THEN
    RAISE EXCEPTION 'Rules not accepted' USING errcode = 'P0601';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = p_user) THEN RAISE EXCEPTION 'Posting is not allowed' USING errcode = 'P0602'; END IF;
END
$function$
;
CREATE OR REPLACE FUNCTION public.reading_rules_accept(p_display_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); v_name text := private.reading_check_name(p_display_name);
BEGIN
  INSERT INTO public.reading_member_profiles AS m (user_id, display_name, rules_accepted_at) VALUES (v_uid, v_name, now())
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, rules_accepted_at = coalesce(m.rules_accepted_at, now()), updated_at = now();
  RETURN private.reading_profile_json(v_uid);
END
$function$
;
CREATE OR REPLACE FUNCTION private.reading_report_add(p_reporter uuid, p_type text, p_target uuid, p_author uuid, p_snapshot text, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_report(p_type text, p_target uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_comment_report(p_comment_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_avatar_upload_ok(p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_key uuid := public.reading_my_member_key();
BEGIN
  IF v_key IS NULL OR p_name !~ ('^' || v_key::text || '/[A-Za-z0-9-]{8,60}\.jpg$') THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.reading_comment_bans b WHERE b.user_id = auth.uid()) THEN RETURN false; END IF;
  RETURN (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'reading-avatars' AND o.name LIKE v_key::text || '/%') < 10;
END
$function$
;
CREATE OR REPLACE FUNCTION public.reading_post_like_set(p_post_id uuid, p_on boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_reply_like_set(p_reply_id uuid, p_on boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION private.reading_post_json(p reading_posts, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION private.reading_reply_json(r reading_post_replies, p_viewer uuid, p_owner uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_admin_bans()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('userId', b.user_id, 'name', b.display_name, 'createdAt', b.created_at) ORDER BY b.created_at DESC)
    FROM public.reading_comment_bans b), '[]'::jsonb);
END
$function$
;
CREATE OR REPLACE FUNCTION public.reading_admin_reports(p_open boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.reading_admin_resolve_report(p_report_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$
;

REVOKE ALL ON FUNCTION public.reading_rules_accept(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_report(text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_comment_report(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.reading_report_add(uuid, text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_rules_accept(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reading_report(text, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reading_comment_report(uuid, text) TO authenticated;

DROP FUNCTION IF EXISTS private.reading_feature(text, uuid);
DROP FUNCTION IF EXISTS private.reading_is_banned(uuid);

ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_reason_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_reason_check
  CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked'));
ALTER TABLE public.reading_comment_reports DROP CONSTRAINT IF EXISTS reading_comment_reports_reason_check;
ALTER TABLE public.reading_comment_reports ADD CONSTRAINT reading_comment_reports_reason_check
  CHECK (reason IN ('spam', 'abuse', 'hate', 'sexual', 'violence', 'privacy', 'other', 'blocked'));
ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_status_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_status_check CHECK (status IN ('open', 'removed', 'banned', 'dismissed'));
ALTER TABLE public.reading_comment_reports DROP CONSTRAINT IF EXISTS reading_comment_reports_status_check;
ALTER TABLE public.reading_comment_reports ADD CONSTRAINT reading_comment_reports_status_check CHECK (status IN ('open', 'removed', 'banned', 'dismissed'));
ALTER TABLE public.reading_comments DROP CONSTRAINT IF EXISTS reading_comments_status_check;
ALTER TABLE public.reading_comments ADD CONSTRAINT reading_comments_status_check CHECK (status IN ('visible', 'removed'));

ALTER TABLE public.reading_member_profiles DROP COLUMN IF EXISTS rules_version;
ALTER TABLE public.reading_comment_bans DROP COLUMN IF EXISTS expires_at;
ALTER TABLE public.reading_reports DROP COLUMN IF EXISTS note;
ALTER TABLE public.reading_comment_reports DROP COLUMN IF EXISTS note;
ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS hidden_by_admin;
ALTER TABLE public.reading_post_replies DROP COLUMN IF EXISTS hidden_by_admin;
DROP TABLE IF EXISTS public.reading_forum_rules;
DROP TABLE IF EXISTS public.reading_forum_features;

NOTIFY pgrst, 'reload schema';

COMMIT;
