-- Stage 181. Needs Stage 178. Safe to run again.
-- A writer in «سۆھبەت» may choose a font and a soft card colour for a post. Both are kept on the post and on an unfinished
-- one; empty means «use the default», which the app chooses by the kind of post. The choice is a switch like the other
-- Stage 178 parts, for the shop's own accounts only at first.
BEGIN;

ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS font text, ADD COLUMN IF NOT EXISTS card_color text;
ALTER TABLE public.reading_drafts ADD COLUMN IF NOT EXISTS font text, ADD COLUMN IF NOT EXISTS card_color text;
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_font_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_font_check CHECK (font IN ('normal', 'book', 'calligraphy'));
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_card_color_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_card_color_check CHECK (card_color IN ('white', 'green', 'gold', 'blue', 'rose'));
ALTER TABLE public.reading_drafts DROP CONSTRAINT IF EXISTS reading_drafts_font_check;
ALTER TABLE public.reading_drafts ADD CONSTRAINT reading_drafts_font_check CHECK (font IN ('normal', 'book', 'calligraphy'));
ALTER TABLE public.reading_drafts DROP CONSTRAINT IF EXISTS reading_drafts_card_color_check;
ALTER TABLE public.reading_drafts ADD CONSTRAINT reading_drafts_card_color_check CHECK (card_color IN ('white', 'green', 'gold', 'blue', 'rose'));

ALTER TABLE public.reading_forum_features DROP CONSTRAINT IF EXISTS reading_forum_features_feature_check;
ALTER TABLE public.reading_forum_features ADD CONSTRAINT reading_forum_features_feature_check
  CHECK (feature IN ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules', 'style'));
INSERT INTO public.reading_forum_features (feature, mode) VALUES ('style', 'admin') ON CONFLICT (feature) DO NOTHING;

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
    'closed', p.replies_closed_at IS NOT NULL, 'selected', p.selected_at IS NOT NULL AND private.reading_feature('selected', p_viewer),
    'recommendation', private.reading_recommendation(p.topic, p.edition_key, p.rec_book_id, p.rec_title, p.rec_author),
    -- null while the choice is switched off for this reader: the post then looks as every post did before
    'style', CASE WHEN private.reading_feature('style', p_viewer) THEN jsonb_build_object('font', p.font, 'color', p.card_color, 'topic', p.topic) END)
$function$;

-- two more values: the old form must go, or a call would fit both
DROP FUNCTION IF EXISTS public.reading_post_add(text, text, text, text, text, boolean, text, bigint, text, text);
CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_edition_key text DEFAULT NULL::text, p_image_path text DEFAULT NULL::text, p_question boolean DEFAULT false, p_source text DEFAULT NULL::text, p_book_id bigint DEFAULT NULL::bigint, p_rec_title text DEFAULT NULL::text, p_rec_author text DEFAULT NULL::text, p_font text DEFAULT NULL::text, p_card_color text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_body text; v_source text := btrim(regexp_replace(coalesce(p_source, ''), '\s+', ' ', 'g')); v_id uuid; f record;
  v_types boolean; v_topic text := nullif(p_topic, ''); v_book bigint;
  v_font text := nullif(p_font, ''); v_color text := nullif(p_card_color, '');
  v_rec_title text := btrim(regexp_replace(coalesce(p_rec_title, ''), '\s+', ' ', 'g'));
  v_rec_author text := btrim(regexp_replace(coalesce(p_rec_author, ''), '\s+', ' ', 'g'));
BEGIN
  PERFORM pg_advisory_xact_lock(88172, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  v_types := private.reading_feature('types', v_uid);
  IF v_types THEN
    -- choosing a type is optional: nothing chosen is «ئىختىيارىي يازما»
    v_topic := private.reading_topic_for(coalesce(v_topic, 'free'), true);
    IF v_topic NOT IN ('poem', 'article', 'review', 'opinion', 'creative', 'recommend', 'verse', 'sayings', 'free') THEN
      RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
    END IF;
  ELSIF v_topic IS NULL OR v_topic NOT IN ('books', 'history', 'language', 'other', 'verse', 'sayings') THEN
    RAISE EXCEPTION 'Invalid topic' USING errcode = '22023';
  END IF;
  IF v_title <> '' THEN v_title := private.reading_clean_text(v_title, 100); END IF;
  v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));
  IF v_topic <> 'verse' THEN v_source := ''; END IF;
  IF v_source <> '' THEN v_source := private.reading_clean_text(v_source, 200); END IF;
  IF p_edition_key IS NOT NULL AND NOT private.reading_edition_public(p_edition_key) THEN RAISE EXCEPTION 'Book is not public' USING errcode = '42501'; END IF;
  IF v_topic = 'recommend' THEN
    -- exactly one book: from the library, from the shop, or a photo of one we do not have, with its name and author
    IF (p_edition_key IS NOT NULL)::integer + (p_book_id IS NOT NULL)::integer + (p_image_path IS NOT NULL)::integer <> 1 THEN
      RAISE EXCEPTION 'One book is needed' USING errcode = '22023';
    END IF;
    IF p_book_id IS NOT NULL THEN
      SELECT b.id INTO v_book FROM public.books b
       WHERE b.id = p_book_id AND b.submission_status = 'approved' AND b.is_active AND nullif(btrim(b.title), '') IS NOT NULL;
      IF v_book IS NULL THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
    END IF;
    IF p_image_path IS NOT NULL THEN
      v_rec_title := private.reading_clean_text(v_rec_title, 200);
      v_rec_author := private.reading_clean_text(v_rec_author, 200);
    ELSE
      v_rec_title := ''; v_rec_author := '';
    END IF;
  ELSE
    v_rec_title := ''; v_rec_author := '';
  END IF;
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
  -- empty means «use the default»; while the choice is switched off for the writer nothing is kept
  IF NOT private.reading_feature('style', v_uid) THEN v_font := NULL; v_color := NULL; END IF;
  IF v_font NOT IN ('normal', 'book', 'calligraphy') OR v_color NOT IN ('white', 'green', 'gold', 'blue', 'rose') THEN RAISE EXCEPTION 'Invalid style' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key, image_path, is_question, source, rec_book_id, rec_title, rec_author, font, card_color)
  VALUES (v_uid, v_topic, v_title, v_body, p_edition_key, p_image_path, coalesce(p_question, false), v_source, v_book, v_rec_title, v_rec_author, v_font, v_color)
  RETURNING id INTO v_id;
  FOR f IN SELECT follower_id FROM public.reading_follows WHERE followed_id = v_uid LOOP
    PERFORM private.reading_notify(f.follower_id, v_uid, 'follow_post', 'ئەگەشكەن كىشىڭىز يازدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(left(coalesce(nullif(v_title, ''), v_body), 400), '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'post', 'postId', v_id), 'follow-post:' || v_id || ':' || f.follower_id);
  END LOOP;
  RETURN jsonb_build_object('id', v_id);
END
$function$;
REVOKE ALL ON FUNCTION public.reading_post_add(text, text, text, text, text, boolean, text, bigint, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_add(text, text, text, text, text, boolean, text, bigint, text, text, text, text) TO authenticated;

-- two more values: the old form must go, or a call would fit both
DROP FUNCTION IF EXISTS public.reading_post_edit(uuid, text, text, text, boolean, text, boolean);
CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_question boolean DEFAULT NULL::boolean, p_source text DEFAULT NULL::text, p_remove_image boolean DEFAULT false, p_font text DEFAULT NULL::text, p_card_color text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; v_title text; v_body text; v_source text; v_question boolean;
  v_types boolean; v_topic text; v_font text; v_color text;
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
  -- not sent: kept; sent empty: back to the default
  v_font := p.font; v_color := p.card_color;
  IF private.reading_feature('style', v_uid) THEN
    IF p_font IS NOT NULL THEN v_font := nullif(p_font, ''); END IF;
    IF p_card_color IS NOT NULL THEN v_color := nullif(p_card_color, ''); END IF;
    IF v_font NOT IN ('normal', 'book', 'calligraphy') OR v_color NOT IN ('white', 'green', 'gold', 'blue', 'rose') THEN RAISE EXCEPTION 'Invalid style' USING errcode = '22023'; END IF;
  END IF;
  UPDATE public.reading_posts SET topic = v_topic, title = v_title, body = v_body, source = v_source, is_question = v_question,
    helpful_reply_id = CASE WHEN v_question THEN helpful_reply_id END,
    -- the photo of a recommended book is the book, so it stays
    image_path = CASE WHEN coalesce(p_remove_image, false) AND p.topic <> 'recommend' THEN NULL ELSE image_path END,
    font = v_font, card_color = v_color, edited_at = clock_timestamp(), selected_at = NULL, selected_by = NULL WHERE id = p.id;
  RETURN jsonb_build_object('result', 'ok');
END
$function$;
REVOKE ALL ON FUNCTION public.reading_post_edit(uuid, text, text, text, boolean, text, boolean, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_post_edit(uuid, text, text, text, boolean, text, boolean, text, text) TO authenticated;

-- two more values: the old form must go, or a call would fit both
DROP FUNCTION IF EXISTS public.reading_draft_save(uuid, text, text, text, text, boolean, text, bigint, text, text);
CREATE OR REPLACE FUNCTION public.reading_draft_save(p_id uuid DEFAULT NULL::uuid, p_topic text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_body text DEFAULT NULL::text, p_source text DEFAULT NULL::text, p_question boolean DEFAULT false, p_edition_key text DEFAULT NULL::text, p_book_id bigint DEFAULT NULL::bigint, p_rec_title text DEFAULT NULL::text, p_rec_author text DEFAULT NULL::text, p_font text DEFAULT NULL::text, p_card_color text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); v_id uuid; v_styled boolean;
  v_font text := nullif(p_font, ''); v_color text := nullif(p_card_color, '');
  v_body text := replace(coalesce(p_body, ''), E'\r', ''); v_title text := left(btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')), 100);
BEGIN
  IF NOT private.reading_feature('drafts', v_uid) THEN RAISE EXCEPTION 'Drafts are not available' USING errcode = '22023'; END IF;
  IF char_length(v_body) > 200000 THEN RAISE EXCEPTION 'Text is too long' USING errcode = '22023'; END IF;
  v_styled := private.reading_feature('style', v_uid);
  IF NOT v_styled THEN v_font := NULL; v_color := NULL; END IF;
  IF v_font NOT IN ('normal', 'book', 'calligraphy') OR v_color NOT IN ('white', 'green', 'gold', 'blue', 'rose') THEN RAISE EXCEPTION 'Invalid style' USING errcode = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(88178, hashtext(v_uid::text));
  UPDATE public.reading_drafts SET topic = left(coalesce(p_topic, ''), 20), title = v_title, body = v_body, source = left(coalesce(p_source, ''), 200),
    is_question = coalesce(p_question, false), edition_key = left(p_edition_key, 200), book_id = p_book_id,
    rec_title = left(coalesce(p_rec_title, ''), 200), rec_author = left(coalesce(p_rec_author, ''), 200), updated_at = now(),
    -- not sent: kept; sent empty: back to the default
    font = CASE WHEN v_styled AND p_font IS NOT NULL THEN v_font ELSE font END,
    card_color = CASE WHEN v_styled AND p_card_color IS NOT NULL THEN v_color ELSE card_color END
   WHERE id = p_id AND user_id = v_uid RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM public.reading_drafts x WHERE x.user_id = v_uid) >= 100 THEN RAISE EXCEPTION 'Too many drafts' USING errcode = 'P0605'; END IF;
    INSERT INTO public.reading_drafts (user_id, topic, title, body, source, is_question, edition_key, book_id, rec_title, rec_author, font, card_color)
    VALUES (v_uid, left(coalesce(p_topic, ''), 20), v_title, v_body, left(coalesce(p_source, ''), 200), coalesce(p_question, false),
      left(p_edition_key, 200), p_book_id, left(coalesce(p_rec_title, ''), 200), left(coalesce(p_rec_author, ''), 200), v_font, v_color)
    RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$function$;
REVOKE ALL ON FUNCTION public.reading_draft_save(uuid, text, text, text, text, boolean, text, bigint, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_draft_save(uuid, text, text, text, text, boolean, text, bigint, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reading_draft_get(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member(); d public.reading_drafts;
BEGIN
  SELECT * INTO d FROM public.reading_drafts x WHERE x.id = p_id AND x.user_id = v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;
  RETURN jsonb_build_object('found', true, 'draft', jsonb_build_object('id', d.id, 'topic', d.topic, 'title', d.title, 'body', d.body,
    'source', d.source, 'question', d.is_question, 'editionKey', d.edition_key, 'bookId', d.book_id, 'recTitle', d.rec_title,
    'recAuthor', d.rec_author, 'updatedAt', d.updated_at, 'font', d.font, 'color', d.card_color,
    'book', private.reading_book_card(d.edition_key),
    'recommendation', private.reading_recommendation('recommend', d.edition_key, d.book_id, d.rec_title, d.rec_author)));
END
$function$;

CREATE OR REPLACE FUNCTION public.reading_drafts_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'topic', d.topic, 'title', d.title,
      'excerpt', left(d.body, 200), 'updatedAt', d.updated_at,
      'style', CASE WHEN private.reading_feature('style', v_uid) THEN jsonb_build_object('font', d.font, 'color', d.card_color, 'topic', d.topic) END) ORDER BY d.updated_at DESC)
    FROM public.reading_drafts d WHERE d.user_id = v_uid), '[]'::jsonb));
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
      'topic', (page.p).topic,
      'style', CASE WHEN private.reading_feature('style', auth.uid()) THEN jsonb_build_object('font', (page.p).font, 'color', (page.p).card_color, 'topic', (page.p).topic) END, 'text', left(regexp_replace(coalesce(nullif((page.p).title, ''), (page.p).body), '\s+', ' ', 'g'), 160),
      'createdAt', (page.p).created_at, 'hidden', (page.p).status = 'hidden', 'closed', (page.p).replies_closed_at IS NOT NULL, 'selected', (page.p).selected_at IS NOT NULL,
      'replyCount', (SELECT count(*) FROM public.reading_post_replies r WHERE r.post_id = (page.p).id AND r.status = 'visible'))
    ORDER BY (page.p).created_at DESC), '[]'::jsonb)
  INTO v_count, v_items FROM page;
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
      'body', left(g.snapshot, 2000), 'long', char_length(g.snapshot) > 2000, 'status', g.status, 'createdAt', g.at, 'reasons', g.reasons,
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
      'style', CASE WHEN g.kind = 'post' AND private.reading_feature('style', auth.uid()) THEN
        (SELECT jsonb_build_object('font', p.font, 'color', p.card_color, 'topic', p.topic) FROM public.reading_posts p WHERE p.id = g.target) END,
      'banned', (SELECT jsonb_build_object('until', b.expires_at) FROM public.reading_comment_bans b
                  WHERE b.user_id = g.author_id AND (b.expires_at IS NULL OR b.expires_at > clock_timestamp()))) AS card
    FROM g ORDER BY g.at DESC LIMIT 100) x), '[]'::jsonb);
END
$function$;

NOTIFY pgrst, 'reload schema';
COMMIT;
