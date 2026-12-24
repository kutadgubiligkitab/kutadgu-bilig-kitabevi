-- Stage 178B: «سۆھبەت» writing. Needs Stage 178A. Safe to run again.
-- Optional post types (with «ئىختىيارىي يازما» as the default), book recommendations, long text, editing at any time,
-- and drafts. Each part works only for members who have it switched on (public.reading_forum_features).
BEGIN;

-- ---------------------------------------------------------------- tables

ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS rec_book_id bigint REFERENCES public.books(id) ON DELETE SET NULL;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS rec_title text NOT NULL DEFAULT '' CHECK (char_length(rec_title) <= 200);
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS rec_author text NOT NULL DEFAULT '' CHECK (char_length(rec_author) <= 200);

ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_topic_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_topic_check CHECK (topic IN ('books', 'history', 'language', 'other', 'verse', 'sayings',
  'poem', 'article', 'review', 'opinion', 'creative', 'recommend', 'free'));
-- the hidden safety ceiling; who may write more than 2000 characters is decided by the functions
ALTER TABLE public.reading_posts DROP CONSTRAINT IF EXISTS reading_posts_body_check;
ALTER TABLE public.reading_posts ADD CONSTRAINT reading_posts_body_check CHECK (char_length(body) BETWEEN 1 AND 200000);
ALTER TABLE public.reading_post_replies DROP CONSTRAINT IF EXISTS reading_post_replies_body_check;
ALTER TABLE public.reading_post_replies ADD CONSTRAINT reading_post_replies_body_check CHECK (char_length(body) BETWEEN 1 AND 200000);

-- No post is rewritten: one in an older topic reads as «ئىختىيارىي يازما» for whoever has types switched on.

CREATE TABLE IF NOT EXISTS public.reading_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  topic text NOT NULL DEFAULT '' CHECK (char_length(topic) <= 20),
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 100),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 200000),
  source text NOT NULL DEFAULT '' CHECK (char_length(source) <= 200),
  is_question boolean NOT NULL DEFAULT false,
  edition_key text CHECK (char_length(edition_key) <= 200),
  book_id bigint,
  rec_title text NOT NULL DEFAULT '' CHECK (char_length(rec_title) <= 200),
  rec_author text NOT NULL DEFAULT '' CHECK (char_length(rec_author) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reading_drafts_user ON public.reading_drafts (user_id, updated_at DESC);
ALTER TABLE public.reading_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reading_drafts FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- the word check on long text

-- Three or more of the same character count as one. The pattern that did this takes minutes on a long article, so a long
-- text is counted through once instead; the result is the same.
CREATE OR REPLACE FUNCTION private.reading_squeeze(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN char_length(p) <= 500 THEN regexp_replace(p, '(.)\1{2,}', '\1', 'g') ELSE
    (SELECT string_agg(CASE WHEN x.n >= 3 THEN x.c ELSE repeat(x.c, x.n) END, '' ORDER BY x.g)
       FROM (SELECT b.g, min(b.c) AS c, count(*)::integer AS n
               FROM (SELECT a.c, sum(a.starts) OVER (ORDER BY a.i) AS g
                       FROM (SELECT t.c, t.i, (t.c IS DISTINCT FROM lag(t.c) OVER (ORDER BY t.i))::integer AS starts
                               FROM unnest(string_to_array(p, NULL)) WITH ORDINALITY AS t(c, i)) a) b
              GROUP BY b.g) x)
  END
$$;

CREATE OR REPLACE FUNCTION private.reading_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT private.reading_squeeze(
    regexp_replace(lower(translate(coalesce(p, ''), 'İI', 'ii')), U&'[\0640\064B-\065F\0670\00AD\200B-\200F\2060\FEFF]', '', 'g'))
$$;

-- ---------------------------------------------------------------- helpers

-- The topic as this viewer's app knows it. With types: the four old topics read as «ئىختىيارىي يازما».
-- Without: everything newer reads as «باشقا», so an older copy of the app keeps working.
CREATE OR REPLACE FUNCTION private.reading_topic_for(p_topic text, p_types boolean)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_types THEN CASE WHEN p_topic IN ('books', 'history', 'language', 'other') THEN 'free' ELSE p_topic END
    ELSE CASE WHEN p_topic IN ('books', 'history', 'language', 'other', 'verse', 'sayings') THEN p_topic ELSE 'other' END
  END
$$;

CREATE OR REPLACE FUNCTION private.reading_body_max(p_user uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN private.reading_feature('long_text', p_user) THEN 200000 ELSE 2000 END
$$;

-- A post or an answer: the lines and their indentation stay exactly; only blank lines at the start and space at the end go.
CREATE OR REPLACE FUNCTION private.reading_post_text(p text, p_max integer)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE v text;
BEGIN
  -- far too long is refused before any work is done on it
  IF char_length(coalesce(p, '')) > p_max + 1000 THEN RAISE EXCEPTION 'Text is empty or too long' USING errcode = '22023'; END IF;
  v := replace(replace(coalesce(p, ''), E'\r\n', E'\n'), E'\r', E'\n');
  v := rtrim(regexp_replace(v, '^([ \t]*\n)+', ''), E' \t\n');
  IF btrim(v, E' \t\n') = '' OR char_length(v) > p_max THEN RAISE EXCEPTION 'Text is empty or too long' USING errcode = '22023'; END IF;
  IF private.reading_has_link(v) THEN RAISE EXCEPTION 'Links are not allowed' USING errcode = 'P0606'; END IF;
  IF private.reading_has_bad_word(v) THEN RAISE EXCEPTION 'Text has a blocked word' USING errcode = 'P0603'; END IF;
  RETURN v;
END
$$;

-- The book a «كىتاب تەۋسىيەسى» is about: from the reading library, from the shop, or the writer's own photo and words.
CREATE OR REPLACE FUNCTION private.reading_recommendation(p_topic text, p_edition_key text, p_book_id bigint, p_title text, p_author text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN p_topic IS DISTINCT FROM 'recommend' THEN NULL
    WHEN p_edition_key IS NOT NULL THEN
      (SELECT jsonb_build_object('kind', 'reading', 'editionId', e.edition_key, 'title', public._reading_meta(e)->>'title',
          'author', public._reading_meta(e)->>'author', 'cover', public._reading_meta(e)->>'cover')
         FROM public.reading_editions e
        WHERE e.edition_key = p_edition_key AND e.status = 'published' AND e.audience = 'public' AND public._reading_meta(e)->>'title' IS NOT NULL)
    WHEN p_book_id IS NOT NULL THEN
      (SELECT jsonb_build_object('kind', 'shop', 'bookId', b.id, 'title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
          'cover', nullif(btrim(coalesce(b.image_url, '')), ''))
         FROM public.books b WHERE b.id = p_book_id AND b.submission_status = 'approved' AND b.is_active AND nullif(btrim(b.title), '') IS NOT NULL)
    WHEN coalesce(p_title, '') <> '' THEN jsonb_build_object('kind', 'photo', 'title', p_title, 'author', coalesce(p_author, ''))
    ELSE NULL END
$$;

CREATE OR REPLACE FUNCTION private.reading_post_json(p public.reading_posts, p_viewer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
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
$$;

-- In a list a long post is sent short; opening it reads all of it.
CREATE OR REPLACE FUNCTION private.reading_post_card(p public.reading_posts, p_viewer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT private.reading_post_json(p, p_viewer)
    || CASE WHEN char_length(p.body) > 800 THEN jsonb_build_object('body', left(p.body, 800), 'long', true) ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION private.reading_reply_card(r public.reading_post_replies, p_viewer uuid, p_owner uuid, p_short boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT private.reading_reply_json(r, p_viewer, p_owner)
    || CASE WHEN coalesce(p_short, false) AND char_length(r.body) > 1500 THEN jsonb_build_object('body', left(r.body, 800), 'long', true) ELSE '{}'::jsonb END
$$;

-- ---------------------------------------------------------------- writing

DROP FUNCTION IF EXISTS public.reading_post_add(text, text, text, text, text, boolean, text);
CREATE OR REPLACE FUNCTION public.reading_post_add(p_topic text DEFAULT NULL, p_title text DEFAULT NULL, p_body text DEFAULT NULL,
  p_edition_key text DEFAULT NULL, p_image_path text DEFAULT NULL, p_question boolean DEFAULT false, p_source text DEFAULT NULL,
  p_book_id bigint DEFAULT NULL, p_rec_title text DEFAULT NULL, p_rec_author text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_body text; v_source text := btrim(regexp_replace(coalesce(p_source, ''), '\s+', ' ', 'g')); v_id uuid; f record;
  v_types boolean; v_topic text := nullif(p_topic, ''); v_book bigint;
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
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key, image_path, is_question, source, rec_book_id, rec_title, rec_author)
  VALUES (v_uid, v_topic, v_title, v_body, p_edition_key, p_image_path, coalesce(p_question, false), v_source, v_book, v_rec_title, v_rec_author)
  RETURNING id INTO v_id;
  FOR f IN SELECT follower_id FROM public.reading_follows WHERE followed_id = v_uid LOOP
    PERFORM private.reading_notify(f.follower_id, v_uid, 'follow_post', 'ئەگەشكەن كىشىڭىز يازدى',
      private.reading_name(v_uid) || ': ' || left(regexp_replace(left(coalesce(nullif(v_title, ''), v_body), 400), '\s+', ' ', 'g'), 80),
      jsonb_build_object('type', 'post', 'postId', v_id), 'follow-post:' || v_id || ':' || f.follower_id);
  END LOOP;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_post_edit(p_post_id uuid, p_topic text DEFAULT NULL, p_title text DEFAULT NULL, p_body text DEFAULT NULL,
  p_question boolean DEFAULT NULL, p_source text DEFAULT NULL, p_remove_image boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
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
$$;

CREATE OR REPLACE FUNCTION public.reading_reply_edit(p_reply_id uuid, p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); r public.reading_post_replies; v_body text;
BEGIN
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO r FROM public.reading_post_replies x WHERE x.id = p_reply_id AND x.user_id = v_uid AND x.status = 'visible' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  IF r.created_at <= clock_timestamp() - interval '15 minutes' THEN RAISE EXCEPTION 'Too late to edit' USING errcode = 'P0607'; END IF;
  v_body := private.reading_post_text(p_body, greatest(private.reading_body_max(v_uid), char_length(r.body)));
  UPDATE public.reading_post_replies SET body = v_body, edited_at = clock_timestamp() WHERE id = r.id;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- reading

DROP FUNCTION IF EXISTS public.reading_thread(uuid, timestamptz, uuid, integer, uuid);
CREATE OR REPLACE FUNCTION public.reading_thread(p_post_id uuid, p_after_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 20, p_focus uuid DEFAULT NULL, p_short boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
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
  SELECT count(*), coalesce(jsonb_agg(private.reading_reply_card(page.r, v_uid, p.user_id, p_short) ORDER BY page.at, page.rid), '[]'::jsonb)
  INTO v_count, v_replies FROM page;
  IF v_count > v_limit THEN v_replies := v_replies - v_limit; END IF;
  IF p_after_at IS NULL AND p.helpful_reply_id IS NOT NULL THEN
    SELECT private.reading_reply_card(x, v_uid, p.user_id, p_short) INTO v_helpful FROM public.reading_post_replies x
     WHERE x.id = p.helpful_reply_id AND x.status = 'visible' AND NOT (x.user_id = ANY (v_hidden));
  END IF;
  RETURN jsonb_build_object('found', true, 'post', private.reading_post_json(p, v_uid), 'replies', v_replies,
    'helpful', v_helpful, 'more', v_count > v_limit);
END
$$;

-- All of one long answer, for the person who opens it.
CREATE OR REPLACE FUNCTION public.reading_reply_get(p_reply_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := auth.uid(); r public.reading_post_replies; p public.reading_posts;
BEGIN
  SELECT * INTO r FROM public.reading_post_replies x WHERE x.id = p_reply_id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid));
  IF FOUND THEN
    SELECT * INTO p FROM public.reading_posts x WHERE x.id = r.post_id AND (x.status = 'visible' OR (x.status = 'hidden' AND x.user_id = v_uid));
  END IF;
  IF r.id IS NULL OR p.id IS NULL OR r.user_id IN (SELECT private.reading_hidden(v_uid))
     OR (v_uid IS NOT NULL AND private.reading_blocked(v_uid, p.user_id)) THEN
    RETURN jsonb_build_object('found', false);
  END IF;
  RETURN jsonb_build_object('found', true, 'reply', private.reading_reply_json(r, v_uid, p.user_id));
END
$$;

-- ---------------------------------------------------------------- changes to existing functions

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 178B: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- an answer may be long, for those who have long text
SELECT pg_temp.patch('public.reading_reply_add(uuid,text,uuid)',
  'v_body := private.reading_clean_text(p_body, 2000);', 'v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));');
-- the filter compares the topic as the viewer sees it
SELECT pg_temp.patch('public.reading_feed(text,boolean,integer,integer)',
  '(p_topic IS NULL OR p.topic = p_topic)', '(p_topic IS NULL OR private.reading_topic_for(p.topic, (SELECT private.reading_feature(''types'', v_uid))) = p_topic)');
SELECT pg_temp.patch('public.reading_posts_list(text,boolean,timestamptz,integer)',
  '(p_topic IS NULL OR p.topic = p_topic)', '(p_topic IS NULL OR private.reading_topic_for(p.topic, (SELECT private.reading_feature(''types'', v_uid))) = p_topic)');
-- lists send long posts short
SELECT pg_temp.patch(f, 'private.reading_post_json(', 'private.reading_post_card(')
  FROM unnest(ARRAY['public.reading_feed(text,boolean,integer,integer)', 'public.reading_posts_list(text,boolean,timestamptz,integer)',
    'public.reading_member_posts(uuid,timestamptz,integer)', 'public.reading_posts_by_ids(uuid[])',
    'public.reading_saved_posts(timestamptz,integer)']) AS f;
-- the report list sends the start of a long text; the rest is read when asked for
SELECT pg_temp.patch('public.reading_admin_report_cards(boolean)',
  '''body'', g.snapshot, ', '''body'', left(g.snapshot, 2000), ''long'', char_length(g.snapshot) > 2000, ');

-- ---------------------------------------------------------------- admin

CREATE OR REPLACE FUNCTION public.reading_admin_text(p_kind text, p_target uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v text;
BEGIN
  PERFORM public._reading_require_admin();
  IF p_kind = 'post' THEN SELECT CASE WHEN title = '' THEN body ELSE title || E'\n\n' || body END INTO v FROM public.reading_posts WHERE id = p_target;
  ELSIF p_kind = 'reply' THEN SELECT body INTO v FROM public.reading_post_replies WHERE id = p_target;
  ELSIF p_kind = 'comment' THEN SELECT body INTO v FROM public.reading_comments WHERE id = p_target;
  END IF;
  IF v IS NULL AND p_kind IN ('post', 'reply', 'member') THEN
    SELECT snapshot INTO v FROM public.reading_reports WHERE target_type = p_kind AND target_id = p_target ORDER BY created_at DESC LIMIT 1;
  ELSIF v IS NULL THEN
    SELECT snapshot INTO v FROM public.reading_comment_reports WHERE comment_id = p_target OR id = p_target ORDER BY created_at DESC LIMIT 1;
  END IF;
  RETURN jsonb_build_object('found', v IS NOT NULL, 'text', v);
END
$$;

-- ---------------------------------------------------------------- drafts

CREATE OR REPLACE FUNCTION public.reading_drafts_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'topic', d.topic, 'title', d.title,
      'excerpt', left(d.body, 200), 'updatedAt', d.updated_at) ORDER BY d.updated_at DESC)
    FROM public.reading_drafts d WHERE d.user_id = v_uid), '[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION public.reading_draft_get(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); d public.reading_drafts;
BEGIN
  SELECT * INTO d FROM public.reading_drafts x WHERE x.id = p_id AND x.user_id = v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;
  RETURN jsonb_build_object('found', true, 'draft', jsonb_build_object('id', d.id, 'topic', d.topic, 'title', d.title, 'body', d.body,
    'source', d.source, 'question', d.is_question, 'editionKey', d.edition_key, 'bookId', d.book_id, 'recTitle', d.rec_title,
    'recAuthor', d.rec_author, 'updatedAt', d.updated_at,
    'book', private.reading_book_card(d.edition_key),
    'recommendation', private.reading_recommendation('recommend', d.edition_key, d.book_id, d.rec_title, d.rec_author)));
END
$$;

-- A draft is private and unfinished: it is not checked for words or links, only kept within the same ceiling.
CREATE OR REPLACE FUNCTION public.reading_draft_save(p_id uuid DEFAULT NULL, p_topic text DEFAULT NULL, p_title text DEFAULT NULL, p_body text DEFAULT NULL,
  p_source text DEFAULT NULL, p_question boolean DEFAULT false, p_edition_key text DEFAULT NULL, p_book_id bigint DEFAULT NULL,
  p_rec_title text DEFAULT NULL, p_rec_author text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_id uuid;
  v_body text := replace(coalesce(p_body, ''), E'\r', ''); v_title text := left(btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')), 100);
BEGIN
  IF NOT private.reading_feature('drafts', v_uid) THEN RAISE EXCEPTION 'Drafts are not available' USING errcode = '22023'; END IF;
  IF char_length(v_body) > 200000 THEN RAISE EXCEPTION 'Text is too long' USING errcode = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(88178, hashtext(v_uid::text));
  UPDATE public.reading_drafts SET topic = left(coalesce(p_topic, ''), 20), title = v_title, body = v_body, source = left(coalesce(p_source, ''), 200),
    is_question = coalesce(p_question, false), edition_key = left(p_edition_key, 200), book_id = p_book_id,
    rec_title = left(coalesce(p_rec_title, ''), 200), rec_author = left(coalesce(p_rec_author, ''), 200), updated_at = now()
   WHERE id = p_id AND user_id = v_uid RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    IF (SELECT count(*) FROM public.reading_drafts x WHERE x.user_id = v_uid) >= 100 THEN RAISE EXCEPTION 'Too many drafts' USING errcode = 'P0605'; END IF;
    INSERT INTO public.reading_drafts (user_id, topic, title, body, source, is_question, edition_key, book_id, rec_title, rec_author)
    VALUES (v_uid, left(coalesce(p_topic, ''), 20), v_title, v_body, left(coalesce(p_source, ''), 200), coalesce(p_question, false),
      left(p_edition_key, 200), p_book_id, left(coalesce(p_rec_title, ''), 200), left(coalesce(p_rec_author, ''), 200))
    RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END
$$;

CREATE OR REPLACE FUNCTION public.reading_draft_delete(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_drafts WHERE id = p_id AND user_id = v_uid;
  RETURN jsonb_build_object('result', 'ok');
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_post_add', 'reading_post_edit', 'reading_reply_edit', 'reading_thread',
        'reading_reply_get', 'reading_admin_text', 'reading_drafts_list', 'reading_draft_get', 'reading_draft_save', 'reading_draft_delete']))
       OR (n.nspname = 'private' AND p.proname = ANY (ARRAY['reading_squeeze', 'reading_topic_for', 'reading_body_max', 'reading_post_text',
        'reading_recommendation', 'reading_post_card', 'reading_reply_card']))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.nspname <> 'public' THEN CONTINUE; END IF;
    IF f.proname IN ('reading_thread', 'reading_reply_get') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
