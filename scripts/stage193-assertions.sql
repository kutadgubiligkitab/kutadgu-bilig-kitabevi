-- Behaviour of Stage 193 (readers' notes) on a throwaway database that holds Stages 168 to 183. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000019' || n)::uuid FROM generate_series(1, 9) n;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000191');
-- 1 shop, 2 writer, 3 mutual follower, 4 follows the writer only, 5 followed by the writer only, 6 stranger, 7, 8, 9 more readers
CREATE FUNCTION pg_temp.uid(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-4000-8000-00000000019' || n)::uuid $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE pg_temp.uid(n)::text END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', pg_temp.uid(n), 'aal', 'aal1')::text END, true) $$;
CREATE FUNCTION pg_temp.as_admin(aal text DEFAULT 'aal2') RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', pg_temp.uid(1)::text, true), set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(1), 'aal', aal)::text, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;
CREATE FUNCTION pg_temp.key(n integer) RETURNS uuid LANGUAGE sql AS $$ SELECT member_key FROM public.reading_member_profiles WHERE user_id = pg_temp.uid(n) $$;

-- a digital book with three pages, and one only the shop may see
ALTER TABLE public.reading_versions DISABLE TRIGGER USER;
ALTER TABLE public.reading_pages DISABLE TRIGGER USER;
ALTER TABLE public.reading_editions DISABLE TRIGGER USER;
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES ('dg-test', 'digital', 'Preview book', 'published', 'preview');
INSERT INTO public.reading_versions (edition_id, seq, version, status, source_key)
  SELECT id, 1, 'v1', 'prepared', 'reading-source/note-test' FROM public.reading_editions WHERE edition_key = 'dg-open';
UPDATE public.reading_editions e SET published_version_id = v.id FROM public.reading_versions v WHERE v.edition_id = e.id AND e.edition_key = 'dg-open';
INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
  SELECT v.id, 'p000' || n, n, n + 5, 'reading-pages/x/' || n, 100, 100, '0123456789abcdef'
  FROM public.reading_versions v, generate_series(1, 3) n WHERE v.source_key = 'reading-source/note-test';
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE public.reading_versions ENABLE TRIGGER USER;
ALTER TABLE public.reading_pages ENABLE TRIGGER USER;
ALTER TABLE public.reading_editions ENABLE TRIGGER USER;
INSERT INTO public.reading_bad_words (word) VALUES ('zzbad');

SELECT pg_temp.as_user(n), public.reading_rules_accept('Reader' || n, 1) FROM generate_series(2, 5) n;
SELECT pg_temp.as_user(n), public.reading_rules_accept('Reader' || n, 1) FROM generate_series(7, 9) n;
INSERT INTO public.reading_follows (follower_id, followed_id) VALUES
  (pg_temp.uid(3), pg_temp.uid(2)), (pg_temp.uid(2), pg_temp.uid(3)), (pg_temp.uid(4), pg_temp.uid(2)), (pg_temp.uid(2), pg_temp.uid(5));
INSERT INTO public.push_tokens (token, user_id, platform) SELECT 'ExponentPushToken[note-test-' || n || ']', pg_temp.uid(n), 'ios' FROM generate_series(2, 5) n;

-- ---- the switch starts with the shop alone ----
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((SELECT mode FROM public.reading_forum_features WHERE feature = 'notes') = 'admin'
  AND NOT (public.reading_forum_config()->'features'->>'notes')::boolean, 'starts as admin only');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'x', 'me')$q$) = '22023', 'readers cannot write yet');
SELECT pg_temp.as_admin();
SELECT pg_temp.check((public.reading_forum_config()->'features'->>'notes')::boolean
  AND public.reading_note_save(NULL, 'dg-test', NULL, NULL, 'shop only', 'me')->>'result' = 'created', 'the shop can try it, also on a preview book');
SELECT public.reading_admin_feature_set('notes', 'all');

-- ---- guests ----
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'x', 'me')$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_notes_books(NULL)$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_notes_list('dg-open', NULL)$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_note_get(gen_random_uuid())$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_note_marks('dg-open')$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_note_delete(gen_random_uuid())$q$) = '42501', 'nothing without signing in');
SELECT pg_temp.check(NOT has_function_privilege('anon', 'public.reading_note_save(uuid,text,text,integer,text,text)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_notes_books(uuid)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_notes_list(text,uuid,integer,integer)', 'execute')
  AND NOT has_function_privilege('anon', 'public.reading_note_get(uuid)', 'execute'), 'anon may not call them');

-- ---- writing ----
SELECT pg_temp.as_user(6);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'x', 'all')$q$) = 'P0601'
  AND public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'see www.example.com zzbad', 'me')->>'result' = 'created',
  'a private note needs no rules and has no filter; a shared one does');
SELECT pg_temp.as_user(2);
CREATE TEMP TABLE ids (name text PRIMARY KEY, id uuid);
INSERT INTO ids SELECT 'me', (public.reading_note_save(NULL, 'dg-open', NULL, 9, E'\n\nwhole book  ', NULL)->>'id')::uuid;
INSERT INTO ids SELECT 'mutual', (public.reading_note_save(NULL, 'dg-open', 'p0001', 4, 'for friends', 'mutual')->>'id')::uuid;
INSERT INTO ids SELECT 'all', (public.reading_note_save(NULL, 'dg-open', 'p0002', NULL, 'for all', 'all')->>'id')::uuid;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM ids WHERE name = p $$;
SELECT pg_temp.check((SELECT visibility = 'me' AND body = 'whole book' AND page_id IS NULL AND printed_page IS NULL AND book_title = 'Open book'
    FROM public.reading_notes WHERE id = pg_temp.id('me')), 'private unless said otherwise; a whole-book note has no page');
SELECT pg_temp.check((SELECT page_number = 6 AND printed_page = 4 FROM public.reading_notes WHERE id = pg_temp.id('mutual')), 'the page number is the book''s own');
SELECT pg_temp.check(public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'again', 'all') = jsonb_build_object('result', 'exists', 'id', pg_temp.id('mutual'))
  AND public.reading_note_save(NULL, 'dg-open', NULL, NULL, 'again', 'me')->>'result' = 'exists'
  AND (SELECT body FROM public.reading_notes WHERE id = pg_temp.id('mutual')) = 'for friends', 'never written over');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p9999', NULL, 'x', 'me')$q$) = 'P0002'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-hidden', NULL, NULL, 'x', 'me')$q$) = 'P0002'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-test', NULL, NULL, 'x', 'me')$q$) = 'P0002'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', 0, 'x', 'me')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, 'x', 'friends')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, E' \n ', 'me')$q$) = '22023', 'only real pages and books one can read');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, repeat('ئ', 15001), 'me')$q$) = '22023'
  AND pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, repeat('ئ', 15001), 'all')$q$) = '22023', 'no more than 15000');
INSERT INTO ids SELECT 'long', (public.reading_note_save(NULL, 'dg-open', 'p0003', NULL, repeat('ئ', 15000), 'me')->>'id')::uuid;
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'www.example.com', 'all')$q$) = 'P0606'
  AND pg_temp.code($q$SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'zzbad', 'mutual')$q$) = 'P0603', 'shared notes are filtered when changed too');
SELECT pg_temp.check((public.reading_notes_list('dg-open')->'items'->0->>'id')::uuid = pg_temp.id('me')
  AND (SELECT jsonb_agg(x->'pageNumber') FROM jsonb_array_elements(public.reading_notes_list('dg-open')->'items') x) = '[null, 6, 7, 8]'::jsonb,
  'the whole book first, then the pages in order');
SELECT pg_temp.check((public.reading_notes_list('dg-open')->'items'->3->>'long')::boolean
  AND char_length(public.reading_notes_list('dg-open')->'items'->3->>'body') = 600
  AND char_length(public.reading_note_get(pg_temp.id('long'))->'note'->>'body') = 15000, 'a long note is opened to be read whole');
SELECT pg_temp.check((public.reading_notes_list('dg-open', NULL, 0, 2)->>'more')::boolean
  AND jsonb_array_length(public.reading_notes_list('dg-open', NULL, 2, 2)->'items') = 2
  AND NOT (public.reading_notes_list('dg-open', NULL, 2, 2)->>'more')::boolean, 'page by page');
SELECT pg_temp.check(jsonb_array_length(public.reading_note_marks('dg-open')) = 4, 'marks for the reading screen');

-- ---- who sees what: the functions ----
-- what reader n can reach of the writer's notes, as names: through the list, the single note and the books
CREATE FUNCTION pg_temp.seen(n integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_list text; v_get text; v_books integer;
BEGIN
  PERFORM pg_temp.as_user(n);
  SELECT coalesce(string_agg(i.name, ',' ORDER BY i.name), '') INTO v_list
    FROM jsonb_array_elements(public.reading_notes_list('dg-open', pg_temp.key(2))->'items') x JOIN ids i ON i.id = (x->>'id')::uuid;
  SELECT coalesce(string_agg(i.name, ',' ORDER BY i.name), '') INTO v_get FROM ids i WHERE (public.reading_note_get(i.id)->>'found')::boolean;
  v_books := jsonb_array_length(public.reading_notes_books(pg_temp.key(2))->'books');
  IF v_list <> v_get OR (v_books > 0) <> (v_list <> '') THEN RAISE EXCEPTION 'FAILED: the functions disagree for %: list %, get %, books %', n, v_list, v_get, v_books; END IF;
  RETURN v_list;
END
$$;
SELECT pg_temp.check(pg_temp.seen(2) = 'all,long,me,mutual', 'the writer sees all their own');
SELECT pg_temp.check(pg_temp.seen(3) = 'all,mutual', 'a mutual follower: shared with all and with mutual followers');
SELECT pg_temp.check(pg_temp.seen(4) = 'all', 'following one way is not enough (reader follows writer)');
SELECT pg_temp.check(pg_temp.seen(5) = 'all', 'following one way is not enough (writer follows reader)');
SELECT pg_temp.check(pg_temp.seen(6) = 'all', 'a stranger sees only what is for everyone');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(public.reading_note_get(pg_temp.id('mutual'))->'note' ? 'body'
  AND NOT public.reading_note_get(pg_temp.id('mutual'))->'note' ? 'visibility'
  AND (public.reading_notes_books(pg_temp.key(2))->'books'->0->>'title') = 'Open book', 'no word of who else may read it');

-- ---- who sees what: row security, as the database itself enforces it ----
SELECT pg_temp.check(NOT has_table_privilege('authenticated', 'public.reading_notes', 'select')
  AND NOT has_table_privilege('authenticated', 'public.reading_notes', 'insert')
  AND NOT has_table_privilege('authenticated', 'public.reading_notes', 'update')
  AND NOT has_table_privilege('authenticated', 'public.reading_notes', 'delete')
  AND NOT has_table_privilege('anon', 'public.reading_notes', 'select')
  AND NOT has_table_privilege('authenticated', 'public.reading_note_announced', 'select')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.reading_notes'::regclass), 'the table is closed to the app');
SELECT pg_temp.check(NOT has_schema_privilege('authenticated', 'private', 'usage'), 'private functions cannot be called by name');
-- open the table on purpose: the second lock must still hold
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reading_notes TO authenticated;
GRANT SELECT ON ids TO authenticated;
CREATE FUNCTION pg_temp.rows(n integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.as_user(n);
  SET LOCAL ROLE authenticated;
  SELECT coalesce(string_agg(i.name, ',' ORDER BY i.name), '') INTO v FROM public.reading_notes r JOIN ids i ON i.id = r.id;
  RESET ROLE;
  RETURN v;
END
$$;
SELECT pg_temp.check(pg_temp.rows(2) = 'all,long,me,mutual' AND pg_temp.rows(3) = 'all,mutual' AND pg_temp.rows(4) = 'all'
  AND pg_temp.rows(5) = 'all' AND pg_temp.rows(6) = 'all', 'row security allows exactly what the functions allow');
SELECT pg_temp.as_user(6);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check(pg_temp.code($q$INSERT INTO public.reading_notes (user_id, edition_key, body) VALUES ('00000000-0000-4000-8000-000000000192', 'dg-open', 'x')$q$) = '42501', 'no writing straight into the table');
WITH u AS (UPDATE public.reading_notes SET visibility = 'all' RETURNING 1) SELECT pg_temp.check(count(*) = 0, 'no changing straight') FROM u;
WITH d AS (DELETE FROM public.reading_notes RETURNING 1) SELECT pg_temp.check(count(*) = 0, 'no deleting straight') FROM d;
RESET ROLE;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.reading_notes FROM authenticated;
-- and through the functions, as the signed-in role
SELECT pg_temp.as_user(3);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check(jsonb_array_length(public.reading_notes_list('dg-open', (public.reading_notes_books(NULL)->'person'->>'key')::uuid)->'items') = 0
  AND pg_temp.code('SELECT * FROM public.reading_notes') = '42501', 'signed in: the functions work, the table does not open');
RESET ROLE;

-- ---- unfollowing, from either side ----
DELETE FROM public.reading_follows WHERE follower_id = pg_temp.uid(3) AND followed_id = pg_temp.uid(2);
SELECT pg_temp.check(pg_temp.seen(3) = 'all', 'the reader unfollows: the mutual note is gone at once');
INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (pg_temp.uid(3), pg_temp.uid(2));
SELECT pg_temp.check(pg_temp.seen(3) = 'all,mutual', 'and back');
DELETE FROM public.reading_follows WHERE follower_id = pg_temp.uid(2) AND followed_id = pg_temp.uid(3);
SELECT pg_temp.check(pg_temp.seen(3) = 'all', 'the writer unfollows: the same');
INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (pg_temp.uid(2), pg_temp.uid(3));
-- the app's own unfollow button
SELECT pg_temp.as_user(3); SELECT public.reading_follow_set(pg_temp.key(2), false);
SELECT pg_temp.check(pg_temp.seen(3) = 'all', 'through reading_follow_set as well');
INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (pg_temp.uid(3), pg_temp.uid(2)) ON CONFLICT DO NOTHING;

-- ---- blocking ----
-- the block alone, follows left in place: the rule itself must hide
INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (pg_temp.uid(2), pg_temp.uid(3), 'x');
SELECT pg_temp.check(pg_temp.seen(3) = '', 'blocked by the writer: nothing');
GRANT SELECT ON public.reading_notes TO authenticated;
SELECT pg_temp.check(pg_temp.rows(3) = '', 'row security too');
DELETE FROM public.reading_blocks;
INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (pg_temp.uid(6), pg_temp.uid(2), 'x');
SELECT pg_temp.check(pg_temp.seen(6) = '' AND pg_temp.rows(6) = '', 'a reader who blocked the writer sees nothing either');
SELECT pg_temp.as_user(6);
SELECT pg_temp.check(NOT (public.reading_notes_books(pg_temp.key(2))->>'found')::boolean, 'not even the page');
DELETE FROM public.reading_blocks;
REVOKE SELECT ON public.reading_notes FROM authenticated;
-- the real block button also takes the follows away
SELECT private.reading_block(pg_temp.uid(3), pg_temp.uid(2));
SELECT pg_temp.check(pg_temp.seen(3) = '', 'blocked');
DELETE FROM public.reading_blocks;
SELECT pg_temp.check(pg_temp.seen(3) = 'all', 'unblocked, but no longer following');
INSERT INTO public.reading_follows (follower_id, followed_id) VALUES (pg_temp.uid(3), pg_temp.uid(2)), (pg_temp.uid(2), pg_temp.uid(3)) ON CONFLICT DO NOTHING;

-- ---- notifications ----
SELECT pg_temp.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(3)) = 1
  AND (SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(4)) = 1
  AND (SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id IN (pg_temp.uid(5), pg_temp.uid(6), pg_temp.uid(2))) = 0,
  'followers who may read are told, once a day for one book');
SELECT pg_temp.check((SELECT title = '' AND body = 'Reader2 «Open book» ھەققىدە خاتىرە يازدى.' AND data->>'type' = 'member' AND data->>'memberKey' = pg_temp.key(2)::text
    AND data->>'noteId' = pg_temp.id('mutual')::text AND body NOT LIKE '%for friends%' FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(3)),
  'one line, no title, none of the note');
-- the one told about the note for mutual followers was not the one-way follower
SELECT pg_temp.check((SELECT data->>'noteId' = pg_temp.id('all')::text FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(4)), 'mutual only for mutual');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(jsonb_array_length(public.reading_notices_list()->'items') = 1 AND (public.reading_notices_list()->>'unread')::integer = 1
  AND jsonb_array_length(public.reading_bell_list('talk')->'items') = 1 AND jsonb_array_length(public.reading_bell_list('books')->'items') = 0, 'in the lists');
SELECT pg_temp.as_user(2); SELECT public.reading_note_save(pg_temp.id('mutual'), NULL, NULL, 4, 'for friends', 'me');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(jsonb_array_length(public.reading_notices_list()->'items') = 0 AND (public.reading_notices_list()->>'unread')::integer = 0
  AND jsonb_array_length(public.reading_bell_list('all')->'items') = 0, 'made private: the notice is not shown any more');
-- nor sent, if it was still waiting
CREATE TEMP TABLE claim AS SELECT public.reading_sender_claim() AS c;
SELECT pg_temp.check((SELECT count(*) FROM claim, jsonb_array_elements(c->'messages') m WHERE m->>'token' = 'ExponentPushToken[note-test-3]') = 0
  AND (SELECT count(*) FROM claim, jsonb_array_elements(c->'messages') m WHERE m->>'token' = 'ExponentPushToken[note-test-4]' AND m->>'title' = '') = 1, 'sent only to who may still read');
UPDATE public.push_outbox SET status = 'sent';
SELECT pg_temp.as_user(2); SELECT public.reading_note_save(pg_temp.id('mutual'), NULL, NULL, 4, 'for friends', 'all');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'note') = 2, 'a change tells nobody');
-- a day later a new shared note on the same book is news again, but not to someone who switched it off
UPDATE public.reading_note_announced SET announced_at = announced_at - interval '25 hours';
SELECT pg_temp.as_user(4);
SELECT pg_temp.check((public.reading_notify_settings_get()->>'note')::boolean, 'on unless switched off');
SELECT public.reading_notify_settings_set('{"note": false}');
SELECT pg_temp.check(NOT (public.reading_notify_settings_get()->>'note')::boolean AND (public.reading_notify_settings_get()->>'followPost')::boolean, 'its own switch');
SELECT pg_temp.as_user(2); SELECT public.reading_note_delete(pg_temp.id('all'));
UPDATE ids SET id = (public.reading_note_save(NULL, 'dg-open', 'p0002', NULL, 'for all again', 'all')->>'id')::uuid WHERE name = 'all';
SELECT pg_temp.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(3)) = 2
  AND (SELECT count(*) FROM public.reading_notices WHERE kind = 'note' AND user_id = pg_temp.uid(4)) = 1, 'the next day, unless switched off');

-- ---- reports ----
SELECT pg_temp.as_user(2); SELECT public.reading_note_save(pg_temp.id('mutual'), NULL, NULL, 4, 'for friends', 'mutual');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_report('note', pg_temp.id('all'), 'spam')$q$) = 'P0611', 'not one''s own');
SELECT pg_temp.as_user(4);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_report('note', pg_temp.id('mutual'), 'spam')$q$) = 'P0002'
  AND pg_temp.code($q$SELECT public.reading_report('note', pg_temp.id('me'), 'spam')$q$) = 'P0002', 'only a note one can read');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(NOT (public.reading_admin_text('note', pg_temp.id('me'))->>'found')::boolean
  AND NOT (public.reading_admin_text('note', pg_temp.id('all'))->>'found')::boolean
  AND public.reading_admin_moderate('note', pg_temp.id('me'), 'delete')->>'result' = 'stale', 'the shop cannot reach a note nobody reported');
SELECT pg_temp.check((SELECT status FROM public.reading_notes WHERE id = pg_temp.id('me')) = 'visible', 'and it stays as it was');
SELECT pg_temp.as_user(4);
SELECT pg_temp.check(public.reading_report('note', pg_temp.id('all'), 'spam')->>'result' = 'created', 'reported');
SELECT pg_temp.as_user(5); SELECT public.reading_report('note', pg_temp.id('all'), 'abuse');
SELECT pg_temp.check((SELECT status FROM public.reading_notes WHERE id = pg_temp.id('all')) = 'visible', 'two do not hide it');
SELECT pg_temp.as_user(7); SELECT public.reading_report('note', pg_temp.id('all'), 'other', 'why');
SELECT pg_temp.check((SELECT status = 'hidden' AND NOT hidden_by_admin FROM public.reading_notes WHERE id = pg_temp.id('all')), 'three do');
SELECT pg_temp.check(pg_temp.seen(3) = 'mutual' AND pg_temp.seen(6) = '' AND pg_temp.seen(2) = 'all,long,me,mutual', 'hidden from others, not from the writer');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((public.reading_note_get(pg_temp.id('all'))->'note'->>'hidden')::boolean
  AND (SELECT title = 'خاتىرىڭىز ئەرز سەۋەبىدىن يوشۇرۇلدى' AND body = '' FROM public.reading_notices WHERE kind = 'post_hidden' AND user_id = pg_temp.uid(2))
  AND EXISTS (SELECT 1 FROM public.push_outbox WHERE kind = 'post_hidden' AND user_id = pg_temp.uid(2)), 'and the writer is told');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_report_cards()$q$) = '42501', 'reports are for the shop');
SELECT pg_temp.as_admin('aal1');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_text('note', pg_temp.id('all'))$q$) = '42501'
  AND pg_temp.code($q$SELECT public.reading_admin_moderate('note', pg_temp.id('all'), 'delete')$q$) = '42501', 'two-step sign-in');
SELECT pg_temp.as_admin();
CREATE FUNCTION pg_temp.card() RETURNS jsonb LANGUAGE sql AS $$
  SELECT x FROM jsonb_array_elements(public.reading_admin_report_cards()) x WHERE x->>'kind' = 'note' AND x->>'target' = pg_temp.id('all')::text $$;
SELECT pg_temp.check(pg_temp.card()->>'title' = 'Open book' AND pg_temp.card()->>'body' = 'for all again' AND (pg_temp.card()->>'exists')::boolean
  AND (pg_temp.card()->>'hidden')::boolean AND jsonb_array_length(pg_temp.card()->'reasons') = 3 AND pg_temp.card()->>'author' = 'Reader2', 'the card');
SELECT pg_temp.check(public.reading_admin_text('note', pg_temp.id('all'))->>'text' = 'for all again', 'read whole');
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_admin_reports()) x WHERE x->>'kind' = 'note'), 'the older page is not given notes');
SELECT pg_temp.check((public.reading_admin_community_counts()->>'openReports')::integer = 3, 'counted');
-- once its writer makes it private, only the reported copy is left to the shop
SELECT pg_temp.as_user(2); SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'now my own words', 'me');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_text('note', pg_temp.id('all'))->>'text' = 'for all again', 'the shop does not read what is private');
SELECT pg_temp.as_user(2); SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'for all again', 'all');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_moderate('note', pg_temp.id('all'), 'ok')->>'result' = 'dismissed', 'no problem');
SELECT pg_temp.check(pg_temp.seen(6) = 'all', 'shown again');
SELECT pg_temp.as_user(8); SELECT public.reading_report('note', pg_temp.id('all'), 'spam');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_moderate('note', pg_temp.id('all'), 'hide')->>'result' = 'hidden', 'the shop hides');
SELECT pg_temp.check((SELECT status = 'hidden' AND hidden_by_admin FROM public.reading_notes WHERE id = pg_temp.id('all')), 'hidden by the shop');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check((public.reading_note_get(pg_temp.id('all'))->'note'->>'hiddenByAdmin')::boolean, 'the writer is shown who hid it');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_moderate('note', pg_temp.id('all'), 'delete')->>'result' = 'removed', 'removed');
SELECT pg_temp.check(pg_temp.seen(2) = 'long,me,mutual', 'gone for the writer too');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(pg_temp.id('all'), NULL, NULL, NULL, 'back', 'me')$q$) = 'P0002'
  AND public.reading_note_delete(pg_temp.id('all'))->>'result' = 'not_found', 'and it cannot be brought back');
-- the report buttons on a card
SELECT pg_temp.as_user(3); SELECT public.reading_report('note', pg_temp.id('mutual'), 'spam');
SELECT pg_temp.as_admin();
SELECT public.reading_admin_resolve_report((SELECT id FROM public.reading_reports WHERE target_id = pg_temp.id('mutual') AND status = 'open'), 'remove');
SELECT pg_temp.check((SELECT status FROM public.reading_notes WHERE id = pg_temp.id('mutual')) = 'removed', 'removed from the report');
SELECT pg_temp.as_user(2);
UPDATE ids SET id = (public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'second try', 'all')->>'id')::uuid WHERE name = 'mutual';
SELECT pg_temp.as_user(9); SELECT public.reading_report('note', pg_temp.id('mutual'), 'spam');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_ban('note', pg_temp.id('mutual'), 7)->>'result' = 'banned', 'the writer can be stopped from a note');
SELECT pg_temp.check((SELECT status FROM public.reading_notes WHERE id = pg_temp.id('mutual')) = 'removed', 'and the note goes');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0002', NULL, 'x', 'all')$q$) = 'P0602'
  AND public.reading_note_save(NULL, 'dg-open', 'p0002', NULL, 'mine', 'me')->>'result' = 'created', 'a stopped reader keeps private notes but shares none');
SELECT pg_temp.check(public.reading_note_save(pg_temp.id('me'), NULL, NULL, NULL, 'changed', 'me')->>'result' = 'saved', 'and can change them');

-- ---- a book taken out of reading ----
UPDATE public.reading_comment_bans SET expires_at = clock_timestamp() - interval '1 minute';
SELECT public.reading_note_save(pg_temp.id('me'), NULL, NULL, NULL, 'whole book', 'all');
SELECT pg_temp.check(pg_temp.seen(6) = 'me', 'shared');
ALTER TABLE public.reading_editions DISABLE TRIGGER USER;
UPDATE public.reading_editions SET status = 'hidden' WHERE edition_key = 'dg-open';
SELECT pg_temp.check(pg_temp.seen(6) = '' AND pg_temp.seen(3) = '', 'others see no notes on a book that is not out');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_notes_books()->'books'->0->>'title' = 'Open book' AND NOT (public.reading_notes_books()->'books'->0->>'open')::boolean,
  'the writer keeps them, with the book''s name');

-- ---- the switch off again, and the account deleted ----
SELECT pg_temp.as_admin(); SELECT public.reading_admin_feature_set('notes', 'off');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(jsonb_array_length(public.reading_notes_books()->'books') = 1 AND public.reading_note_delete(pg_temp.id('me'))->>'result' = 'ok',
  'one''s own notes can still be read and deleted');
SELECT pg_temp.check(EXISTS (SELECT 1 FROM public.reading_notes WHERE user_id = pg_temp.uid(2)), 'some left');
DELETE FROM auth.users WHERE id = pg_temp.uid(2);
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM public.reading_notes WHERE user_id = pg_temp.uid(2))
  AND NOT EXISTS (SELECT 1 FROM public.reading_note_announced WHERE writer_id = pg_temp.uid(2)), 'deleting the account deletes the notes');

SELECT 'STAGE193 assertions: PASS';
ROLLBACK;
