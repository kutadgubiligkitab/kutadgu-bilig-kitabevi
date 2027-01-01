-- Stage 196: each place answers an admin who has not passed the code as it answers any reader, and the admin who has passed it
-- as before. Throwaway database only; needs scripts/stage194-test-helpers.sql. Reader 1 is the admin, 2 is a reader, 3 book staff.
\set ON_ERROR_STOP on
BEGIN;
SELECT t.readers(1, 3);
INSERT INTO public.admin_users(user_id) VALUES (t.uid(1));
INSERT INTO public.book_staff_users(user_id) VALUES (t.uid(3));
-- the admin's and the staff member's sign-in with and without the code; t.as_user is a sign-in without it
CREATE FUNCTION t.signed(n integer, aal text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', t.uid(n)::text, true), set_config('request.jwt.claims', json_build_object('sub', t.uid(n), 'aal', aal)::text, true) $$;
CREATE FUNCTION t.server() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', '', true), set_config('request.jwt.claims', '', true) $$;

-- cover display data
CREATE FUNCTION t.cover(name text, w integer) RETURNS text LANGUAGE sql AS $$
  SELECT t.code(format($q$SELECT public.save_cover_meta('https://www.kutadgubilik.com/__r2/book-covers/%s', '{"w":%s,"h":2,"l":"#000000","r":"#000000","t":"#000000","b":"#000000"}')$q$, name, w)) $$;
SELECT t.signed(1, 'aal1'); SELECT t.check(t.cover('a.webp', 1) = '42501', 'an admin without the code writes no cover data');
SELECT t.signed(3, 'aal1'); SELECT t.check(t.cover('a.webp', 1) = '42501', 'nor do book staff without it');
SELECT t.signed(1, 'aal2'); SELECT t.check(t.cover('a.webp', 1) = 'ok', 'the admin with the code does');
SELECT t.signed(3, 'aal2'); SELECT t.check(t.cover('b.webp', 1) = 'ok', 'book staff with the code do');
SELECT t.signed(2, 'aal2'); SELECT t.check(t.cover('c.webp', 1) = '42501', 'a reader does not');
SELECT t.check((SELECT count(*) FROM public.cover_image_meta) = 2, 'two entries');

-- a feature open to admins only
UPDATE public.reading_forum_features SET mode = 'admin' WHERE feature = 'notes';
SELECT t.signed(1, 'aal1'); SELECT t.check(NOT private.reading_feature('notes', t.uid(1)), 'closed to the admin without the code');
SELECT t.signed(1, 'aal2'); SELECT t.check(private.reading_feature('notes', t.uid(1)), 'open with it');
SELECT t.signed(2, 'aal2'); SELECT t.check(NOT private.reading_feature('notes', t.uid(2)), 'closed to a reader');
SELECT t.check(private.reading_feature('notes', t.uid(1)), 'a reader''s request still finds the admin in it, so their notifications are made');
SELECT t.server(); SELECT t.check(private.reading_feature('notes', t.uid(1)), 'and so does a server job');
UPDATE public.reading_forum_features SET mode = 'all' WHERE feature = 'notes';
SELECT t.signed(1, 'aal1'); SELECT t.check(private.reading_feature('notes', t.uid(1)), 'a feature open to everyone needs no code');

-- a note on a book that is not public yet (audience preview)
SELECT t.server();
SELECT t.put_out('dg-open');
SET LOCAL session_replication_role = replica; UPDATE public.reading_editions SET audience = 'preview' WHERE edition_key = 'dg-open'; SET LOCAL session_replication_role = origin;
CREATE FUNCTION t.note() RETURNS text LANGUAGE sql AS $$ SELECT t.code($q$SELECT public.reading_note_save(NULL, 'dg-open', 'p0001', NULL, 'x', 'me')$q$) $$;
SELECT t.signed(1, 'aal1'); SELECT t.check(t.note() = 'P0002', 'the book is not found without the code');
SELECT t.signed(1, 'aal2'); SELECT t.check(t.note() = 'ok', 'it is with it');

-- search
CREATE FUNCTION t.found() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.search_reading_books((SELECT coalesce(b.title, e.title) FROM public.reading_editions e LEFT JOIN public.books b ON b.id = e.book_id WHERE e.edition_key = 'dg-open'))->'editions' ? 'dg-open' $$;
SELECT t.signed(1, 'aal1'); SELECT t.check(NOT t.found(), 'search does not show it without the code');
SELECT t.signed(1, 'aal2'); SELECT t.check(t.found(), 'it does with it');
SELECT t.signed(2, 'aal2'); SELECT t.check(NOT t.found(), 'never to a reader');
SELECT t.server(); SET LOCAL session_replication_role = replica; UPDATE public.reading_editions SET audience = 'public' WHERE edition_key = 'dg-open'; SET LOCAL session_replication_role = origin;
SELECT t.signed(1, 'aal1'); SELECT t.check(t.found(), 'a public book is found like by anyone');

-- the quote of another day
SELECT t.server();
DELETE FROM public.reading_quotes;
INSERT INTO public.reading_quotes (body, source) SELECT 'q' || n, 's' FROM generate_series(1, 400) n;
CREATE FUNCTION t.other_day() RETURNS boolean LANGUAGE sql AS $$
  SELECT public.reading_daily_quote((now() AT TIME ZONE 'Europe/Istanbul')::date + 7) <> public.reading_daily_quote() $$;
SELECT t.signed(1, 'aal1'); SELECT t.check(NOT t.other_day(), 'today''s quote whatever day is asked for without the code');
SELECT t.signed(1, 'aal2'); SELECT t.check(t.other_day(), 'another day''s with it');

-- the 30 days between name changes
CREATE FUNCTION t.rename(n integer, name text) RETURNS text LANGUAGE sql AS $$
  UPDATE public.reading_member_profiles SET display_name = name WHERE user_id = t.uid(n);
  SELECT display_name FROM public.reading_member_profiles WHERE user_id = t.uid(n) $$;
SELECT t.signed(1, 'aal2'); SELECT t.check(t.rename(1, 'First') = 'First', 'with the code the admin renames');
SELECT t.check(t.rename(1, 'Second') = 'Second', 'and again at once');
UPDATE public.reading_member_profiles SET name_changed_at = now() WHERE user_id = t.uid(1);
SELECT t.check(private.reading_name_change_at(t.uid(1)) IS NULL, 'no date to wait for');
SELECT t.signed(1, 'aal1'); SELECT t.check(t.rename(1, 'Third') = 'Second', 'without the code the limit holds');
SELECT t.check(private.reading_name_change_at(t.uid(1)) IS NOT NULL, 'and the date is told');

-- reviews of blocked authors
SELECT t.server();
INSERT INTO public.blocked_authors VALUES (t.uid(1), t.uid(2));
INSERT INTO public.book_reviews VALUES (1, t.uid(2));
INSERT INTO public.book_review_replies VALUES (1, t.uid(2));
CREATE FUNCTION t.seen() RETURNS text LANGUAGE sql AS $$ SELECT (SELECT count(*) FROM public.book_reviews) || '/' || (SELECT count(*) FROM public.book_review_replies) $$;
GRANT USAGE ON SCHEMA t TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA t TO authenticated;
SELECT t.signed(1, 'aal1'); SET LOCAL ROLE authenticated; SELECT t.check(t.seen() = '0/0', 'hidden without the code'); RESET ROLE;
SELECT t.signed(1, 'aal2'); SET LOCAL ROLE authenticated; SELECT t.check(t.seen() = '1/1', 'shown with it'); RESET ROLE;
ROLLBACK;
SELECT 'stage196 assertions: PASS';
