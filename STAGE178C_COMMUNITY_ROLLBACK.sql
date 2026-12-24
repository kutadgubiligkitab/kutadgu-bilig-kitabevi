-- Takes Stage 178C away again. The «تاللانغان» marks and the quoted parts are lost; every post and answer stays.
BEGIN;

DROP FUNCTION IF EXISTS public.reading_reply_add(uuid, text, uuid, text);
DROP FUNCTION IF EXISTS public.reading_admin_post_select(uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_selected_posts(timestamptz, integer);

-- the functions as they were
CREATE OR REPLACE FUNCTION private.reading_post_json(p reading_posts, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT jsonb_build_object('id', p.id, 'author', private.reading_person(p.user_id),
    'topic', private.reading_topic_for(p.topic, private.reading_feature('types', p_viewer)), 'title', p.title, 'body', p.body,
    'book', private.reading_book_card(p.edition_key), 'createdAt', p.created_at, 'edited', p.edited_at IS NOT NULL,
    'mine', coalesce(p.user_id = p_viewer, false),
    'editable', coalesce(p.user_id = p_viewer AND (p.created_at > clock_timestamp() - interval '15 minutes' OR private.reading_feature('long_text', p_viewer)), false),
    'replyCount', (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = p.id AND r.status = 'visible'
                   AND r.user_id NOT IN (SELECT private.reading_hidden(p_viewer))),
    'likeCount', (SELECT count(*) FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.active),
    'liked', EXISTS (SELECT 1 FROM public.reading_post_likes l WHERE l.post_id = p.id AND l.user_id = p_viewer AND l.active),
    'saved', EXISTS (SELECT 1 FROM public.reading_post_saves s WHERE s.post_id = p.id AND s.user_id = p_viewer),
    'image', (SELECT jsonb_build_object('path', i.path, 'width', i.width, 'height', i.height) FROM public.reading_post_images i
              WHERE i.path = p.image_path AND i.approved),
    'question', p.is_question, 'helpfulReplyId', p.helpful_reply_id, 'source', p.source, 'hidden', p.status = 'hidden', 'hiddenByAdmin', p.status = 'hidden' AND p.hidden_by_admin,
    'closed', p.replies_closed_at IS NOT NULL,
    'recommendation', private.reading_recommendation(p.topic, p.edition_key, p.rec_book_id, p.rec_title, p.rec_author))
$function$;

CREATE OR REPLACE FUNCTION private.reading_reply_json(r reading_post_replies, p_viewer uuid, p_owner uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT jsonb_build_object('id', r.id, 'author', private.reading_person(r.user_id), 'body', r.body, 'createdAt', r.created_at,
    'edited', r.edited_at IS NOT NULL, 'mine', coalesce(r.user_id = p_viewer, false), 'hidden', r.status = 'hidden', 'hiddenByAdmin', r.status = 'hidden' AND r.hidden_by_admin,
    'editable', coalesce(r.user_id = p_viewer AND r.status = 'visible' AND r.created_at > clock_timestamp() - interval '15 minutes', false),
    'owner', r.user_id = p_owner,
    'likeCount', (SELECT count(*) FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.active),
    'liked', EXISTS (SELECT 1 FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.user_id = p_viewer AND l.active),
    'quote', CASE WHEN r.reply_to_id IS NULL THEN NULL ELSE coalesce(
        (SELECT jsonb_build_object('id', q.id, 'name', private.reading_name(q.user_id), 'text', left(regexp_replace(q.body, '\s+', ' ', 'g'), 80))
           FROM public.reading_post_replies q WHERE q.id = r.reply_to_id AND q.status = 'visible'
             AND q.user_id NOT IN (SELECT private.reading_hidden(p_viewer))),
        jsonb_build_object('id', r.reply_to_id, 'deleted', true)) END)
$function$;

CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_question boolean DEFAULT NULL::boolean, p_source text DEFAULT NULL::text, p_remove_image boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; v_title text; v_body text; v_source text; v_question boolean;
  v_types boolean; v_topic text;
BEGIN
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.user_id = v_uid AND x.status = 'visible' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p.created_at <= clock_timestamp() - interval '15 minutes' AND NOT private.reading_feature('long_text', v_uid) THEN
    RAISE EXCEPTION 'Too late to edit' USING errcode = 'P0607';
  END IF;
  v_types := private.reading_feature('types', v_uid);
  v_topic := coalesce(nullif(p_topic, ''), p.topic);
  -- the app sends back the topic as it was shown to it: that is not a change
  IF v_topic = private.reading_topic_for(p.topic, v_types) THEN v_topic := p.topic; END IF;
  IF v_topic <> p.topic THEN
    -- a recommendation stays one, and nothing else becomes one: its book is chosen when it is written
    IF v_topic = 'recommend' OR p.topic = 'recommend'
       OR NOT (CASE WHEN v_types THEN v_topic IN ('poem', 'article', 'review', 'opinion', 'creative', 'verse', 'sayings', 'free')
                    ELSE v_topic IN ('books', 'history', 'language', 'other', 'verse', 'sayings') END) THEN
      RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
    END IF;
  END IF;
  v_title := coalesce(btrim(regexp_replace(p_title, '\s+', ' ', 'g')), p.title);
  IF v_title <> '' AND v_title <> p.title THEN v_title := private.reading_clean_text(v_title, 100); END IF;
  -- a long post stays editable even if long text is switched off again
  v_body := private.reading_post_text(p_body, greatest(private.reading_body_max(v_uid), char_length(p.body)));
  v_source := coalesce(btrim(regexp_replace(p_source, '\s+', ' ', 'g')), p.source);
  IF v_topic <> 'verse' THEN v_source := ''; END IF;
  IF v_source <> '' THEN v_source := private.reading_clean_text(v_source, 200); END IF;
  v_question := coalesce(p_question, p.is_question);
  UPDATE public.reading_posts SET topic = v_topic, title = v_title, body = v_body, source = v_source, is_question = v_question,
    helpful_reply_id = CASE WHEN v_question THEN helpful_reply_id END,
    -- the photo of a recommended book is the book, so it stays
    image_path = CASE WHEN coalesce(p_remove_image, false) AND p.topic <> 'recommend' THEN NULL ELSE image_path END,
    edited_at = clock_timestamp() WHERE id = p.id;
  RETURN jsonb_build_object('result', 'ok');
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_posts(p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_reply_add(p_post_id uuid, p_body text, p_reply_to uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
  v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));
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
$function$;

DROP INDEX IF EXISTS public.reading_posts_selected_idx;
ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS selected_at, DROP COLUMN IF EXISTS selected_by;
ALTER TABLE public.reading_post_replies DROP COLUMN IF EXISTS quote_text;

-- the recreated function starts with no rights of its own; give back what it had
REVOKE ALL ON FUNCTION public.reading_reply_add(uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_reply_add(uuid,text,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
