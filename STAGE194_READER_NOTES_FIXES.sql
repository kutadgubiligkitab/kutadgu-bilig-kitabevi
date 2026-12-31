-- Stage 194: fixes to readers' notes (Stage 193) and to «سۆھبەت» reports.
--
--  1. Deleting an account removes the copies of that reader's reported notes.
--  2. A note belongs to the edition it was written on. A book added again never picks up older shared notes.
--  3. Every new note is counted for the daily limit; deleting one gives nothing back.
--  4. While the 'notes' switch leaves a reader out, they read no note and get no note notification. Deleting still works.
--  5. The sender asks again, just before each batch, who may still get each message.
--  6. Followers are told in small batches by their own minute job, with caps; notes never hold back other messages.
--  7. Indexes for the report lookups; note reports have their own daily limit.
--  8. A forum post or reply can be reported only by someone who can see it.
--  9. A ban remembers where it came from, so undoing notes can treat bans given from a note.
-- 10. The shop reads exactly the report copy a card shows.
--     Notes are not usable on children's books.
-- 11. A change names the revision it was made from, so an older copy cannot write over a newer note or share it again.
-- 12. The marks carry each note's page number.
-- 13. A new page note finds the writer's note from a replaced upload by its page number.
-- 14. The list goes on after the last note shown, not from a count.
--
-- reading_note_save and reading_notes_list get new parameters: an app that calls them needs this stage first.
--
-- Needs Stage 193. Existing functions that are not about notes are changed by replacing phrases inside them, so
-- the live wording is left as it is. Safe to run twice.

BEGIN;

DO $$ BEGIN IF to_regclass('public.reading_notes') IS NULL THEN RAISE EXCEPTION 'Stage 194 needs Stage 193'; END IF; END $$;

-- Replaces one phrase inside an existing function. Stops the whole change if the function does not read as expected.
CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 194: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

-- ------------------------------------------------------------------ 1. account deletion
-- When an account is deleted the database empties author_id. For a note, the copy of the text goes with it.
-- A note its writer deletes keeps its report copy until the usual 30 days after the shop has decided.
CREATE OR REPLACE FUNCTION private.reading_report_forget_note()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.reading_reports WHERE id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.reading_report_forget_note() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS reading_reports_forget_note ON public.reading_reports;
CREATE TRIGGER reading_reports_forget_note AFTER UPDATE OF author_id ON public.reading_reports FOR EACH ROW
  WHEN (OLD.target_type = 'note' AND OLD.author_id IS NOT NULL AND NEW.author_id IS NULL)
  EXECUTE FUNCTION private.reading_report_forget_note();
DELETE FROM public.reading_reports WHERE target_type = 'note' AND author_id IS NULL;

-- ------------------------------------------------------------------ tables
-- the edition a note was written on; an edition's id is never used again, its key can be
ALTER TABLE public.reading_notes ADD COLUMN IF NOT EXISTS edition_id uuid;
-- goes up each time the writer saves a change
ALTER TABLE public.reading_notes ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS reading_notes_list_idx ON public.reading_notes (user_id, edition_key, page_number NULLS FIRST, created_at, id);
UPDATE public.reading_notes n SET edition_id = e.id FROM public.reading_editions e
 WHERE n.edition_id IS NULL AND e.edition_key = n.edition_key AND e.created_at <= n.created_at;
DROP INDEX IF EXISTS public.reading_notes_book_once;
DROP INDEX IF EXISTS public.reading_notes_page_once;
CREATE UNIQUE INDEX reading_notes_book_once ON public.reading_notes (user_id, edition_id) WHERE page_id IS NULL AND status <> 'removed';
CREATE UNIQUE INDEX reading_notes_page_once ON public.reading_notes (user_id, edition_id, page_id) WHERE page_id IS NOT NULL AND status <> 'removed';

-- one row for every note created, kept for a day: the daily limit counts these, not the notes that are left
CREATE TABLE IF NOT EXISTS public.reading_note_creations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS reading_note_creations_idx ON public.reading_note_creations (user_id, created_at);
INSERT INTO public.reading_note_creations (user_id, created_at)
  SELECT n.user_id, n.created_at FROM public.reading_notes n
   WHERE n.created_at > now() - interval '24 hours' AND NOT EXISTS (SELECT 1 FROM public.reading_note_creations);

-- shared notes whose followers are still to be told; kept a day, also to cap how many one writer announces
CREATE TABLE IF NOT EXISTS public.reading_note_fanout (
  note_id uuid PRIMARY KEY,
  writer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  after_follower uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at timestamptz
);
CREATE INDEX IF NOT EXISTS reading_note_fanout_writer_idx ON public.reading_note_fanout (writer_id, created_at);
CREATE INDEX IF NOT EXISTS reading_note_fanout_waiting_idx ON public.reading_note_fanout (created_at) WHERE done_at IS NULL;
ALTER TABLE public.reading_note_creations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_note_fanout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reading_note_creations, public.reading_note_fanout FROM public, anon, authenticated;

CREATE INDEX IF NOT EXISTS reading_note_announced_follower_idx ON public.reading_note_announced (follower_id, announced_at);
CREATE INDEX IF NOT EXISTS reading_follows_followed_follower_idx ON public.reading_follows (followed_id, follower_id);
CREATE INDEX IF NOT EXISTS push_outbox_waiting_idx ON public.push_outbox (id) WHERE status IN ('queued', 'sending') AND kind <> 'note';
CREATE INDEX IF NOT EXISTS push_outbox_waiting_note_idx ON public.push_outbox (id) WHERE status IN ('queued', 'sending') AND kind = 'note';
-- ------------------------------------------------------------------ 7. report lookups
CREATE INDEX IF NOT EXISTS reading_reports_reporter_idx ON public.reading_reports (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reading_reports_target_idx ON public.reading_reports (target_type, target_id, status);

-- ------------------------------------------------------------------ the one rule
-- Now also: the switch must include the viewer, the note must belong to an edition that is out under the same id,
-- and nobody else's note is shown on a children's book.
DROP POLICY IF EXISTS reading_notes_read ON public.reading_notes;
DROP FUNCTION IF EXISTS private.reading_note_visible(uuid, uuid, text, text, text);
CREATE OR REPLACE FUNCTION private.reading_note_visible(p_viewer uuid, p_owner uuid, p_visibility text, p_status text, p_edition_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(CASE
    WHEN p_viewer IS NULL OR p_owner IS NULL OR p_status = 'removed' THEN false
    WHEN NOT private.reading_feature('notes', p_viewer) THEN false
    WHEN p_viewer = p_owner THEN true
    ELSE p_status = 'visible' AND p_visibility IN ('mutual', 'all')
      AND EXISTS (SELECT 1 FROM public.reading_editions e
                  WHERE e.id = p_edition_id AND e.status = 'published' AND e.audience = 'public' AND NOT e.is_kids)
      AND NOT private.reading_blocked(p_viewer, p_owner)
      AND (p_visibility = 'all' OR (
        EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_viewer AND f.followed_id = p_owner)
        AND EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_owner AND f.followed_id = p_viewer)))
    END, false)
$$;
REVOKE ALL ON FUNCTION private.reading_note_visible(uuid, uuid, text, text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.reading_note_visible(uuid, uuid, text, text, uuid) TO authenticated;
CREATE POLICY reading_notes_read ON public.reading_notes FOR SELECT TO authenticated
  USING (private.reading_note_visible(auth.uid(), user_id, visibility, status, edition_id));

-- a notification about a note is for a follower who may still read it
CREATE OR REPLACE FUNCTION private.reading_note_notice_ok(p_user uuid, p_data jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.reading_notes n WHERE n.id = (p_data->>'noteId')::uuid
    AND private.reading_note_visible(p_user, n.user_id, n.visibility, n.status, n.edition_id)
    AND EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_user AND f.followed_id = n.user_id))
$$;

-- ------------------------------------------------------------------ 6. telling followers, away from the save
-- saving only puts the note in the line; at most three notes of one writer a day
CREATE OR REPLACE FUNCTION private.reading_note_announce(n public.reading_notes)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.followed_id = n.user_id) THEN RETURN; END IF;
  -- the caller holds the writer's lock
  IF (SELECT count(*) FROM public.reading_note_fanout j WHERE j.writer_id = n.user_id AND j.created_at > clock_timestamp() - interval '24 hours') >= 3 THEN RETURN; END IF;
  INSERT INTO public.reading_note_fanout (note_id, writer_id) VALUES (n.id, n.user_id) ON CONFLICT DO NOTHING;
END
$$;

-- runs every minute: at most 200 followers a run, oldest note first; a reader is told of at most five notes a day
CREATE OR REPLACE FUNCTION private.reading_note_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE j public.reading_note_fanout; n public.reading_notes; v_title text; v_line text; v_data jsonb; f record;
  v_left integer := 200; v_asked integer; v_seen integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(88194, 0) THEN RETURN; END IF;
  DELETE FROM public.reading_note_fanout x WHERE x.created_at < clock_timestamp() - interval '24 hours';
  DELETE FROM public.reading_note_creations c WHERE c.created_at < clock_timestamp() - interval '24 hours';
  DELETE FROM public.reading_note_announced a WHERE a.announced_at < clock_timestamp() - interval '2 days';
  FOR j IN SELECT * FROM public.reading_note_fanout x WHERE x.done_at IS NULL ORDER BY x.created_at FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN v_left <= 0;
    -- one note that fails must not stop the others
    BEGIN
      SELECT * INTO n FROM public.reading_notes x WHERE x.id = j.note_id AND x.status = 'visible' AND x.visibility <> 'me';
      v_title := NULL; v_seen := 0; v_asked := v_left;
      IF n.id IS NOT NULL THEN
        SELECT private.reading_book_card(e.edition_key)->>'title' INTO v_title FROM public.reading_editions e WHERE e.id = n.edition_id;
      END IF;
      IF v_title IS NOT NULL THEN
        -- one line, no title, none of the note's text; 'member' is a kind of link older copies of the app can open
        v_line := private.reading_name(n.user_id) || ' «' || v_title || '» ھەققىدە خاتىرە يازدى.';
        v_data := jsonb_build_object('type', 'member', 'memberKey', (SELECT m.member_key FROM public.reading_member_profiles m WHERE m.user_id = n.user_id),
          'editionId', n.edition_key, 'noteId', n.id);
        FOR f IN SELECT x.follower_id FROM public.reading_follows x
          WHERE x.followed_id = n.user_id AND (j.after_follower IS NULL OR x.follower_id > j.after_follower)
          ORDER BY x.follower_id LIMIT v_asked LOOP
          v_seen := v_seen + 1;
          j.after_follower := f.follower_id;
          CONTINUE WHEN NOT private.reading_note_visible(f.follower_id, n.user_id, n.visibility, n.status, n.edition_id);
          -- counted from what was announced, so clearing one's notifications does not reset it
          CONTINUE WHEN (SELECT count(*) FROM public.reading_note_announced x
            WHERE x.follower_id = f.follower_id AND x.announced_at > clock_timestamp() - interval '24 hours') >= 5;
          -- once a day for one writer and one book
          INSERT INTO public.reading_note_announced AS a (writer_id, follower_id, edition_key, announced_at)
          VALUES (n.user_id, f.follower_id, n.edition_key, clock_timestamp())
          ON CONFLICT (writer_id, follower_id, edition_key) DO UPDATE SET announced_at = excluded.announced_at
            WHERE a.announced_at <= clock_timestamp() - interval '24 hours';
          CONTINUE WHEN NOT FOUND;
          PERFORM private.reading_notify(f.follower_id, n.user_id, 'note', '', v_line, v_data, 'note:' || n.id || ':' || f.follower_id);
        END LOOP;
      END IF;
      v_left := v_left - v_seen;
      UPDATE public.reading_note_fanout x SET after_follower = j.after_follower,
        done_at = CASE WHEN v_title IS NULL OR v_seen < v_asked THEN clock_timestamp() END WHERE x.note_id = j.note_id;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'reading_note_tick: note % skipped: %', j.note_id, SQLERRM;
      UPDATE public.reading_note_fanout x SET done_at = clock_timestamp() WHERE x.note_id = j.note_id;
    END;
  END LOOP;
END
$$;

-- the current text only while the edition the note was written on is out; otherwise the report copy is what is left
CREATE OR REPLACE FUNCTION private.reading_note_admin_text(p_target uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT n.body FROM public.reading_notes n WHERE n.id = p_target AND n.visibility <> 'me' AND n.status <> 'removed'
    AND EXISTS (SELECT 1 FROM public.reading_editions e WHERE e.id = n.edition_id AND e.status = 'published' AND e.audience = 'public')
    AND EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_type = 'note' AND r.target_id = n.id)
$$;
REVOKE ALL ON FUNCTION private.reading_note_tick(), private.reading_note_notice_ok(uuid, jsonb), private.reading_note_announce(public.reading_notes),
  private.reading_note_admin_text(uuid) FROM public, anon, authenticated;

-- ------------------------------------------------------------------ what the app calls
-- the revision is for the writer only, like the visibility
CREATE OR REPLACE FUNCTION private.reading_note_json(n public.reading_notes, p_viewer uuid, p_full boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('id', n.id, 'editionId', n.edition_key, 'pageId', n.page_id, 'pageNumber', n.page_number,
      'printedPage', n.printed_page, 'body', CASE WHEN p_full THEN n.body ELSE left(n.body, 600) END,
      'long', NOT p_full AND char_length(n.body) > 600, 'mine', n.user_id = p_viewer, 'createdAt', n.created_at, 'updatedAt', n.updated_at)
    || CASE WHEN n.user_id = p_viewer THEN jsonb_build_object('visibility', n.visibility, 'hidden', n.status = 'hidden',
         'hiddenByAdmin', n.status = 'hidden' AND n.hidden_by_admin, 'revision', n.revision) ELSE '{}'::jsonb END
$$;

-- the old signature goes first, so that a call can only mean one function
DROP FUNCTION IF EXISTS public.reading_note_save(uuid, text, text, integer, text, text);
CREATE OR REPLACE FUNCTION public.reading_note_save(p_id uuid, p_edition_id text, p_page_id text, p_printed_page integer, p_body text, p_visibility text,
  p_revision integer DEFAULT NULL)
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
    IF EXISTS (SELECT 1 FROM public.reading_notes x JOIN public.reading_editions k ON k.id = x.edition_id
               WHERE x.id = p_id AND x.user_id = v_uid AND k.is_kids) THEN
      RAISE EXCEPTION 'Not for children''s books' USING errcode = '22023';
    END IF;
    -- only the copy the writer is looking at may be changed; a missing revision counts as an old one
    UPDATE public.reading_notes x SET body = v_body, visibility = v_vis,
        printed_page = CASE WHEN x.page_id IS NULL THEN NULL ELSE p_printed_page END, updated_at = clock_timestamp(), revision = x.revision + 1
     WHERE x.id = p_id AND x.user_id = v_uid AND x.status <> 'removed' AND x.revision = p_revision RETURNING * INTO n;
    IF n.id IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.reading_notes x WHERE x.id = p_id AND x.user_id = v_uid AND x.status <> 'removed') THEN
        RETURN jsonb_build_object('result', 'stale', 'id', p_id);
      END IF;
      RAISE EXCEPTION 'Not found' USING errcode = 'P0002';
    END IF;
    RETURN jsonb_build_object('result', 'saved', 'id', n.id);
  END IF;
  SELECT * INTO e FROM public.reading_editions x WHERE x.edition_key = p_edition_id AND x.status = 'published'
     AND (x.audience = 'public' OR public.is_kutadgu_admin());
  IF e.id IS NOT NULL THEN v_title := public._reading_meta(e)->>'title'; END IF;
  IF v_title IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  IF e.is_kids THEN RAISE EXCEPTION 'Not for children''s books' USING errcode = '22023'; END IF;
  IF p_page_id IS NOT NULL THEN
    -- the page number is the book's own, not one the phone says
    SELECT p.number INTO v_number FROM public.reading_pages p WHERE p.version_id = e.published_version_id AND p.page_id = p_page_id;
    IF v_number IS NULL THEN RAISE EXCEPTION 'Not found' USING errcode = 'P0002'; END IF;
  END IF;
  SELECT * INTO n FROM public.reading_notes x WHERE x.user_id = v_uid AND x.edition_id = e.id
     AND x.page_id IS NOT DISTINCT FROM p_page_id AND x.status <> 'removed';
  -- after a new upload a page has a new id: the note left on the replaced page with this number is this page's note
  IF n.id IS NULL AND p_page_id IS NOT NULL THEN
    SELECT * INTO n FROM public.reading_notes x WHERE x.user_id = v_uid AND x.edition_id = e.id AND x.page_number = v_number
       AND x.status <> 'removed'
       AND NOT EXISTS (SELECT 1 FROM public.reading_pages p WHERE p.version_id = e.published_version_id AND p.page_id = x.page_id)
     ORDER BY x.updated_at DESC, x.id LIMIT 1;
  END IF;
  -- never write over a note the phone had not opened
  IF n.id IS NOT NULL THEN RETURN jsonb_build_object('result', 'exists', 'id', n.id); END IF;
  -- counted under the writer's lock, so two saves at once cannot both take the last place
  DELETE FROM public.reading_note_creations c WHERE c.user_id = v_uid AND c.created_at <= clock_timestamp() - interval '24 hours';
  IF (SELECT count(*) FROM public.reading_note_creations c WHERE c.user_id = v_uid) >= 200 THEN
    RAISE EXCEPTION 'Daily note limit' USING errcode = 'P0605';
  END IF;
  INSERT INTO public.reading_notes (user_id, edition_key, edition_id, page_id, page_number, printed_page, book_title, body, visibility)
  VALUES (v_uid, p_edition_id, e.id, p_page_id, v_number, CASE WHEN p_page_id IS NULL THEN NULL ELSE p_printed_page END, v_title, v_body, v_vis)
  RETURNING * INTO n;
  INSERT INTO public.reading_note_creations (user_id) VALUES (v_uid);
  IF v_vis <> 'me' THEN PERFORM private.reading_note_announce(n); END IF;
  RETURN jsonb_build_object('result', 'created', 'id', n.id);
END
$$;
REVOKE ALL ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reading_note_save(uuid, text, text, integer, text, text, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.reading_note_get(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); n public.reading_notes;
BEGIN
  SELECT * INTO n FROM public.reading_notes x WHERE x.id = p_id
     AND private.reading_note_visible(v_uid, x.user_id, x.visibility, x.status, x.edition_id);
  IF n.id IS NULL THEN RETURN jsonb_build_object('found', false); END IF;
  RETURN jsonb_build_object('found', true, 'note', private.reading_note_json(n, v_uid, true));
END
$$;

-- only the notes written on the edition that is out now
CREATE OR REPLACE FUNCTION public.reading_note_marks(p_edition_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member();
BEGIN
  IF NOT private.reading_feature('notes', v_uid) THEN RETURN '[]'::jsonb; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'pageId', n.page_id, 'pageNumber', n.page_number) ORDER BY n.page_number NULLS FIRST)
    FROM public.reading_notes n JOIN public.reading_editions e ON e.id = n.edition_id AND e.edition_key = p_edition_id
    WHERE n.user_id = v_uid AND n.status <> 'removed'), '[]'::jsonb);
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
    WHERE n.user_id = v_owner AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_id)
    GROUP BY n.edition_key
  ) b;
  RETURN jsonb_build_object('found', true, 'mine', v_owner = v_uid, 'person', private.reading_person(v_owner), 'books', v_books);
END
$$;

-- the next notes are the ones standing after the last one shown, so nothing is skipped when an earlier note has gone
DROP FUNCTION IF EXISTS public.reading_notes_list(text, uuid, integer, integer);
CREATE OR REPLACE FUNCTION public.reading_notes_list(p_edition_id text, p_member_key uuid DEFAULT NULL, p_limit integer DEFAULT 30,
  p_after_id uuid DEFAULT NULL, p_after_page integer DEFAULT NULL, p_after_created timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_uid uuid := private.reading_member(); v_owner uuid; v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_items jsonb; v_count integer;
BEGIN
  v_owner := CASE WHEN p_member_key IS NULL THEN v_uid ELSE private.reading_member_of(p_member_key) END;
  IF v_owner IS NULL THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'more', false); END IF;
  SELECT count(*), coalesce(jsonb_agg(private.reading_note_json(x.note, v_uid, false) ORDER BY x.rn), '[]'::jsonb) INTO v_count, v_items
  FROM (
    SELECT n AS note, row_number() OVER (ORDER BY n.page_number NULLS FIRST, n.created_at, n.id) AS rn
    FROM public.reading_notes n
    WHERE n.user_id = v_owner AND n.edition_key = p_edition_id
      AND private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_id)
      -- the values are compared, not the note looked up, so this also works when that note is gone; no page is 0
      AND (p_after_id IS NULL OR (coalesce(n.page_number, 0), n.created_at, n.id) > (coalesce(p_after_page, 0), p_after_created, p_after_id))
    ORDER BY n.page_number NULLS FIRST, n.created_at, n.id LIMIT v_limit + 1
  ) x;
  IF v_count > v_limit THEN v_items := v_items - v_limit; END IF;
  RETURN jsonb_build_object('items', v_items, 'more', v_count > v_limit);
END
$$;
REVOKE ALL ON FUNCTION public.reading_notes_list(text, uuid, integer, uuid, integer, timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reading_notes_list(text, uuid, integer, uuid, integer, timestamptz) TO authenticated;

-- ------------------------------------------------------------------ 5. who may still get a message
-- One rule for taking messages from the line and for the check just before each batch is sent.
CREATE OR REPLACE FUNCTION private.reading_push_allowed(p_user uuid, o public.push_outbox)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (o.actor_id IS NULL OR NOT private.reading_blocked(p_user, o.actor_id))
    AND (o.kind <> 'note' OR private.reading_note_notice_ok(p_user, o.data))
    AND (o.kind <> 'post_hidden' OR NOT o.data ? 'noteId' OR private.reading_feature('notes', p_user))
    AND (o.kind <> 'follow' OR o.actor_id IS NULL
         OR EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = o.actor_id AND f.followed_id = p_user))
    AND (o.kind <> 'follow_post' OR o.actor_id IS NULL
         OR EXISTS (SELECT 1 FROM public.reading_follows f WHERE f.follower_id = p_user AND f.followed_id = o.actor_id))
    AND (o.kind <> 'author_book' OR EXISTS (SELECT 1 FROM public.reading_editions e
         CROSS JOIN LATERAL private.reading_edition_authors(e) a(id)
         JOIN public.reading_author_follows w ON w.author_id = a.id
         WHERE e.edition_key = o.data->>'editionId' AND w.user_id = p_user))
    AND (SELECT CASE o.kind WHEN 'new_book' THEN coalesce(s.new_book, true) WHEN 'request_added' THEN coalesce(s.new_book, true) WHEN 'reply' THEN coalesce(s.reply, true)
            WHEN 'post_reply' THEN coalesce(s.post_reply, true) WHEN 'follow_post' THEN coalesce(s.follow_post, true)
            WHEN 'follow' THEN coalesce(s.new_follower, true) WHEN 'author_book' THEN coalesce(s.author_book, true)
            WHEN 'post_like' THEN coalesce(s.post_like, true) WHEN 'reply_like' THEN coalesce(s.post_like, true)
            WHEN 'post_hidden' THEN true WHEN 'note' THEN coalesce(s.note, true)
            ELSE coalesce(s.order_updates, true) END
         FROM (SELECT 1) one LEFT JOIN public.push_settings s ON s.user_id = p_user)
$$;
REVOKE ALL ON FUNCTION private.reading_push_allowed(uuid, public.push_outbox) FROM public, anon, authenticated;

-- the sender asks this right before each batch: of these messages, which may still go to which phone
CREATE OR REPLACE FUNCTION public.reading_sender_recheck(p_ids bigint[], p_tokens text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('outboxId', o.id, 'token', t.token)), '[]'::jsonb)
  FROM public.push_outbox o
  JOIN public.push_tokens t ON o.user_id IS NULL OR t.user_id = o.user_id
  WHERE o.id = ANY (coalesce(p_ids, '{}'::bigint[])) AND t.token = ANY (coalesce(p_tokens, '{}'::text[])) AND o.status = 'sending'
    AND private.reading_push_allowed(t.user_id, o)
$$;
REVOKE ALL ON FUNCTION public.reading_sender_recheck(bigint[], text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reading_sender_recheck(bigint[], text[]) TO service_role;

-- ------------------------------------------------------------------ 10. the report copy a card shows
CREATE OR REPLACE FUNCTION public.reading_admin_report_text(p_report_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v text;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT r.snapshot INTO v FROM public.reading_reports r WHERE r.id = p_report_id;
  IF v IS NULL THEN SELECT r.snapshot INTO v FROM public.reading_comment_reports r WHERE r.id = p_report_id; END IF;
  RETURN jsonb_build_object('found', v IS NOT NULL, 'text', v);
END
$$;
REVOKE ALL ON FUNCTION public.reading_admin_report_text(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reading_admin_report_text(uuid) TO authenticated;

-- ------------------------------------------------------------------ 9. where a ban came from
ALTER TABLE public.reading_comment_bans ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.reading_comment_bans ADD COLUMN IF NOT EXISTS before_note jsonb;
-- a ban given from a note keeps the ban it replaced, so undoing notes can put that one back
CREATE OR REPLACE FUNCTION private.reading_ban_keep_previous()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.source IS DISTINCT FROM 'note' THEN NEW.before_note := NULL;
  ELSIF TG_OP = 'UPDATE' AND OLD.source IS DISTINCT FROM 'note' THEN
    NEW.before_note := jsonb_build_object('display_name', OLD.display_name, 'created_at', OLD.created_at, 'created_by', OLD.created_by,
      'expires_at', OLD.expires_at, 'source', OLD.source);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.reading_ban_keep_previous() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS reading_comment_bans_keep_previous ON public.reading_comment_bans;
CREATE TRIGGER reading_comment_bans_keep_previous BEFORE INSERT OR UPDATE OF source ON public.reading_comment_bans
  FOR EACH ROW EXECUTE FUNCTION private.reading_ban_keep_previous();

-- ------------------------------------------------------------------ changes inside existing functions
SELECT pg_temp.patch('public.reading_sender_claim()',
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
SELECT pg_temp.patch('public.reading_sender_claim()',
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
SELECT pg_temp.patch('public.reading_report(text,uuid,text,text)',
  $p$FROM public.reading_posts WHERE id = p_target AND status = 'visible';$p$,
  $p$FROM public.reading_posts WHERE id = p_target AND status = 'visible' AND NOT private.reading_blocked(v_uid, user_id);$p$);
SELECT pg_temp.patch('public.reading_report(text,uuid,text,text)',
  $p$SELECT user_id, body INTO v_author, v_text FROM public.reading_post_replies WHERE id = p_target AND status = 'visible';$p$,
  $p$-- as in the thread: the reply and its post must both be ones this reader can see
    SELECT x.user_id, x.body INTO v_author, v_text FROM public.reading_post_replies x JOIN public.reading_posts p ON p.id = x.post_id
     WHERE x.id = p_target AND x.status = 'visible' AND (p.status = 'visible' OR (p.status = 'hidden' AND p.user_id = v_uid))
       AND NOT private.reading_blocked(v_uid, x.user_id) AND NOT private.reading_blocked(v_uid, p.user_id);$p$);
SELECT pg_temp.patch('public.reading_report(text,uuid,text,text)',
  $p$private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_key);$p$,
  $p$private.reading_note_visible(v_uid, n.user_id, n.visibility, n.status, n.edition_id);$p$);
SELECT pg_temp.patch('private.reading_report_add(uuid,text,uuid,uuid,text,text,text)',
  $p$r.created_at > now() - interval '24 hours') >= 30 THEN$p$,
  $p$r.created_at > now() - interval '24 hours' AND (r.target_type = 'note') = (p_type = 'note')) >= 30 THEN$p$);
SELECT pg_temp.patch('public.reading_bell_list(text,boolean,timestamp with time zone,integer)',
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data))$p$,
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data)) AND (n.kind <> 'post_hidden' OR NOT n.data ? 'noteId' OR private.reading_feature('notes', v_uid))$p$);
SELECT pg_temp.patch('public.reading_notices_list(timestamp with time zone,integer)',
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data))$p$,
  $p$(n.kind <> 'note' OR private.reading_note_notice_ok(v_uid, n.data)) AND (n.kind <> 'post_hidden' OR NOT n.data ? 'noteId' OR private.reading_feature('notes', v_uid))$p$);
SELECT pg_temp.patch('public.reading_admin_ban(text,uuid,integer)',
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, expires_at) VALUES (v_author, v_name, v_admin, v_until)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, created_by = excluded.created_by, expires_at = excluded.expires_at, created_at = now();$p$,
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, expires_at, source) VALUES (v_author, v_name, v_admin, v_until, p_kind)
  ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, created_by = excluded.created_by, expires_at = excluded.expires_at, created_at = now(), source = excluded.source;$p$);
SELECT pg_temp.patch('public.reading_admin_resolve_report(uuid,text)',
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (v_author, v_name, v_admin) ON CONFLICT (user_id) DO UPDATE SET expires_at = NULL, created_by = excluded.created_by;$p$,
  $p$INSERT INTO public.reading_comment_bans (user_id, display_name, created_by, source) VALUES (v_author, v_name, v_admin, CASE WHEN v_social THEN s.target_type ELSE 'comment' END) ON CONFLICT (user_id) DO UPDATE SET expires_at = NULL, created_by = excluded.created_by, source = excluded.source;$p$);

-- ------------------------------------------------------------------ the minute job
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('reading-note-tick', '* * * * *', 'SELECT private.reading_note_tick()');
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
