-- Takes Stage 178B away again. Drafts are lost, and the new post types become the older topics. Recommendations keep their
-- text and photo but lose the chosen shop book and typed names. No text is cut: a post or answer longer than 2000
-- characters stays, and only new writing is held to the older limit.
BEGIN;

DROP FUNCTION IF EXISTS public.reading_post_add(text, text, text, text, text, boolean, text, bigint, text, text);
DROP FUNCTION IF EXISTS public.reading_post_edit(uuid, text, text, text, boolean, text, boolean);
DROP FUNCTION IF EXISTS public.reading_thread(uuid, timestamptz, uuid, integer, uuid, boolean);
DROP FUNCTION IF EXISTS public.reading_reply_get(uuid);
DROP FUNCTION IF EXISTS public.reading_admin_text(text, uuid);
DROP FUNCTION IF EXISTS public.reading_drafts_list();
DROP FUNCTION IF EXISTS public.reading_draft_get(uuid);
DROP FUNCTION IF EXISTS public.reading_draft_save(uuid, text, text, text, text, boolean, text, bigint, text, text);
DROP FUNCTION IF EXISTS public.reading_draft_delete(uuid);

-- the functions as they were
CREATE OR REPLACE FUNCTION private.reading_norm(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT regexp_replace(
    regexp_replace(lower(translate(coalesce(p, ''), 'İI', 'ii')), U&'[\0640\064B-\065F\0670\00AD\200B-\200F\2060\FEFF]', '', 'g'),
    '(.)\1{2,}', '\1', 'g')
$function$;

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
    'question', p.is_question, 'helpfulReplyId', p.helpful_reply_id, 'source', p.source, 'hidden', p.status = 'hidden', 'hiddenByAdmin', p.status = 'hidden' AND p.hidden_by_admin,
    'closed', p.replies_closed_at IS NOT NULL)
$function$;

CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_edition_key text DEFAULT NULL::text, p_image_path text DEFAULT NULL::text, p_question boolean DEFAULT false, p_source text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_question boolean DEFAULT NULL::boolean, p_source text DEFAULT NULL::text, p_remove_image boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_reply_edit(p_reply_id uuid, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_thread(p_post_id uuid, p_after_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_focus uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_feed(p_topic text DEFAULT NULL::text, p_following boolean DEFAULT false, p_seed integer DEFAULT 0, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_posts_list(p_topic text DEFAULT NULL::text, p_following boolean DEFAULT false, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_member_posts(p_member_key uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_posts_by_ids(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF coalesce(array_length(p_ids, 1), 0) > 50 THEN RAISE EXCEPTION 'Too many posts' USING errcode = '22023'; END IF;
  RETURN jsonb_build_object('items', coalesce((
    SELECT jsonb_agg(private.reading_post_json(p, v_uid) ORDER BY array_position(p_ids, p.id))
    FROM public.reading_posts p
    WHERE p.id = ANY (p_ids) AND p.status = 'visible' AND p.user_id NOT IN (SELECT private.reading_hidden(v_uid))), '[]'::jsonb));
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_saved_posts(p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.reading_admin_report_cards(p_open boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((SELECT jsonb_agg(card ORDER BY at DESC) FROM (
    WITH r AS (
      SELECT x.id, x.target_type AS kind, x.target_id AS target, x.reporter_id, x.author_id, x.author_name, x.snapshot, x.reason, x.note, x.status,
             x.created_at, x.resolved_at, NULL::text AS edition_key
        FROM public.reading_reports x WHERE (x.status = 'open') = coalesce(p_open, true)
      UNION ALL
      SELECT x.id, 'comment', coalesce(x.comment_id, x.id), x.reporter_id, x.author_id, x.author_name, x.snapshot, x.reason, x.note, x.status,
             x.created_at, x.resolved_at, x.edition_key
        FROM public.reading_comment_reports x WHERE (x.status = 'open') = coalesce(p_open, true)
    ), g AS (
      SELECT kind, target, max(created_at) AS at,
        (array_agg(id ORDER BY created_at DESC))[1] AS report_id,
        (array_agg(author_id ORDER BY created_at DESC))[1] AS author_id,
        (array_agg(author_name ORDER BY created_at DESC))[1] AS author_name,
        (array_agg(snapshot ORDER BY created_at DESC))[1] AS snapshot,
        (array_agg(status ORDER BY resolved_at DESC NULLS LAST, created_at DESC))[1] AS status,
        (array_agg(edition_key ORDER BY created_at DESC))[1] AS edition_key,
        jsonb_agg(jsonb_build_object('reason', reason, 'note', note, 'createdAt', created_at,
          'reporter', CASE WHEN reporter_id IS NULL THEN NULL ELSE private.reading_name(reporter_id) END) ORDER BY created_at DESC) AS reasons
        FROM r GROUP BY kind, target
    )
    SELECT g.at, jsonb_build_object('kind', g.kind, 'target', g.target, 'reportId', g.report_id, 'author', g.author_name,
      'body', g.snapshot, 'status', g.status, 'createdAt', g.at, 'reasons', g.reasons,
      'title', CASE g.kind WHEN 'post' THEN 'سۆھبەت يازمىسى' WHEN 'reply' THEN 'سۆھبەت ئىنكاسى' WHEN 'member' THEN 'ئەزا بېتى'
        ELSE coalesce((SELECT public._reading_meta(e)->>'title' FROM public.reading_editions e WHERE e.edition_key = g.edition_key), g.edition_key) END,
      'exists', CASE g.kind
          WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = g.target AND p.status IN ('visible', 'hidden'))
          WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = g.target AND p.status IN ('visible', 'hidden'))
          WHEN 'comment' THEN EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = g.target AND c.status IN ('visible', 'hidden'))
          ELSE g.author_id IS NOT NULL END,
      'hidden', CASE g.kind
          WHEN 'post' THEN EXISTS (SELECT 1 FROM public.reading_posts p WHERE p.id = g.target AND p.status = 'hidden')
          WHEN 'reply' THEN EXISTS (SELECT 1 FROM public.reading_post_replies p WHERE p.id = g.target AND p.status = 'hidden')
          WHEN 'comment' THEN EXISTS (SELECT 1 FROM public.reading_comments c WHERE c.id = g.target AND c.status = 'hidden')
          ELSE false END,
      'image', CASE WHEN g.kind = 'post' THEN (SELECT p.image_path FROM public.reading_posts p WHERE p.id = g.target AND p.status <> 'removed') END,
      'photo', CASE WHEN g.kind = 'member' THEN (SELECT m.photo_path FROM public.reading_member_profiles m WHERE m.user_id = g.author_id) END,
      'hasBio', g.kind = 'member' AND EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = g.author_id AND m.bio <> ''),
      'authorExists', g.author_id IS NOT NULL,
      'banned', (SELECT jsonb_build_object('until', b.expires_at) FROM public.reading_comment_bans b
                  WHERE b.user_id = g.author_id AND (b.expires_at IS NULL OR b.expires_at > clock_timestamp()))) AS card
    FROM g ORDER BY g.at DESC LIMIT 100) x), '[]'::jsonb);
END
$function$;

DROP FUNCTION IF EXISTS private.reading_post_card(public.reading_posts, uuid);
DROP FUNCTION IF EXISTS private.reading_reply_card(public.reading_post_replies, uuid, uuid, boolean);
DROP FUNCTION IF EXISTS private.reading_recommendation(text, text, bigint, text, text);
DROP FUNCTION IF EXISTS private.reading_post_text(text, integer);
DROP FUNCTION IF EXISTS private.reading_body_max(uuid);
DROP FUNCTION IF EXISTS private.reading_topic_for(text, boolean);
DROP FUNCTION IF EXISTS private.reading_squeeze(text);

UPDATE public.reading_posts SET topic = CASE WHEN topic IN ('review', 'recommend') THEN 'books' WHEN topic IN ('poem', 'creative') THEN 'language' ELSE 'other' END
 WHERE topic IN ('poem', 'article', 'review', 'opinion', 'creative', 'recommend', 'free');
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_topic_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_topic_check CHECK (topic IN ('books', 'history', 'language', 'other', 'verse', 'sayings'));

-- the older limit comes back on the tables only if nothing longer was written
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_posts WHERE char_length(body) > 2000) THEN
    ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_body_check;
    ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_body_check CHECK (char_length(body) BETWEEN 1 AND 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.reading_post_replies WHERE char_length(body) > 2000) THEN
    ALTER TABLE public.reading_post_replies DROP CONSTRAINT IF EXISTS reading_post_replies_body_check;
    ALTER TABLE public.reading_post_replies ADD CONSTRAINT reading_post_replies_body_check CHECK (char_length(body) BETWEEN 1 AND 2000);
  END IF;
END
$$;

ALTER TABLE public.reading_posts DROP COLUMN IF EXISTS rec_book_id, DROP COLUMN IF EXISTS rec_title, DROP COLUMN IF EXISTS rec_author;
DROP TABLE IF EXISTS public.reading_drafts;

-- the recreated functions start with no rights of their own; give back what they had
REVOKE ALL ON FUNCTION public.reading_post_add(text,text,text,text,text,boolean,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_add(text,text,text,text,text,boolean,text) TO authenticated;
REVOKE ALL ON FUNCTION public.reading_post_edit(uuid,text,text,text,boolean,text,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_edit(uuid,text,text,text,boolean,text,boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.reading_thread(uuid,timestamptz,uuid,integer,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_thread(uuid,timestamptz,uuid,integer,uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
