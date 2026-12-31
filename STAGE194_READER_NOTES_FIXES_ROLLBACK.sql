-- Undoes Stage 194 and goes back to Stage 193. No note is deleted. A note whose edition was removed is moved
-- under a key of its own first, so that the older rule cannot show it on a book added again. Lost: the daily
-- creation counts and any follower still waiting to be told. Kept, because they only protect: the removal of report
-- copies when an account is deleted, where each ban came from, and the reading of one report copy that the admin
-- page uses. The Stage 193 undo removes those too. Safe to run twice.
-- Roll back the send-push function only after this, or not at all: it works with and without the check.
-- reading_note_save and reading_notes_list go back to their Stage 193 parameters: take back an app that calls the new ones first.

BEGIN;

DO $$ BEGIN IF to_regclass('public.reading_notes') IS NULL THEN RAISE EXCEPTION 'Stage 193 is not applied: nothing to undo'; END IF; END $$;

DO $$
BEGIN
  -- nested: cron.job may only be named where the extension is there
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'reading-note-tick') THEN PERFORM cron.unschedule('reading-note-tick'); END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'reading_notes' AND column_name = 'edition_id') THEN
    UPDATE public.reading_notes n SET edition_key = 'gone-' || replace(coalesce(n.edition_id, n.id)::text, '-', '')
     WHERE n.edition_key NOT LIKE 'gone-%'
       AND NOT EXISTS (SELECT 1 FROM public.reading_editions e WHERE e.id = n.edition_id AND e.edition_key = n.edition_key);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION pg_temp.unpatch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) = 0 THEN RETURN; END IF;
  EXECUTE replace(v_def, p_new, p_old);
END
$$;

SELECT pg_temp.unpatch('public.reading_sender_claim()',
  $p$  WITH picked AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.status = 'queued' OR (o.status = 'sending' AND o.claimed_at < now() - interval '10 minutes')
    ORDER BY o.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), claimed AS ($p$,
  $p$  -- orders and «سۆھبەت» are taken first; notes get what is left, never more than 20 of the 50 places
  WITH others AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.kind <> 'note' AND o.status IN ('queued', 'sending') AND (o.status = 'queued' OR o.claimed_at < now() - interval '10 minutes')
    ORDER BY o.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), notes AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.kind = 'note' AND o.status IN ('queued', 'sending') AND (o.status = 'queued' OR o.claimed_at < now() - interval '10 minutes')
    ORDER BY o.id LIMIT greatest(0, least(20, 50 - (SELECT count(*) FROM others))) FOR UPDATE SKIP LOCKED
  ), picked AS (
    SELECT id FROM others UNION ALL SELECT id FROM notes
  ), claimed AS ($p$);
SELECT pg_temp.unpatch('public.reading_sender_claim()',
  $p$'data', o.data) ORDER BY o.id)
    FROM public.push_outbox o
    JOIN public.push_tokens t ON o.user_id IS NULL OR t.user_id = o.user_id
    LEFT JOIN public.push_settings s ON s.user_id = t.user_id
    WHERE o.id = ANY (coalesce(v_ids, '{}'::bigint[]))
      AND (o.actor_id IS NULL OR NOT private.reading_blocked(t.user_id, o.actor_id))
      AND (o.kind <> 'note' OR private.reading_note_notice_ok(t.user_id, o.data))
      AND CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'request_added' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true)
            WHEN 'post_reply' THEN coalesce(s.post_reply, true) WHEN 'follow_post' THEN coalesce(s.follow_post, true)
            WHEN 'follow' THEN coalesce(s.new_follower, true) WHEN 'author_book' THEN coalesce(s.author_book, true)
            WHEN 'post_like' THEN coalesce(s.post_like, true) WHEN 'reply_like' THEN coalesce(s.post_like, true)
            WHEN 'post_hidden' THEN true WHEN 'note' THEN coalesce(s.note, true)
            ELSE coalesce(s.order_updates, true) END$p$,
  $p$'data', o.data) ORDER BY (o.kind = 'note'), o.id)
    FROM public.push_outbox o
    JOIN public.push_tokens t ON o.user_id IS NULL OR t.user_id = o.user_id
    WHERE o.id = ANY (coalesce(v_ids, '{}'::bigint[]))
      AND private.reading_push_allowed(t.user_id, o)$p$);
SELECT pg_temp.unpatch('public.reading_report(text,uuid,text,text)',
  $p$FROM public.reading_posts WHERE id = p_target AND status = 'visible';$p$,
  $p$FROM public.reading_posts WHERE id = p_target AND status = 'visible' AND NOT private.reading_blocked(v_uid, user_id);$p$);
SELECT pg_temp.unpatch('public.reading_report(text,uuid,text,text)',
  $p$SELECT user_id, body INTO v_author, v_text FROM public.reading_post_replies WHERE id = p_target AND status = 'visible';$p$,
  $p$-- as in the thread: the reply and its post must both be ones this reader can see
    SELECT x.user_id, x.body INTO v_author, v_text FROM public.reading_post_replies x JOIN public.reading_posts p ON p.id = x.post_id
     WHERE x.id = p_target AND x.status = 'visible' AND (p.status = 'visible' OR (p.status = 'hidden' AND p.user_id = v_uid))
       AND NOT private.reading_blocked(v_uid, x.user_id) AND NOT private.reading_blocked(v_uid, p.user_id);$p$);
SELECT pg_temp.unpatch('public.reading_report(text,uuid,text,text)',
  $p$private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key);$p$,
  $p$private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_id);$p$);
SELECT pg_temp.unpatch('private.reading_report_add(uuid,text,uuid,uuid,text,text,text)',
  $p$r.created_at > now() - interval '24 hours') >= 30 THEN$p$,
  $p$r.created_at > now() - interval '24 hours' AND (r.target_type = 'note') = (p_type = 'note')) >= 30 THEN$p$);
SELECT pg_temp.unpatch('public.reading_bell_list(text,boolean,timestamp with time zone,integer)',
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data))$p$,
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data)) AND (n.kind <> 'post_hidden' OR NOT n.data ? 'noteId' OR private.reading_feature('notes', v_uid))$p$);
SELECT pg_temp.unpatch('public.reading_notices_list(timestamp with time zone,integer)',
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data))$p$,
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data)) AND (n.kind <> 'post_hidden' OR NOT n.data ? 'noteId' OR private.reading_feature('notes', v_uid))$p$);

DROP FUNCTION IF EXISTS public.reading_sender_recheck(bigint[], text[]);
DROP FUNCTION IF EXISTS private.reading_push_allowed(uuid, public.push_outbox);
DROP FUNCTION IF EXISTS private.reading_note_tick();

DROP POLICY IF EXISTS reading_notes_read ON public.reading_notes;
DROP FUNCTION IF EXISTS private.reading_note_visible(uuid, uuid, text, text, uuid);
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
GRANT EXECUTE ON FUNCTION private.reading_note_visible(uuid, uuid, text, text, text) TO authenticated;
CREATE POLICY reading_notes_read ON public.reading_notes FOR SELECT TO authenticated
  USING (private.reading_note_visible(auth.uid(), user_id, visibility, status, edition_key));

CREATE OR REPLACE FUNCTION private.reading_note_notice_ok(p_user uuid, p_data jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = (p_data->>'noteId')::uuid
    AND private.reading_note_visible(p_user, n.user_id, n.visibility, n.status, n.edition_key))
$$;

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

CREATE OR REPLACE FUNCTION private.reading_note_admin_text(p_target uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT n.body FROM public.reading_notes n WHERE n.id = p_target AND n.visibility <> 'me' AND n.status <> 'removed'
    AND EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_type = 'note' AND r.target_id = n.id)
$$;

DROP FUNCTION IF EXISTS public.reading_note_save(uuid, text, text, integer, text, text, integer);
DROP FUNCTION IF EXISTS public.reading_notes_list(text, uuid, integer, uuid, integer, timestamptz);
CREATE OR REPLACE FUNCTION private.reading_note_json(n public.reading_notes, p_viewer uuid, p_full boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('id', n.id, 'editionId', n.edition_key, 'pageId', n.page_id, 'pageNumber', n.page_number,
      'printedPage', n.printed_page, 'body', CASE WHEN p_full THEN n.body ELSE left(n.body, 600) END,
      'long', NOT p_full AND char_length(n.body) > 600, 'mine', n.user_id = p_viewer, 'createdAt', n.created_at, 'updatedAt', n.updated_at)
    || CASE WHEN n.user_id = p_viewer THEN jsonb_build_object('visibility', n.visibility, 'hidden', n.status = 'hidden',
         'hiddenByAdmin', n.status = 'hidden' AND n.hidden_by_admin) ELSE '{}'::jsonb END
$$;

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

CREATE OR REPLACE FUNCTION public.reading_note_marks(p_edition_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'pageId', n.page_id) ORDER BY n.page_number NULLS FIRST)
    FROM public.reading_notes n WHERE n.user_id = v_uid AND n.edition_key = p_edition_id AND n.status <> 'removed'), '[]'::jsonb);
END
$$;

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

DROP INDEX IF EXISTS public.reading_notes_book_once;
DROP INDEX IF EXISTS public.reading_notes_page_once;
CREATE UNIQUE INDEX reading_notes_book_once ON public.reading_notes (user_id, edition_key) WHERE page_id IS NULL AND status <> 'removed';
CREATE UNIQUE INDEX reading_notes_page_once ON public.reading_notes (user_id, edition_key, page_id) WHERE page_id IS NOT NULL AND status <> 'removed';
REVOKE ALL ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text), public.reading_notes_list(text, uuid, integer, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text), public.reading_notes_list(text, uuid, integer, integer) TO authenticated;

DROP INDEX IF EXISTS public.reading_notes_list_idx;
ALTER TABLE public.reading_notes DROP COLUMN IF EXISTS revision;
ALTER TABLE public.reading_notes DROP COLUMN IF EXISTS edition_id;
DROP TABLE IF EXISTS public.reading_note_creations;
DROP TABLE IF EXISTS public.reading_note_fanout;
DROP INDEX IF EXISTS public.reading_note_announced_follower_idx;
DROP INDEX IF EXISTS public.reading_follows_followed_follower_idx;
DROP INDEX IF EXISTS public.push_outbox_waiting_idx;
DROP INDEX IF EXISTS public.push_outbox_waiting_note_idx;
DROP INDEX IF EXISTS public.reading_reports_reporter_idx;
DROP INDEX IF EXISTS public.reading_reports_target_idx;

NOTIFY pgrst, 'reload schema';

COMMIT;
