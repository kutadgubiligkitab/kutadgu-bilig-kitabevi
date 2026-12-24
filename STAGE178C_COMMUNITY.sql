-- Stage 178C: «سۆھبەت» community. Needs Stage 178A and 178B. Safe to run again.
-- «تاللانغان يازما» (the shop admin picks posts) and quoting a part of a comment in an answer.
-- Each works only for members who have it switched on (public.reading_forum_features: selected, quotes).
BEGIN;

-- ---------------------------------------------------------------- tables

ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS selected_at timestamptz;
ALTER TABLE public.reading_posts ADD COLUMN IF NOT EXISTS selected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS reading_posts_selected_idx ON public.reading_posts (selected_at DESC) WHERE selected_at IS NOT NULL;
ALTER TABLE public.reading_post_replies ADD COLUMN IF NOT EXISTS quote_text text CHECK (char_length(quote_text) BETWEEN 1 AND 500);

-- ---------------------------------------------------------------- changes to existing functions

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 178C: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- the mark, on every card and on the post itself
SELECT pg_temp.patch('private.reading_post_json(public.reading_posts,uuid)',
  '''closed'', p.replies_closed_at IS NOT NULL,',
  '''closed'', p.replies_closed_at IS NOT NULL, ''selected'', p.selected_at IS NOT NULL AND private.reading_feature(''selected'', p_viewer),');
-- a changed post is no longer the one that was picked
SELECT pg_temp.patch('public.reading_post_edit(uuid,text,text,text,boolean,text,boolean)',
  'edited_at = clock_timestamp() WHERE id = p.id;', 'edited_at = clock_timestamp(), selected_at = NULL, selected_by = NULL WHERE id = p.id;');
SELECT pg_temp.patch('public.reading_admin_posts(timestamptz,integer)',
  '''closed'', (page.p).replies_closed_at IS NOT NULL,', '''closed'', (page.p).replies_closed_at IS NOT NULL, ''selected'', (page.p).selected_at IS NOT NULL,');

-- The quoted part is shown only while the comment it came from is there and still says it; otherwise the usual preview.
CREATE OR REPLACE FUNCTION private.reading_reply_json(r public.reading_post_replies, p_viewer uuid, p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('id', r.id, 'author', private.reading_person(r.user_id), 'body', r.body, 'createdAt', r.created_at,
    'edited', r.edited_at IS NOT NULL, 'mine', coalesce(r.user_id = p_viewer, false), 'hidden', r.status = 'hidden', 'hiddenByAdmin', r.status = 'hidden' AND r.hidden_by_admin,
    'editable', coalesce(r.user_id = p_viewer AND r.status = 'visible' AND r.created_at > clock_timestamp() - interval '15 minutes', false),
    'owner', r.user_id = p_owner,
    'likeCount', (SELECT count(*) FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.active),
    'liked', EXISTS (SELECT 1 FROM public.reading_reply_likes l WHERE l.reply_id = r.id AND l.user_id = p_viewer AND l.active),
    'quote', CASE WHEN r.reply_to_id IS NULL THEN NULL ELSE coalesce(
        (SELECT jsonb_build_object('id', q.id, 'name', private.reading_name(q.user_id))
             || CASE WHEN r.quote_text IS NOT NULL AND position(r.quote_text IN q.body) > 0 AND private.reading_feature('quotes', p_viewer)
                  THEN jsonb_build_object('text', r.quote_text, 'part', true)
                  ELSE jsonb_build_object('text', left(regexp_replace(q.body, '\s+', ' ', 'g'), 80)) END
           FROM public.reading_post_replies q WHERE q.id = r.reply_to_id AND q.status = 'visible'
             AND q.user_id NOT IN (SELECT private.reading_hidden(p_viewer))),
        jsonb_build_object('id', r.reply_to_id, 'deleted', true)) END)
$$;

-- ---------------------------------------------------------------- answering with a quote

DROP FUNCTION IF EXISTS public.reading_reply_add(uuid, text, uuid);
CREATE OR REPLACE FUNCTION public.reading_reply_add(p_post_id uuid, p_body text, p_reply_to uuid DEFAULT NULL, p_quote text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); p public.reading_posts; t public.reading_post_replies; v_body text; v_id uuid; v_short text; v_data jsonb;
  v_quote text := nullif(btrim(coalesce(p_quote, ''), E'\n'), '');
BEGIN
  PERFORM pg_advisory_xact_lock(88173, hashtext(v_uid::text));
  PERFORM private.reading_may_post(v_uid);
  SELECT * INTO p FROM public.reading_posts x WHERE x.id = p_post_id AND x.status = 'visible';
  IF NOT FOUND OR private.reading_blocked(v_uid, p.user_id) THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  IF p_reply_to IS NOT NULL THEN
    SELECT * INTO t FROM public.reading_post_replies x WHERE x.id = p_reply_to AND x.post_id = p.id AND x.status = 'visible';
    IF NOT FOUND OR private.reading_blocked(v_uid, t.user_id) THEN RAISE EXCEPTION 'Reply not found' USING errcode = 'P0002'; END IF;
  END IF;
  -- a quote is words that really stand in the comment being answered
  IF v_quote IS NOT NULL AND (t.id IS NULL OR NOT private.reading_feature('quotes', v_uid) OR char_length(v_quote) > 500
       OR btrim(v_quote, E' \t\n') = '' OR position(v_quote IN t.body) = 0) THEN
    RAISE EXCEPTION 'Quote not found' USING errcode = '22023';
  END IF;
  v_body := private.reading_post_text(p_body, private.reading_body_max(v_uid));
  IF EXISTS (SELECT 1 FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '10 seconds') THEN
    RAISE EXCEPTION 'Too fast' USING errcode = 'P0604';
  END IF;
  IF (SELECT count(*) FROM public.reading_post_replies x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 200 THEN
    RAISE EXCEPTION 'Daily limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_post_replies (post_id, user_id, reply_to_id, body, quote_text) VALUES (p.id, v_uid, p_reply_to, v_body, v_quote) RETURNING id INTO v_id;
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
$$;

-- ---------------------------------------------------------------- selected posts

CREATE OR REPLACE FUNCTION public.reading_admin_post_select(p_post_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public._reading_require_admin();
  UPDATE public.reading_posts SET selected_at = CASE WHEN coalesce(p_on, false) THEN coalesce(selected_at, clock_timestamp()) END,
    selected_by = CASE WHEN coalesce(p_on, false) THEN auth.uid() END
   WHERE id = p_post_id AND status = 'visible';
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING errcode = 'P0002'; END IF;
  RETURN jsonb_build_object('selected', coalesce(p_on, false));
END
$$;

-- All picked posts, the last picked first. «before» is where the next page starts.
CREATE OR REPLACE FUNCTION public.reading_selected_posts(p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := auth.uid(); v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 30); v_items jsonb; v_count integer; v_before timestamptz;
BEGIN
  IF NOT private.reading_feature('selected', v_uid) THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false, 'before', NULL); END IF;
  WITH page AS (
    SELECT x AS p, x.selected_at AS at FROM public.reading_posts x
    WHERE x.status = 'visible' AND x.selected_at IS NOT NULL AND (p_before IS NULL OR x.selected_at < p_before)
      AND x.user_id NOT IN (SELECT private.reading_hidden(v_uid))
    ORDER BY x.selected_at DESC LIMIT v_limit + 1
  ), numbered AS (SELECT page.p, page.at, row_number() OVER (ORDER BY page.at DESC) AS n FROM page)
  SELECT count(*), coalesce(jsonb_agg(private.reading_post_card(numbered.p, v_uid) ORDER BY numbered.at DESC) FILTER (WHERE numbered.n <= v_limit), '[]'::jsonb),
    min(numbered.at) FILTER (WHERE numbered.n <= v_limit)
  INTO v_count, v_items, v_before FROM numbered;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit, 'before', v_before);
END
$$;

-- ---------------------------------------------------------------- privileges

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['reading_reply_add', 'reading_admin_post_select', 'reading_selected_posts'])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.proname = 'reading_selected_posts' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f.sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
