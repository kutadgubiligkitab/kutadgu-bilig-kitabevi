-- Behaviour of Stage 194 on a throwaway database that holds Stages 168 to 194. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
\ir stage194-test-helpers.sql

-- 1 shop, 2 writer, 3 mutual follower, 4 follows the writer only, 6 stranger, 7 to 19 more readers
SELECT t.readers(1, 19);
INSERT INTO public.admin_users(user_id) VALUES (t.uid(1));
SET LOCAL session_replication_role = replica;
INSERT INTO public.reading_versions (edition_id, seq, version, status, source_key)
  SELECT id, 1, 'v1', 'prepared', 'reading-source/t-open' FROM public.reading_editions WHERE edition_key = 'dg-open';
UPDATE public.reading_editions e SET published_version_id = v.id FROM public.reading_versions v WHERE v.edition_id = e.id AND e.edition_key = 'dg-open';
INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
  SELECT v.id, 'p' || lpad(n::text, 4, '0'), n, n, 'reading-pages/t/' || n, 100, 100, '0123456789abcdef'
  FROM public.reading_versions v, generate_series(1, 40) n WHERE v.source_key = 'reading-source/t-open';
SET LOCAL session_replication_role = origin;
SELECT t.follow(3, 2), t.follow(2, 3), t.follow(4, 2);
SELECT t.token(n) FROM generate_series(2, 9) n;
SELECT t.as_admin();
SELECT public.reading_admin_feature_set('notes', 'all');

CREATE TEMP TABLE ids (name text PRIMARY KEY, id uuid);
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM ids WHERE name = p $$;

-- ================================================================ who sees what, as before
INSERT INTO ids VALUES ('me', t.note(2, 'dg-open', NULL, 'me')), ('mutual', t.note(2, 'dg-open', 'p0001', 'mutual')), ('all', t.note(2, 'dg-open', 'p0002', 'all'));
SELECT t.check(t.sees(2, pg_temp.id('me')) AND t.sees(3, pg_temp.id('mutual')) AND t.sees(3, pg_temp.id('all')) AND NOT t.sees(3, pg_temp.id('me'))
  AND NOT t.sees(4, pg_temp.id('mutual')) AND t.sees(4, pg_temp.id('all')) AND t.sees(6, pg_temp.id('all')) AND NOT t.sees(6, pg_temp.id('mutual')), 'me, mutual, all');
SELECT t.unfollow(2, 3); SELECT t.check(NOT t.sees(3, pg_temp.id('mutual')), 'writer unfollows'); SELECT t.follow(2, 3);
SELECT t.unfollow(3, 2); SELECT t.check(NOT t.sees(3, pg_temp.id('mutual')), 'reader unfollows'); SELECT t.follow(3, 2);
INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(6), t.uid(2), 'x');
SELECT t.check(NOT t.sees(6, pg_temp.id('all')), 'blocked');
DELETE FROM public.reading_blocks;

-- ================================================================ saving tells nobody at once
SELECT t.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'note') = 0 AND (SELECT count(*) FROM public.reading_note_fanout) = 2,
  'the save only puts the note in the line');
SELECT private.reading_note_tick();
SELECT t.check(t.bell_notes(3) = 1 AND t.bell_notes(4) = 1 AND t.bell_notes(6) = 0, 'the job tells the followers, once a day for one book');

-- ================================================================ 4. the switch left out
SELECT t.as_user(7); SELECT public.reading_report('note', pg_temp.id('all'), 'spam');
SELECT t.as_user(8); SELECT public.reading_report('note', pg_temp.id('all'), 'spam');
SELECT t.as_user(9); SELECT public.reading_report('note', pg_temp.id('all'), 'spam');
SELECT t.check(t.bell_notes(2) = 1, 'the writer is told the note was hidden');
UPDATE public.reading_notes SET status = 'visible' WHERE id = pg_temp.id('all');
CREATE FUNCTION pg_temp.closed(n integer) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(n);
  RETURN NOT (public.reading_note_get(pg_temp.id('all'))->>'found')::boolean AND public.reading_note_marks('dg-open') = '[]'::jsonb
    AND public.reading_notes_books(NULL)->'books' = '[]'::jsonb AND public.reading_notes_books(t.key(2))->'books' = '[]'::jsonb
    AND public.reading_notes_list('dg-open', NULL)->'items' = '[]'::jsonb AND public.reading_notes_list('dg-open', t.key(2))->'items' = '[]'::jsonb
    AND t.bell_notes(n) = 0 AND (public.reading_notices_list()->>'unread')::integer = 0
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_notices_list()->'items') x WHERE x->'data' ? 'noteId');
END $$;
SELECT t.as_admin(); SELECT public.reading_admin_feature_set('notes', 'admin');
SELECT t.check(pg_temp.closed(2) AND pg_temp.closed(3) AND pg_temp.closed(4) AND pg_temp.closed(6), 'admin only: nothing is read, by the writer either');
SELECT t.check(t.sees(1, pg_temp.id('all')), 'the shop still can');
GRANT SELECT ON public.reading_notes TO authenticated;
SELECT t.as_user(2);
CREATE TEMP TABLE rows_seen (n bigint);
GRANT INSERT ON rows_seen TO authenticated;
SET LOCAL ROLE authenticated;
INSERT INTO rows_seen SELECT count(*) FROM public.reading_notes;
RESET ROLE;
SELECT t.check((SELECT n FROM rows_seen) = 0, 'row security too');
REVOKE SELECT ON public.reading_notes FROM authenticated;
SELECT t.as_user(10);
SELECT t.check(t.code($q$SELECT public.reading_report('note', pg_temp.id('all'), 'spam')$q$) = 'P0002', 'nor reported');
SELECT t.check(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_sender_claim()->'messages') x WHERE x->'data' ? 'noteId'),
  'no note notification is sent');
UPDATE public.push_outbox SET status = 'sent';
SELECT t.as_user(2);
SELECT t.check(public.reading_note_delete(pg_temp.id('me'))->>'result' = 'ok', 'deleting one''s own still works');
SELECT t.as_admin(); SELECT public.reading_admin_feature_set('notes', 'off');
SELECT t.check(pg_temp.closed(2) AND pg_temp.closed(3) AND pg_temp.closed(1), 'off: nothing for anyone');
SELECT t.as_user(2);
SELECT t.check(public.reading_note_delete(pg_temp.id('mutual'))->>'result' = 'ok', 'deleting still works');
SELECT t.as_admin(); SELECT public.reading_admin_feature_set('notes', 'all');
SELECT t.check(t.sees(3, pg_temp.id('all')) AND t.bell_notes(4) = 1, 'back on');

-- ================================================================ children's books
UPDATE public.reading_editions SET is_kids = true WHERE edition_key = 'dg-open';
SELECT t.check(NOT t.sees(6, pg_temp.id('all')) AND NOT t.sees(3, pg_temp.id('all')) AND t.sees(2, pg_temp.id('all')), 'only the writer keeps sight of it');
SELECT t.check(t.bell_notes(3) = 0 AND t.bell_notes(4) = 0, 'its notifications go too');
SELECT t.as_user(2);
SELECT t.check(t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, 'x', 'me')$q$) = '22023'
  AND t.code($q$SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'x', 'me')$q$) = '22023', 'no new note and no change');
SELECT t.as_admin();
SELECT t.check(t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, 'x', 'me')$q$) = '22023', 'nor for the shop');
SELECT t.as_user(10);
SELECT t.check(t.code($q$SELECT public.reading_report('note', pg_temp.id('all'), 'spam')$q$) = 'P0002', 'nor reported');
UPDATE public.reading_editions SET is_kids = false WHERE edition_key = 'dg-open';
SELECT t.check(t.sees(6, pg_temp.id('all')), 'and back');

-- ================================================================ a reader stopped from «سۆھبەت»
INSERT INTO public.reading_comment_bans (user_id, display_name, created_by) VALUES (t.uid(2), 'Reader2', t.uid(1));
SELECT t.check(t.sees(6, pg_temp.id('all')), 'older shared notes stay under their own rules');
SELECT t.as_user(2);
SELECT t.check(t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, 'x', 'all')$q$) = 'P0602'
  AND t.code($q$SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'x', 'all')$q$) = 'P0602'
  AND t.code($q$SELECT public.reading_report('member', t.key(3), 'spam')$q$) = 'P0602', 'no new shared note, no change, no report');
SELECT t.check(public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, 'mine', 'me')->>'result' = 'created', 'private notes stay possible');
DELETE FROM public.reading_comment_bans;

-- ================================================================ 3. two hundred a day
DO $$
BEGIN
  FOR i IN 1..199 LOOP
    PERFORM t.note(11, 'dg-open', NULL, 'me');
    PERFORM public.reading_note_delete((SELECT id FROM public.reading_notes WHERE user_id = t.uid(11)));
  END LOOP;
END $$;
INSERT INTO ids VALUES ('200th', t.note(11, 'dg-open', NULL, 'me'));
SELECT t.check((SELECT count(*) FROM public.reading_note_creations WHERE user_id = t.uid(11)) = 200, 'the 200th is counted');
SELECT t.check(t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'x', 'me')$q$) = 'P0605', 'the 201st is refused');
SELECT t.check(public.reading_note_delete(pg_temp.id('200th'))->>'result' = 'ok'
  AND t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'x', 'me')$q$) = 'P0605', 'deleting gives no place back');
UPDATE public.reading_note_creations SET created_at = created_at - interval '25 hours' WHERE ctid = (SELECT min(ctid) FROM public.reading_note_creations WHERE user_id = t.uid(11));
SELECT t.check(public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'x', 'me')->>'result' = 'created'
  AND t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'x', 'me')$q$) = 'P0605', 'a day later one place opens');

-- ================================================================ 1. account deletion
SELECT t.readers(20, 21);
INSERT INTO ids VALUES ('gone-a', t.note(20, 'dg-open', 'p0001', 'all', 'first reported text')), ('gone-b', t.note(20, 'dg-open', 'p0002', 'all', 'second reported text'));
INSERT INTO public.reading_posts (user_id, topic, body) VALUES (t.uid(20), 'free', 'a reported post');
SELECT t.as_user(6);
SELECT public.reading_report('note', pg_temp.id('gone-a'), 'spam'), public.reading_report('note', pg_temp.id('gone-b'), 'spam'),
  public.reading_report('post', (SELECT id FROM public.reading_posts WHERE user_id = t.uid(20)), 'spam');
SELECT t.as_user(21); SELECT public.reading_report('note', pg_temp.id('gone-a'), 'spam');
SELECT t.as_user(20); SELECT public.reading_note_delete(pg_temp.id('gone-a'));
SELECT t.check((SELECT count(*) FROM public.reading_reports WHERE target_id = pg_temp.id('gone-a') AND snapshot = 'first reported text') = 2,
  'deleting only the note keeps the report copy');
SELECT t.as_admin();
SELECT t.check(public.reading_admin_text('note', pg_temp.id('gone-a'))->>'text' = 'first reported text', 'and the shop can read it');
DELETE FROM auth.users WHERE id = t.uid(21);
SELECT t.check((SELECT count(*) FROM public.reading_reports WHERE target_id = pg_temp.id('gone-a')) = 2, 'a reporter''s account deletion keeps the report');
DELETE FROM auth.users WHERE id = t.uid(20);
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_reports WHERE target_id IN (pg_temp.id('gone-a'), pg_temp.id('gone-b')))
  AND NOT EXISTS (SELECT 1 FROM public.reading_reports WHERE snapshot LIKE '%reported text%'), 'the writer''s account deletion removes the note copies');
SELECT t.check(EXISTS (SELECT 1 FROM public.reading_reports WHERE target_type = 'post' AND snapshot = 'a reported post' AND author_id IS NULL), 'forum reports are unchanged');

-- ---- how long a decided report stays ----
SELECT t.as_user(2);
INSERT INTO ids VALUES ('kept', t.note(2, 'dg-open', 'p0004', 'all', 'kept text'));
SELECT t.as_user(6); SELECT public.reading_report('note', pg_temp.id('kept'), 'spam');
SELECT t.as_admin(); SELECT public.reading_admin_moderate('note', pg_temp.id('kept'), 'delete');
UPDATE public.reading_reports SET resolved_at = now() - interval '29 days' WHERE target_id = pg_temp.id('kept');
SELECT private.reading_social_tick();
SELECT t.check(EXISTS (SELECT 1 FROM public.reading_reports WHERE target_id = pg_temp.id('kept')), 'still there after 29 days');
UPDATE public.reading_reports SET resolved_at = now() - interval '31 days' WHERE target_id = pg_temp.id('kept');
SELECT private.reading_social_tick();
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_reports WHERE target_id = pg_temp.id('kept')), 'gone after 30 days');

-- ================================================================ 2. a book removed and added again
INSERT INTO public.books (id, title, author) OVERRIDING SYSTEM VALUE VALUES (19400, 'Test shop book', 'Author');
SELECT t.as_admin();
SELECT public.reading_admin_ensure_edition_for_book(19400);
CREATE TEMP TABLE first_edition AS SELECT t.put_out('bk-19400') AS id;
SELECT t.readers(22, 22);
SELECT t.follow(3, 22), t.follow(22, 3);
INSERT INTO ids VALUES ('old-page', t.note(22, 'bk-19400', 'p0001', 'all', 'old page note')), ('old-book', t.note(22, 'bk-19400', NULL, 'mutual', 'old book note'));
SELECT t.as_user(6); SELECT public.reading_report('note', pg_temp.id('old-page'), 'spam');
SELECT t.check(t.sees(6, pg_temp.id('old-page')) AND t.sees(3, pg_temp.id('old-book')), 'shared while the book is out');
SELECT t.as_admin();
SELECT public.reading_admin_delete_edition((SELECT id FROM first_edition));
SELECT t.as_user(22); SELECT public.reading_note_save(pg_temp.id('old-page'), NULL, NULL, NULL, 'changed after the book went', 'all', 1);
SELECT t.check(NOT t.sees(6, pg_temp.id('old-page')) AND t.sees(22, pg_temp.id('old-page')), 'with the book gone only the writer sees it');
SELECT t.as_admin();
SELECT t.check(public.reading_admin_text('note', pg_temp.id('old-page'))->>'text' = 'old page note', 'the shop gets the report copy, not the current text');
SELECT public.reading_admin_ensure_edition_for_book(19400);
SELECT t.put_out('bk-19400');
SELECT t.check((SELECT count(*) FROM public.reading_editions WHERE edition_key = 'bk-19400') = 1
  AND NOT EXISTS (SELECT 1 FROM public.reading_editions e, first_edition f WHERE e.id = f.id), 'the same key, another edition');
SELECT t.check(NOT t.sees(6, pg_temp.id('old-page')) AND NOT t.sees(3, pg_temp.id('old-book')) AND t.sees(22, pg_temp.id('old-page')),
  'the old notes do not appear on the new edition');
SELECT t.as_user(6);
SELECT t.check(public.reading_notes_list('bk-19400', t.key(22))->'items' = '[]'::jsonb AND public.reading_notes_books(t.key(22))->'books' = '[]'::jsonb, 'nowhere');
SELECT t.as_user(22);
SELECT t.check(public.reading_note_marks('bk-19400') = '[]'::jsonb AND jsonb_array_length(public.reading_notes_list('bk-19400')->'items') = 2,
  'no marks on the new edition; the writer still has both');
INSERT INTO ids VALUES ('new-page', t.note(22, 'bk-19400', 'p0001', 'all', 'new page note'));
SELECT t.check(t.sees(6, pg_temp.id('new-page')), 'a new note on the same page is its own');
SELECT t.as_admin();
SELECT t.check(public.reading_admin_text('note', pg_temp.id('old-page'))->>'text' = 'old page note', 'still the report copy');

-- ================================================================ 6. followers in batches, with caps
SELECT t.readers(30, 41);
INSERT INTO auth.users(id) SELECT t.uid(1000 + n) FROM generate_series(1, 450) n;
INSERT INTO public.reading_follows (follower_id, followed_id) SELECT t.uid(1000 + n), t.uid(30) FROM generate_series(1, 450) n;
DELETE FROM public.reading_note_fanout;
DELETE FROM public.reading_notices;
INSERT INTO ids VALUES ('big', t.note(30, 'dg-open', 'p0001', 'all'));
SELECT t.check((SELECT count(*) FROM public.reading_notices) = 0, 'nothing is sent inside the save');
CREATE FUNCTION pg_temp.told() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.reading_notices WHERE data->>'noteId' = pg_temp.id('big')::text $$;
SELECT private.reading_note_tick(); SELECT t.check(pg_temp.told() = 200, 'at most 200 a run');
SELECT private.reading_note_tick(); SELECT t.check(pg_temp.told() = 400, 'the next run goes on');
SELECT private.reading_note_tick(); SELECT t.check(pg_temp.told() = 450 AND (SELECT done_at IS NOT NULL FROM public.reading_note_fanout), 'all told, and done');
SELECT private.reading_note_tick(); SELECT t.check(pg_temp.told() = 450, 'nobody twice');
-- three announced notes of one writer a day, whatever is deleted in between
SELECT t.follow(32, 31);
SELECT t.note(31, 'dg-open', 'p0001', 'all'), t.note(31, 'dg-open', 'p0002', 'all'), t.note(31, 'dg-open', 'p0003', 'all');
SELECT t.as_user(31); SELECT public.reading_note_delete((SELECT id FROM public.reading_notes WHERE user_id = t.uid(31) AND page_id = 'p0003'));
SELECT t.note(31, 'dg-open', 'p0004', 'all');
SELECT t.check((SELECT count(*) FROM public.reading_note_fanout WHERE writer_id = t.uid(31)) = 3, 'three a day for one writer');
-- five notifications a day for one reader
SELECT t.follow(41, n) FROM generate_series(33, 40) n;
SELECT t.note(n, 'dg-open', 'p0001', 'all') FROM generate_series(33, 40) n;
SELECT private.reading_note_tick();
SELECT t.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id = t.uid(41)) = 5, 'five a day for one reader');
-- clearing the notifications does not open new places
DELETE FROM public.reading_notices WHERE user_id = t.uid(41);
SELECT t.follow(41, 32);
SELECT t.note(32, 'dg-open', 'p0001', 'all');
SELECT private.reading_note_tick();
SELECT t.check(NOT EXISTS (SELECT 1 FROM public.reading_notices WHERE user_id = t.uid(41)), 'still five that day');

-- ---- notes wait for other messages ----
DELETE FROM public.push_outbox;
INSERT INTO public.push_outbox (kind, user_id, title, body, dedupe_key) SELECT 'note', t.uid(3), '', 'n', 'q-note-' || n FROM generate_series(1, 60) n;
INSERT INTO public.push_outbox (kind, user_id, title, body, dedupe_key) VALUES ('order_shipped', t.uid(3), 'o', 'o', 'q-order'), ('reply', t.uid(3), 'r', 'r', 'q-reply');
CREATE TEMP TABLE claim1 AS SELECT public.reading_sender_claim() AS c;
CREATE FUNCTION pg_temp.kinds(c jsonb, k text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.push_outbox o WHERE o.kind = k AND o.id IN (SELECT x::bigint FROM jsonb_array_elements_text(c->'ids') x) $$;
SELECT t.check((SELECT pg_temp.kinds(c, 'order_shipped') = 1 AND pg_temp.kinds(c, 'reply') = 1 AND pg_temp.kinds(c, 'note') = 20 FROM claim1),
  'the order and the reply go, and 20 notes at most');
SELECT t.check((SELECT c->'messages'->0->>'title' IN ('o', 'r') FROM claim1), 'and are first in the list');
DELETE FROM public.push_outbox;
INSERT INTO public.push_outbox (kind, user_id, title, body, dedupe_key) SELECT 'note', t.uid(3), '', 'n', 'r-note-' || n FROM generate_series(1, 10) n;
INSERT INTO public.push_outbox (kind, user_id, title, body, dedupe_key) SELECT 'reply', t.uid(3), 'r', 'r', 'r-reply-' || n FROM generate_series(1, 55) n;
CREATE TEMP TABLE claim2 AS SELECT public.reading_sender_claim() AS c;
SELECT t.check((SELECT pg_temp.kinds(c, 'reply') = 50 AND pg_temp.kinds(c, 'note') = 0 FROM claim2), 'a full list of others leaves notes waiting');
SELECT t.check(has_function_privilege('service_role', 'public.reading_sender_recheck(bigint[], text[])', 'execute')
  AND NOT has_function_privilege('authenticated', 'public.reading_sender_recheck(bigint[], text[])', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_sender_recheck(bigint[], text[])', 'execute'), 'only the sender may ask again');

-- ================================================================ 7. report limits
SELECT t.check((SELECT count(*) FROM pg_indexes WHERE indexname IN ('reading_reports_reporter_idx', 'reading_reports_target_idx')) = 2, 'the lookup indexes');
SELECT t.readers(50, 53);
INSERT INTO public.reading_posts (user_id, topic, body) SELECT t.uid(50), 'free', 'post ' || n FROM generate_series(1, 31) n;
INSERT INTO public.reading_notes (user_id, edition_key, edition_id, page_id, page_number, body, visibility)
  SELECT t.uid(50), 'dg-open', e.id, 'x' || n, 100 + n, 'note ' || n, 'all' FROM public.reading_editions e, generate_series(1, 31) n WHERE e.edition_key = 'dg-open';
CREATE FUNCTION pg_temp.report_posts(reader integer, how_many integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(reader);
  PERFORM public.reading_report('post', p.id, 'spam') FROM (SELECT id FROM public.reading_posts WHERE user_id = t.uid(50) ORDER BY body LIMIT how_many) p;
END $$;
CREATE FUNCTION pg_temp.report_notes(reader integer, how_many integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(reader);
  PERFORM public.reading_report('note', n.id, 'spam') FROM (SELECT id FROM public.reading_notes WHERE user_id = t.uid(50) ORDER BY body LIMIT how_many) n;
END $$;
SELECT pg_temp.report_posts(51, 30);
SELECT t.as_user(51);
SELECT t.check(t.code($q$SELECT public.reading_report('post', (SELECT p.id FROM public.reading_posts p WHERE p.user_id = t.uid(50)
  AND NOT EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_id = p.id AND r.reporter_id = t.uid(51))), 'spam')$q$) = 'P0605', 'the 31st forum report');
SELECT pg_temp.report_notes(51, 30);
SELECT t.check(t.code($q$SELECT public.reading_report('note', (SELECT p.id FROM public.reading_notes p WHERE p.user_id = t.uid(50)
  AND NOT EXISTS (SELECT 1 FROM public.reading_reports r WHERE r.target_id = p.id AND r.reporter_id = t.uid(51))), 'spam')$q$) = 'P0605', 'the 31st note report');
SELECT pg_temp.report_notes(52, 30);
SELECT pg_temp.report_posts(52, 30);
SELECT t.check((SELECT count(*) FROM public.reading_reports WHERE reporter_id = t.uid(52)) = 60, 'thirty note reports leave all thirty forum reports');

-- ================================================================ 8. only what one can see can be reported
SELECT t.readers(60, 63);
INSERT INTO public.reading_posts (id, user_id, topic, body) VALUES (t.uid(9001), t.uid(60), 'free', 'the post');
INSERT INTO public.reading_post_replies (id, post_id, user_id, body) VALUES (t.uid(9002), t.uid(9001), t.uid(61), 'the reply');
CREATE FUNCTION pg_temp.try_report(reader integer, kind text, target uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM t.as_user(reader);
  -- undone at once, so every case starts the same
  BEGIN
    PERFORM public.reading_report(kind, target, 'spam');
    RAISE EXCEPTION USING errcode = 'T0000';
  EXCEPTION WHEN others THEN v := CASE WHEN SQLSTATE = 'T0000' THEN 'ok' ELSE SQLSTATE END;
  END;
  RETURN v;
END $$;
SELECT t.check(pg_temp.try_report(62, 'post', t.uid(9001)) = 'ok' AND pg_temp.try_report(62, 'reply', t.uid(9002)) = 'ok', 'visible ones');
UPDATE public.reading_posts SET status = 'hidden' WHERE id = t.uid(9001);
SELECT t.check(pg_temp.try_report(62, 'post', t.uid(9001)) = 'P0002' AND pg_temp.try_report(62, 'reply', t.uid(9002)) = 'P0002', 'under a hidden post');
SELECT t.check(pg_temp.try_report(60, 'reply', t.uid(9002)) = 'ok', 'its writer still sees the thread');
UPDATE public.reading_posts SET status = 'removed' WHERE id = t.uid(9001);
SELECT t.check(pg_temp.try_report(62, 'reply', t.uid(9002)) = 'P0002' AND pg_temp.try_report(60, 'reply', t.uid(9002)) = 'P0002', 'under a removed post');
UPDATE public.reading_posts SET status = 'visible' WHERE id = t.uid(9001);
INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(62), t.uid(60), 'x');
SELECT t.check(pg_temp.try_report(62, 'post', t.uid(9001)) = 'P0002' AND pg_temp.try_report(62, 'reply', t.uid(9002)) = 'P0002', 'blocked the post writer');
DELETE FROM public.reading_blocks;
INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(61), t.uid(62), 'x');
SELECT t.check(pg_temp.try_report(62, 'reply', t.uid(9002)) = 'P0002' AND pg_temp.try_report(62, 'post', t.uid(9001)) = 'ok', 'blocked by the reply writer');
DELETE FROM public.reading_blocks;

-- ================================================================ 9. where a ban came from
SELECT t.readers(70, 72);
INSERT INTO public.reading_posts (id, user_id, topic, body) VALUES (t.uid(9003), t.uid(70), 'free', 'ban post'), (t.uid(9004), t.uid(70), 'free', 'ban post 2');
INSERT INTO ids VALUES ('ban-1', t.note(70, 'dg-open', 'p0001', 'all')), ('ban-2', t.note(70, 'dg-open', 'p0002', 'all'));
SELECT t.as_user(71);
SELECT public.reading_report('note', pg_temp.id('ban-1'), 'spam'), public.reading_report('note', pg_temp.id('ban-2'), 'spam');
SELECT t.as_admin();
SELECT public.reading_admin_ban('post', t.uid(9003), NULL);
CREATE FUNCTION pg_temp.ban() RETURNS public.reading_comment_bans LANGUAGE sql AS $$ SELECT * FROM public.reading_comment_bans WHERE user_id = t.uid(70) $$;
SELECT t.check((pg_temp.ban()).source = 'post' AND (pg_temp.ban()).before_note IS NULL, 'a post ban');
SELECT public.reading_admin_ban('note', pg_temp.id('ban-1'), 7);
SELECT t.check((pg_temp.ban()).source = 'note' AND (pg_temp.ban()).before_note->>'source' = 'post' AND (pg_temp.ban()).before_note->>'expires_at' IS NULL,
  'a note ban remembers the one it replaced');
SELECT public.reading_admin_resolve_report((SELECT id FROM public.reading_reports WHERE target_id = pg_temp.id('ban-2') AND status = 'open'), 'ban');
SELECT t.check((pg_temp.ban()).source = 'note' AND (pg_temp.ban()).before_note->>'source' = 'post', 'and keeps it through a second note ban');
SELECT public.reading_admin_ban('post', t.uid(9004), 30);
SELECT t.check((pg_temp.ban()).source = 'post' AND (pg_temp.ban()).before_note IS NULL, 'a later forum ban stands by itself');

-- ================================================================ 10. exactly the card's copy
INSERT INTO public.reading_posts (id, user_id, topic, body) VALUES (t.uid(9005), t.uid(60), 'free', 'first wording');
SELECT t.as_user(62); SELECT public.reading_report('post', t.uid(9005), 'spam');
SELECT t.as_admin(); SELECT public.reading_admin_moderate('post', t.uid(9005), 'ok');
UPDATE public.reading_posts SET body = 'second wording' WHERE id = t.uid(9005);
UPDATE public.reading_reports SET created_at = created_at - interval '1 hour' WHERE target_id = t.uid(9005);
SELECT t.as_user(63); SELECT public.reading_report('post', t.uid(9005), 'spam');
UPDATE public.reading_posts SET body = 'third wording' WHERE id = t.uid(9005);
SELECT t.as_admin();
CREATE FUNCTION pg_temp.card_text(p_open boolean) RETURNS text LANGUAGE sql AS $$
  SELECT public.reading_admin_report_text((x->>'reportId')::uuid)->>'text' FROM jsonb_array_elements(public.reading_admin_report_cards(p_open)) x
   WHERE x->>'target' = t.uid(9005)::text $$;
SELECT t.check(pg_temp.card_text(false) = 'first wording' AND pg_temp.card_text(true) = 'second wording', 'closed and open cards each open their own copy');
INSERT INTO public.reading_comment_reports (id, author_name, snapshot, reason, edition_key) VALUES (t.uid(9200), 'x', 'a comment copy', 'spam', 'dg-open');
SELECT t.check(public.reading_admin_report_text(t.uid(9200))->>'text' = 'a comment copy', 'a book comment''s copy too');
SELECT t.as_user(62);
SELECT t.check(t.code($q$SELECT public.reading_admin_report_text(gen_random_uuid())$q$) = '42501', 'for the shop only');

-- ================================================================ 11. an older copy cannot write over a newer one
SELECT t.check(to_regprocedure('public.reading_note_save(uuid,text,text,integer,text,text)') IS NULL
  AND to_regprocedure('public.reading_notes_list(text,uuid,integer,integer)') IS NULL, 'the old signatures are gone');
SELECT t.check(NOT has_function_privilege('anon', 'public.reading_note_save(uuid,text,text,integer,text,text,integer)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_notes_list(text,uuid,integer,uuid,integer,timestamptz)', 'execute')
  AND has_function_privilege('authenticated', 'public.reading_note_save(uuid,text,text,integer,text,text,integer)', 'execute')
  AND has_function_privilege('authenticated', 'public.reading_notes_list(text,uuid,integer,uuid,integer,timestamptz)', 'execute'), 'for signed-in readers only');
SELECT t.readers(90, 93);
SELECT t.follow(91, 90), t.follow(90, 91);
INSERT INTO ids VALUES ('rev', t.note(90, 'dg-open', 'p0001', 'all', 'first words')), ('rev-book', t.note(90, 'dg-open', NULL, 'me'));
CREATE FUNCTION pg_temp.own() RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(90);
  RETURN public.reading_note_get(pg_temp.id('rev'))->'note';
END $$;
CREATE FUNCTION pg_temp.change(p_body text, p_vis text, p_revision integer) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(90);
  RETURN public.reading_note_save(p_id => pg_temp.id('rev'), p_edition_id => NULL, p_page_id => NULL, p_printed_page => NULL,
    p_body => p_body, p_visibility => p_vis, p_revision => p_revision);
END $$;
SELECT t.check((pg_temp.own()->>'revision')::integer = 1, 'a new note is revision 1');
SELECT t.check(pg_temp.change('my own now', 'me', 1)->>'result' = 'saved', 'a change from the newest copy');
SELECT t.check((pg_temp.own()->>'revision')::integer = 2, 'a save raises the revision');
-- the older copy, from before it was made private
SELECT t.check(pg_temp.change('first words', 'all', 1) = jsonb_build_object('result', 'stale', 'id', pg_temp.id('rev')), 'an older copy is refused');
SELECT t.check(pg_temp.change('first words', 'all', NULL)->>'result' = 'stale', 'a change without a revision is old');
SELECT t.check(public.reading_note_save(pg_temp.id('rev'), NULL, NULL, NULL, 'first words', 'all')->>'result' = 'stale', 'also when it is left out');
SELECT t.check(pg_temp.own()->>'body' = 'my own now' AND pg_temp.own()->>'visibility' = 'me' AND (pg_temp.own()->>'revision')::integer = 2,
  'a refused change leaves the words and who may read them');
SELECT t.check(NOT t.sees(91, pg_temp.id('rev')), 'so it is not shared again');
SELECT t.check(pg_temp.change('shared again', 'all', 2)->>'result' = 'saved', 'the newest copy can share it');
-- the revision is the writer's alone
SELECT t.as_user(91);
SELECT t.check((public.reading_note_get(pg_temp.id('rev'))->>'found')::boolean AND NOT (public.reading_note_get(pg_temp.id('rev'))->'note') ? 'revision',
  'another reader gets no revision');
SELECT t.check((SELECT count(*) > 0 AND bool_and(NOT x ? 'revision') FROM jsonb_array_elements(public.reading_notes_list('dg-open', t.key(90))->'items') x),
  'nor in the list');
SELECT t.check(t.code($q$SELECT public.reading_note_save(pg_temp.id('rev'), NULL, NULL, NULL, 'x', 'me', 3)$q$) = 'P0002', 'nor can they change it');
SELECT t.as_user(90);
SELECT t.check((SELECT bool_and(x ? 'revision') FROM jsonb_array_elements(public.reading_notes_list('dg-open')->'items') x), 'the writer''s list has it');
SELECT t.check(public.reading_note_delete(pg_temp.id('rev'))->>'result' = 'ok', 'deleted');
SELECT t.check(t.code($q$SELECT pg_temp.change('x', 'me', 3)$q$) = 'P0002', 'a note that is gone is not stale');

-- ================================================================ 12. marks
INSERT INTO ids VALUES ('mark', t.note(90, 'dg-open', 'p0007', 'me'));
SELECT t.check(public.reading_note_marks('dg-open') = jsonb_build_array(
  jsonb_build_object('id', pg_temp.id('rev-book'), 'pageId', NULL, 'pageNumber', NULL),
  jsonb_build_object('id', pg_temp.id('mark'), 'pageId', 'p0007', 'pageNumber', 7)), 'marks carry the page number');

-- ================================================================ 14. going on after the last note shown
INSERT INTO ids VALUES ('a', t.note(93, 'dg-open', NULL, 'me')), ('b', t.note(93, 'dg-open', 'p0002', 'me')), ('c', t.note(93, 'dg-open', 'p0003', 'me')),
  ('d', t.note(93, 'dg-open', 'p0004', 'me')), ('e', t.note(93, 'dg-open', 'p0008', 'me'));
-- the next notes after the last one of a reply, with its values sent back as they came
CREATE FUNCTION pg_temp.after(p_last jsonb, p_limit integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.reading_notes_list('dg-open', NULL, p_limit, (p_last->>'id')::uuid, (p_last->>'pageNumber')::integer, (p_last->>'createdAt')::timestamptz) $$;
CREATE FUNCTION pg_temp.ids_of(p jsonb) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg((x->>'id')::uuid ORDER BY o), '{}') FROM jsonb_array_elements(p->'items') WITH ORDINALITY v(x, o) $$;
CREATE TEMP TABLE pages (n integer PRIMARY KEY, reply jsonb);
SELECT t.as_user(93);
INSERT INTO pages VALUES (1, public.reading_notes_list('dg-open', NULL, 2));
SELECT t.check(pg_temp.ids_of(reply) = ARRAY[pg_temp.id('a'), pg_temp.id('b')] AND (reply->>'more')::boolean, 'the first two') FROM pages WHERE n = 1;
SELECT t.check(pg_temp.ids_of(pg_temp.after((SELECT reply->'items'->0 FROM pages WHERE n = 1), 1)) = ARRAY[pg_temp.id('b')], 'after the whole-book note');
-- both listed notes go, the one paged from among them
SELECT public.reading_note_delete(pg_temp.id('a')), public.reading_note_delete(pg_temp.id('b'));
INSERT INTO pages SELECT 2, pg_temp.after(reply->'items'->1, 2) FROM pages WHERE n = 1;
INSERT INTO pages SELECT 3, pg_temp.after(reply->'items'->1, 2) FROM pages WHERE n = 2;
SELECT t.check(pg_temp.ids_of(reply) = ARRAY[pg_temp.id('c'), pg_temp.id('d')] AND (reply->>'more')::boolean, 'nothing skipped') FROM pages WHERE n = 2;
SELECT t.check(pg_temp.ids_of(reply) = ARRAY[pg_temp.id('e')] AND NOT (reply->>'more')::boolean, 'nothing repeated') FROM pages WHERE n = 3;
-- two notes on one page number, written at the same moment
INSERT INTO public.reading_notes (user_id, edition_key, edition_id, page_id, page_number, body, visibility, created_at)
  SELECT t.uid(93), 'dg-open', e.id, k, 20, k, 'me', '2026-05-01 10:00:00.123456+00' FROM public.reading_editions e, unnest(ARRAY['y1', 'y2', 'y3']) k
   WHERE e.edition_key = 'dg-open';
CREATE FUNCTION pg_temp.one_by_one() RETURNS uuid[] LANGUAGE plpgsql AS $$
DECLARE r jsonb; v uuid[] := '{}';
BEGIN
  r := public.reading_notes_list('dg-open', NULL, 1);
  LOOP
    v := v || pg_temp.ids_of(r);
    EXIT WHEN NOT (r->>'more')::boolean OR cardinality(v) > 20;
    r := pg_temp.after(r->'items'->0, 1);
  END LOOP;
  RETURN v;
END $$;
SELECT t.check(pg_temp.one_by_one() = pg_temp.ids_of(public.reading_notes_list('dg-open', NULL, 50)) AND cardinality(pg_temp.one_by_one()) = 6,
  'one at a time gives every note once');

-- ================================================================ 13. after a new upload
INSERT INTO ids VALUES ('p5', t.note(92, 'dg-open', 'p0005', 'me')), ('p9', t.note(92, 'dg-open', 'p0009', 'me')), ('p10', t.note(92, 'dg-open', 'p0010', 'me'));
-- an older note on page 9 from an upload before that one
INSERT INTO public.reading_notes (user_id, edition_key, edition_id, page_id, page_number, body, visibility, updated_at)
  SELECT t.uid(92), 'dg-open', e.id, 'z0009', 9, 'older', 'me', now() - interval '1 day' FROM public.reading_editions e WHERE e.edition_key = 'dg-open';
SET LOCAL session_replication_role = replica;
INSERT INTO public.reading_versions (edition_id, seq, version, status, source_key)
  SELECT id, 2, 'v2', 'prepared', 'reading-source/t-open-2' FROM public.reading_editions WHERE edition_key = 'dg-open';
-- every page has a new id, except that the old page 10 now stands sixth
INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
  SELECT v.id, CASE WHEN n = 6 THEN 'p0010' ELSE 'q' || lpad(n::text, 4, '0') END, n, n, 'reading-pages/t2/' || n, 100, 100, '0123456789abcdef'
  FROM public.reading_versions v, generate_series(1, 40) n WHERE v.source_key = 'reading-source/t-open-2';
UPDATE public.reading_editions e SET published_version_id = v.id FROM public.reading_versions v WHERE v.edition_id = e.id AND v.source_key = 'reading-source/t-open-2';
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.on_page(p_page text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM t.as_user(92);
  RETURN public.reading_note_save(NULL, 'dg-open', p_page, NULL, 'again', 'me');
END $$;
SELECT t.check(pg_temp.on_page('q0005') = jsonb_build_object('result', 'exists', 'id', pg_temp.id('p5')), 'found by its page number');
SELECT t.check(pg_temp.on_page('q0009') = jsonb_build_object('result', 'exists', 'id', pg_temp.id('p9')), 'the last changed of two');
SELECT t.check(pg_temp.on_page('p0010') = jsonb_build_object('result', 'exists', 'id', pg_temp.id('p10')), 'the same page id comes first');
SELECT t.check((SELECT count(*) FROM public.reading_notes WHERE user_id = t.uid(92)) = 4, 'nothing was created');
SELECT t.check(pg_temp.on_page('q0010')->>'result' = 'created', 'a note whose page is still in the book is not taken by its number');

SELECT 'STAGE194 assertions: PASS';
ROLLBACK;
