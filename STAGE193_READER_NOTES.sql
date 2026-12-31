-- Stage 193: readers' notes on books, «كىتاب خاتىرىلىرىم».
--
-- A reader writes a note on one page of a book or on the whole book, up to 15,000 characters, and says who may
-- read it: only themselves ('me', the default), readers who follow each other ('mutual'), or everyone signed in
-- ('all'). One function, private.reading_note_visible, decides that everywhere: the row security policy, the
-- functions that list and open notes, reports and notifications. The app has no direct access to the table.
--
-- The existing report, moderation and notification functions are changed by replacing single phrases inside them,
-- so wording that the live database already has is left as it is. Safe to run twice.
-- The switch 'notes' starts as 'admin': until it is set to 'all', only the shop's admins can use notes.

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.reading_note_fanout') IS NOT NULL THEN RAISE EXCEPTION 'Stage 194 is applied: running Stage 193 again would undo its fixes'; END IF;
END $$;

-- ------------------------------------------------------------------ tables
CREATE TABLE IF NOT EXISTS public.reading_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL CHECK (edition_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  -- both empty for a note on the whole book
  page_id text CHECK (char_length(page_id) BETWEEN 1 AND 128),
  page_number integer CHECK (page_number BETWEEN 1 AND 5000),
  -- the page number printed in the paper book, if the reader typed one
  printed_page integer CHECK (printed_page BETWEEN 1 AND 99999),
  -- kept so the writer still sees which book it was after the book is taken out of reading
  book_title text NOT NULL DEFAULT '',
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 15000),
  visibility text NOT NULL DEFAULT 'me' CHECK (visibility IN ('me', 'mutual', 'all')),
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'removed')),
  hidden_by_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reading_notes_page_check CHECK ((page_id IS NULL) = (page_number IS NULL) AND (page_id IS NOT NULL OR printed_page IS NULL))
);
-- one note on the whole book and one on each page
CREATE UNIQUE INDEX IF NOT EXISTS reading_notes_book_once ON public.reading_notes (user_id, edition_key) WHERE page_id IS NULL AND status <> 'removed';
CREATE UNIQUE INDEX IF NOT EXISTS reading_notes_page_once ON public.reading_notes (user_id, edition_key, page_id) WHERE page_id IS NOT NULL AND status <> 'removed';
CREATE INDEX IF NOT EXISTS reading_notes_owner_idx ON public.reading_notes (user_id, edition_key, page_number);

-- who was told about whose notes on which book, so nobody is told twice in a day
CREATE TABLE IF NOT EXISTS public.reading_note_announced (
  writer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  edition_key text NOT NULL,
  announced_at timestamptz NOT NULL,
  PRIMARY KEY (writer_id, follower_id, edition_key)
);

ALTER TABLE public.reading_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_note_announced ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_notes, public.reading_note_announced FROM public, anon, authenticated;

-- ------------------------------------------------------------------ the one rule
CREATE OR REPLACE FUNCTION private.reading_note_visible(p_viewer uuid, p_owner uuid, p_visibility text, p_status text, p_edition_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(CASE
    WHEN p_viewer IS NULL OR p_owner IS NULL OR p_status = 'removed' THEN false
    WHEN p_viewer = p_owner THEN true
    ELSE p_status = 'visible' AND p_visibility IN ('mutual', 'all')
      AND private.reading_edition_public(p_edition_key)
      AND NOT private.reading_blocked(p_viewer, p_owner)
      AND (p_visibility = 'all' OR (
        EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_viewer AND f.followed_id = p_owner)
        AND EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_owner AND f.followed_id = p_viewer)))
    END, false)
$$;
REVOKE ALL ON FUNCTION private.reading_note_visible(uuid, uuid, text, text, text) FROM public, anon;
-- the policy below runs as the reader, so the reader must be allowed to run the rule (the schema stays closed to them)
GRANT EXECUTE ON FUNCTION private.reading_note_visible(uuid, uuid, text, text, text) TO authenticated;

-- A second lock: the table is closed to the app, and if it were ever opened by mistake this still holds.
DROP POLICY IF EXISTS reading_notes_read ON public.reading_notes;
CREATE POLICY reading_notes_read ON public.reading_notes FOR SELECT TO authenticated
  USING (private.reading_note_visible(auth.uid(), user_id, visibility, status, edition_key));

-- ------------------------------------------------------------------ helpers
-- one note as the app gets it; who may read it, and whether it was hidden, is told only to its writer
CREATE OR REPLACE FUNCTION private.reading_note_json(n public.reading_notes, p_viewer uuid, p_full boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('id', n.id, 'editionId', n.edition_key, 'pageId', n.page_id, 'pageNumber', n.page_number,
      'printedPage', n.printed_page, 'body', CASE WHEN p_full THEN n.body ELSE left(n.body, 600) END,
      'long', NOT p_full AND char_length(n.body) > 600, 'mine', n.user_id = p_viewer, 'createdAt', n.created_at, 'updatedAt', n.updated_at)
    || CASE WHEN n.user_id = p_viewer THEN jsonb_build_object('visibility', n.visibility, 'hidden', n.status = 'hidden',
         'hiddenByAdmin', n.status = 'hidden' AND n.hidden_by_admin) ELSE '{}'::jsonb END
$$;

-- whether the note a notification points at may still be read by the one who was told
CREATE OR REPLACE FUNCTION private.reading_note_notice_ok(p_user uuid, p_data jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = (p_data->>'noteId')::uuid
    AND private.reading_note_visible(p_user, n.user_id, n.visibility, n.status, n.edition_key))
$$;

-- tells the followers who may read a new shared note: one line, no title, none of the note's text
CREATE OR REPLACE FUNCTION private.reading_note_announce(n public.reading_notes)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_title text := private.reading_book_card(n.edition_key)->>'title'; v_line text; v_data jsonb; f record;
BEGIN
  IF v_title IS NULL THEN RETURN; END IF;
  v_line := private.reading_name(n.user_id) || ' «' || v_title || '» ھەققىدە خاتىرە يازدى.';
  -- 'member' is a kind of link older copies of the app can already open: the writer's page
  v_data := jsonb_build_object('type', 'member', 'memberKey', (SELECT m.member_key FROM public.reading_member_profiles m WHERE m.user_id = n.user_id),
    'editionId', n.edition_key, 'noteId', n.id);
  DELETE FROM public.reading_note_announced a WHERE a.writer_id = n.user_id AND a.announced_at < clock_timestamp() - interval '2 days';
  FOR f IN SELECT x.follower_id FROM public.reading_follows x
    WHERE x.followed_id = n.user_id AND private.reading_feature('notes', x.follower_id)
      AND private.reading_note_visible(x.follower_id, n.user_id, n.visibility, n.status, n.edition_key) LOOP
    INSERT INTO public.reading_note_announced AS a (writer_id, follower_id, edition_key, announced_at)
    VALUES (n.user_id, f.follower_id, n.edition_key, clock_timestamp())
    ON CONFLICT (writer_id, follower_id, edition_key) DO UPDATE SET announced_at = excluded.announced_at
      WHERE a.announced_at <= clock_timestamp() - interval '24 hours';
    CONTINUE WHEN NOT FOUND;
    PERFORM private.reading_notify(f.follower_id, n.user_id, 'note', '', v_line, v_data, 'note:' || n.id || ':' || f.follower_id);
  END LOOP;
END
$$;

-- three different readers reporting a shared note hide it until the shop has looked, as in «سۆھبەت»
CREATE OR REPLACE FUNCTION private.reading_note_auto_hide(p_target uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_count integer; n public.reading_notes; v_title text := 'خاتىرىڭىز ئەرز سەۋەبىدىن يوشۇرۇلدى'; v_data jsonb;
BEGIN
  SELECT count(DISTINCT r.reporter_id) INTO v_count FROM public.reading_reports r
   WHERE r.target_type = 'note' AND r.target_id = p_target AND r.status = 'open'
     AND NOT EXISTS (SELECT 1 FROM public.reading_reports d WHERE d.target_type = 'note' AND d.target_id = p_target
                     AND d.status = 'dismissed' AND d.reporter_id = r.reporter_id);
  IF v_count < 3 THEN RETURN; END IF;
  UPDATE public.reading_notes SET status = 'hidden' WHERE id = p_target AND status = 'visible' RETURNING * INTO n;
  IF n.id IS NULL THEN RETURN; END IF;
  v_data := jsonb_build_object('type', 'member', 'memberKey', (SELECT m.member_key FROM public.reading_member_profiles m WHERE m.user_id = n.user_id),
    'editionId', n.edition_key, 'noteId', n.id);
  INSERT INTO public.reading_notices (user_id, kind, title, body, data, dedupe_key)
  VALUES (n.user_id, 'post_hidden', v_title, '', v_data, 'hidden:' || p_target || ':' || gen_random_uuid());
  IF EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = n.user_id) THEN
    INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key)
    VALUES ('post_hidden', n.user_id, v_title, '', v_data, 'hidden:' || p_target || ':' || gen_random_uuid());
  END IF;
END
$$;

-- the shop acts only on a note somebody reported
CREATE OR REPLACE FUNCTION private.reading_note_moderate(p_target uuid, p_action text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v integer;
BEGIN
  UPDATE public.reading_notes n SET status = CASE p_action WHEN 'hide' THEN 'hidden' WHEN 'delete' THEN 'removed' ELSE 'visible' END,
      hidden_by_admin = (p_action = 'hide')
   WHERE n.id = p_target AND n.status <> 'removed' AND (p_action <> 'ok' OR n.status = 'hidden')
     AND EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_type = 'note' AND r.target_id = n.id);
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END
$$;

-- The shop reads only a reported note. While it is still shared it is read as it is now; once its writer has made it
-- private or deleted it, only the copy taken with the report is left (the caller falls back to that).
CREATE OR REPLACE FUNCTION private.reading_note_admin_text(p_target uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT n.body FROM public.reading_notes n WHERE n.id = p_target AND n.visibility <> 'me' AND n.status <> 'removed'
    AND EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_type = 'note' AND r.target_id = n.id)
$$;

REVOKE ALL ON FUNCTION private.reading_note_json(public.reading_notes, uuid, boolean), private.reading_note_notice_ok(uuid, jsonb),
  private.reading_note_announce(public.reading_notes), private.reading_note_auto_hide(uuid), private.reading_note_moderate(uuid, text),
  private.reading_note_admin_text(uuid) FROM public, anon, authenticated;

-- ------------------------------------------------------------------ what the app calls (signed-in readers only)
-- A new note (p_id empty) or a change to one's own. A change keeps the page the note is on.
CREATE OR REPLACE FUNCTION public.reading_note_save(p_id uuid, p_edition_id text, p_page_id text, p_printed_page integer, p_body text, p_visibility text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_vis text := coalesce(p_visibility, 'me'); v_body text; v_title text; v_number integer;
  e public.reading_editions; n public.reading_notes;
BEGIN
  IF NOT private.reading_feature('notes', v_uid) THEN RAISE EXCEPTION 'Not switched on' USING errcode = '22023'; END IF;
  IF v_vis NOT IN ('me', 'mutual', 'all') THEN RAISE EXCEPTION 'Invalid visibility' USING errcode = '22023'; END IF;
  IF p_printed_page IS NOT NULL AND p_printed_page NOT BETWEEN 1 AND 99999 THEN RAISE EXCEPTION 'Invalid page number' USING errcode = '22023'; END IF;
  IF v_vis = 'me' THEN
    -- a private note is the reader's own: no rules to accept, no filter
    IF char_length(coalesce(p_body, '')) > 16000 THEN RAISE EXCEPTION 'Text is empty or too long' USING errcode = '22023'; END IF;
    v_body := replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n');
    v_body := rtrim(regexp_replace(v_body, '^([ \t]*\n)+', ''), E' \t\n');
    IF btrim(v_body, E' \t\n') = '' OR char_length(v_body) > 15000 THEN RAISE EXCEPTION 'Text is empty or too long' USING errcode = '22023'; END IF;
  ELSE
    -- a shared note follows the rules of «سۆھبەت»
    PERFORM private.reading_may_post(v_uid);
    v_body := private.reading_post_text(p_body, 15000);
  END IF;
  PERFORM pg_advisory_xact_lock(88193, hashtext(v_uid::text));
  IF p_id IS NOT NULL THEN
    UPDATE public.reading_notes x SET body = v_body, visibility = v_vis,
        printed_page = CASE WHEN x.page_id IS NULL THEN NULL ELSE p_printed_page END, updated_at = clock_timestamp()
     WHERE x.id = p_id AND x.user_id = v_uid AND x.status <> 'removed' RETURNING * INTO n;
    IF n.id IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
    RETURN jsonb_build_object('result', 'saved', 'id', n.id);
  END IF;
  SELECT * INTO e FROM public.reading_editions x WHERE x.edition_key = p_edition_id AND x.status = 'published'
     AND (x.audience = 'public' OR public.is_kutadgu_admin());
  IF e.id IS NOT NULL THEN v_title := public._reading_meta(e)->>'title'; END IF;
  IF v_title IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF p_page_id IS NOT NULL THEN
    -- the page number is the book's own, not one the phone says
    SELECT p.number INTO v_number FROM public.reading_pages p WHERE p.version_id = e.published_version_id AND p.page_id = p_page_id;
    IF v_number IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  END IF;
  SELECT * INTO n FROM public.reading_notes x WHERE x.user_id = v_uid AND x.edition_key = p_edition_id
     AND x.page_id IS NOT DISTINCT FROM p_page_id AND x.status <> 'removed';
  -- never write over a note the phone had not opened
  IF n.id IS NOT NULL THEN RETURN jsonb_build_object('result', 'exists', 'id', n.id); END IF;
  IF (SELECT count(*) FROM public.reading_notes x WHERE x.user_id = v_uid AND x.created_at > clock_timestamp() - interval '24 hours') >= 200 THEN
    RAISE EXCEPTION 'Daily note limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_notes (user_id, edition_key, page_id, page_number, printed_page, book_title, body, visibility)
  VALUES (v_uid, p_edition_id, p_page_id, v_number, CASE WHEN p_page_id IS NULL THEN NULL ELSE p_printed_page END, v_title, v_body, v_vis)
  RETURNING * INTO n;
  IF v_vis <> 'me' THEN PERFORM private.reading_note_announce(n); END IF;
  RETURN jsonb_build_object('result', 'created', 'id', n.id);
END
$$;

-- works even while notes are switched off: what a reader wrote they can always take away
CREATE OR REPLACE FUNCTION public.reading_note_delete(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  DELETE FROM public.reading_notes WHERE id = p_id AND user_id = v_uid AND status <> 'removed';
  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'ok' ELSE 'not_found' END);
END
$$;

-- the whole text of one note
CREATE OR REPLACE FUNCTION public.reading_note_get(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); n public.reading_notes;
BEGIN
  SELECT * INTO n FROM public.reading_notes x WHERE x.id = p_id
     AND private.reading_note_visible(v_uid, x.user_id, x.visibility, x.status, x.edition_key);
  IF n.id IS NULL OR (n.user_id <> v_uid AND NOT private.reading_feature('notes', v_uid)) THEN RETURN jsonb_build_object('found', false); END IF;
  RETURN jsonb_build_object('found', true, 'note', private.reading_note_json(n, v_uid, true));
END
$$;

-- for the reading screen: which pages of this book (and the book itself) already have the reader's note
CREATE OR REPLACE FUNCTION public.reading_note_marks(p_edition_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'pageId', n.page_id) ORDER BY n.page_number NULLS FIRST)
    FROM public.reading_notes n WHERE n.user_id = v_uid AND n.edition_key = p_edition_id AND n.status <> 'removed'), '[]'::jsonb);
END
$$;

-- the books somebody has notes on: one's own (no key), or another reader's as far as the viewer may see
CREATE OR REPLACE FUNCTION public.reading_notes_books(p_member_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_owner uuid; v_books jsonb;
BEGIN
  v_owner := CASE WHEN p_member_key IS NULL THEN v_uid ELSE private.reading_member_of(p_member_key) END;
  IF v_owner IS NULL OR private.reading_blocked(v_uid, v_owner) THEN RETURN jsonb_build_object('found', false, 'books', '[]'::jsonb); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('editionId', b.edition_key, 'title', coalesce(b.card->>'title', b.title),
      'cover', b.card->>'cover', 'open', b.card IS NOT NULL, 'updatedAt', b.at) ORDER BY b.at DESC), '[]'::jsonb) INTO v_books
  FROM (
    SELECT n.edition_key, max(n.updated_at) AS at, (array_agg(n.book_title ORDER BY n.updated_at DESC))[1] AS title,
           private.reading_book_card(n.edition_key) AS card
    FROM public.reading_notes n
    WHERE n.user_id = v_owner AND (v_owner = v_uid OR private.reading_feature('notes', v_uid))
      AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key)
    GROUP BY n.edition_key
  ) b;
  RETURN jsonb_build_object('found', true, 'mine', v_owner = v_uid, 'person', private.reading_person(v_owner), 'books', v_books);
END
$$;

-- one book's notes: the note on the whole book first, then the pages in order
CREATE OR REPLACE FUNCTION public.reading_notes_list(p_edition_id text, p_member_key uuid DEFAULT NULL, p_offset integer DEFAULT 0, p_limit integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_owner uuid; v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_items jsonb; v_count integer;
BEGIN
  v_owner := CASE WHEN p_member_key IS NULL THEN v_uid ELSE private.reading_member_of(p_member_key) END;
  IF v_owner IS NULL OR (v_owner <> v_uid AND NOT private.reading_feature('notes', v_uid)) THEN
    RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false);
  END IF;
  SELECT count(*), coalesce(jsonb_agg(private.reading_note_json(x.note, v_uid, false) ORDER BY x.rn), '[]'::jsonb) INTO v_count, v_items
  FROM (
    SELECT n AS note, row_number() OVER (ORDER BY n.page_number NULLS FIRST, n.created_at) AS rn
    FROM public.reading_notes n
    WHERE n.user_id = v_owner AND n.edition_key = p_edition_id
      AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key)
    ORDER BY n.page_number NULLS FIRST, n.created_at OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT v_limit + 1
  ) x;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;

REVOKE ALL ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text), public.reading_note_delete(uuid),
  public.reading_note_get(uuid), public.reading_note_marks(text), public.reading_notes_books(uuid),
  public.reading_notes_list(text, uuid, integer, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text), public.reading_note_delete(uuid),
  public.reading_note_get(uuid), public.reading_note_marks(text), public.reading_notes_books(uuid),
  public.reading_notes_list(text, uuid, integer, integer) TO authenticated;

-- ------------------------------------------------------------------ reports, notifications, the switch
ALTER TABLE public.reading_reports DROP CONSTRAINT IF EXISTS reading_reports_target_type_check;
ALTER TABLE public.reading_reports ADD CONSTRAINT reading_reports_target_type_check CHECK (target_type IN ('post', 'reply', 'member', 'note'));
ALTER TABLE public.reading_notices DROP CONSTRAINT IF EXISTS reading_notices_kind_check;
ALTER TABLE public.reading_notices ADD CONSTRAINT reading_notices_kind_check CHECK (kind IN
  ('reply', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like', 'request_added', 'note'));
ALTER TABLE public.push_outbox DROP CONSTRAINT IF EXISTS push_outbox_kind_check;
ALTER TABLE public.push_outbox ADD CONSTRAINT push_outbox_kind_check CHECK (kind IN
  ('new_book', 'reply', 'order_shipped', 'order_pickup', 'post_reply', 'follow_post', 'follow', 'author_book', 'post_like', 'post_hidden', 'reply_like', 'request_added', 'note'));
ALTER TABLE public.push_settings ADD COLUMN IF NOT EXISTS note boolean NOT NULL DEFAULT true;
ALTER TABLE public.reading_forum_features DROP CONSTRAINT IF EXISTS reading_forum_features_feature_check;
ALTER TABLE public.reading_forum_features ADD CONSTRAINT reading_forum_features_feature_check CHECK (feature IN
  ('types', 'long_text', 'drafts', 'selected', 'quotes', 'rules', 'style', 'requests', 'notes'));
INSERT INTO public.reading_forum_features (feature, mode) VALUES ('notes', 'admin') ON CONFLICT (feature) DO NOTHING;

-- Replaces one phrase inside an existing function. Stops the whole change if the function does not read as expected.
CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 193: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- reporting a note: only one the reporter can read
SELECT pg_temp.patch('public.reading_report(text,uuid,text,text)', 'ELSIF p_type = ''member'' THEN',
  'ELSIF p_type = ''note'' THEN
    SELECT n.user_id, n.body INTO v_author, v_text FROM public.reading_notes n
     WHERE n.id = p_target AND n.status = ''visible'' AND private.reading_feature(''notes'', v_uid)
       AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key);
  ELSIF p_type = ''member'' THEN');
SELECT pg_temp.patch('private.reading_auto_hide(text,uuid)', 'IF p_type NOT IN (''post'', ''reply'') THEN RETURN; END IF;',
  'IF p_type = ''note'' THEN PERFORM private.reading_note_auto_hide(p_target); RETURN; END IF;
  IF p_type NOT IN (''post'', ''reply'') THEN RETURN; END IF;');

-- the shop's tools
SELECT pg_temp.patch('public.reading_admin_report_cards(boolean)', '''title'', CASE g.kind',
  '''title'', CASE g.kind WHEN ''note'' THEN (SELECT n.book_title FROM public.reading_notes n WHERE n.id = g.target)');
SELECT pg_temp.patch('public.reading_admin_report_cards(boolean)', '''exists'', CASE g.kind',
  '''exists'', CASE g.kind WHEN ''note'' THEN EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = g.target AND n.status IN (''visible'', ''hidden''))');
SELECT pg_temp.patch('public.reading_admin_report_cards(boolean)', '''hidden'', CASE g.kind',
  '''hidden'', CASE g.kind WHEN ''note'' THEN EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = g.target AND n.status = ''hidden'')');
-- the older admin page does not know notes, so it is not given them
SELECT pg_temp.patch('public.reading_admin_reports(boolean)', 'FROM public.reading_reports r WHERE (r.status = ''open'') = coalesce(p_open, true)',
  'FROM public.reading_reports r WHERE (r.status = ''open'') = coalesce(p_open, true) AND r.target_type <> ''note''');
SELECT pg_temp.patch('public.reading_admin_moderate(text,uuid,text)', 'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'')',
  'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'', ''note'')');
SELECT pg_temp.patch('public.reading_admin_moderate(text,uuid,text)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN v_found := private.reading_note_moderate(p_target, p_action);
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.patch('public.reading_admin_ban(text,uuid,integer)', 'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'')',
  'p_kind NOT IN (''post'', ''reply'', ''comment'', ''member'', ''note'')');
SELECT pg_temp.patch('public.reading_admin_ban(text,uuid,integer)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN SELECT author_id INTO v_author FROM public.reading_reports WHERE target_type = ''note'' AND target_id = p_target LIMIT 1;
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.patch('public.reading_admin_text(text,uuid)', 'ELSIF p_kind = ''comment'' THEN',
  'ELSIF p_kind = ''note'' THEN v := private.reading_note_admin_text(p_target);
  ELSIF p_kind = ''comment'' THEN');
SELECT pg_temp.patch('public.reading_admin_text(text,uuid)', 'p_kind IN (''post'', ''reply'', ''member'')', 'p_kind IN (''post'', ''reply'', ''member'', ''note'')');
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  'IF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''removed''',
  'IF s.target_type = ''note'' THEN UPDATE public.reading_notes SET status = ''removed'' WHERE id = s.target_id;
      ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''removed''');
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  'ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''visible''',
  'ELSIF s.target_type = ''note'' THEN UPDATE public.reading_notes SET status = ''visible'', hidden_by_admin = false WHERE id = s.target_id AND status = ''hidden'';
    ELSIF s.target_type = ''post'' THEN UPDATE public.reading_posts SET status = ''visible''');

-- notifications: the switch, the send, and the two lists
SELECT pg_temp.patch('private.reading_notify(uuid,uuid,text,text,text,jsonb,text)', 'WHEN ''follow'' THEN s.new_follower ELSE',
  'WHEN ''follow'' THEN s.new_follower WHEN ''note'' THEN s.note ELSE');
SELECT pg_temp.patch('public.reading_sender_claim()', 'WHEN ''post_hidden'' THEN true',
  'WHEN ''post_hidden'' THEN true WHEN ''note'' THEN coalesce(s.note, true)');
SELECT pg_temp.patch('public.reading_sender_claim()', 'NOT private.reading_blocked(t.user_id, o.actor_id))',
  'NOT private.reading_blocked(t.user_id, o.actor_id))
      AND (o.kind <> ''note'' OR private.reading_note_notice_ok(t.user_id, o.data))');
SELECT pg_temp.patch('public.reading_bell_list(text,boolean,timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT id FROM hidden))',
  'n.actor_id NOT IN (SELECT id FROM hidden))
      AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.patch('public.reading_notices_list(timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT id FROM hidden))',
  'n.actor_id NOT IN (SELECT id FROM hidden))
      AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.patch('public.reading_notices_list(timestamp with time zone,integer)', 'n.actor_id NOT IN (SELECT private.reading_hidden(v_uid)))',
  'n.actor_id NOT IN (SELECT private.reading_hidden(v_uid)))
               AND (n.kind <> ''note'' OR private.reading_note_notice_ok(v_uid, n.data))');
SELECT pg_temp.patch('public.reading_notify_settings_get()', '''postLike'', coalesce(s.post_like, true)',
  '''postLike'', coalesce(s.post_like, true), ''note'', coalesce(s.note, true)');
SELECT pg_temp.patch('public.reading_notify_settings_set(jsonb)', 'post_like = coalesce((v->>''postLike'')::boolean, post_like),',
  'post_like = coalesce((v->>''postLike'')::boolean, post_like), note = coalesce((v->>''note'')::boolean, note),');

NOTIFY pgrst, 'reload schema';

COMMIT;
