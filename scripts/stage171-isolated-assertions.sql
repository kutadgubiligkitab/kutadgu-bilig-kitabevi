-- Stage 171 assertions on a throwaway database. Never production.
CREATE FUNCTION public.s_check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', what; END IF; END $$;
CREATE FUNCTION public.s_fails(stmt text, code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> code THEN RAISE EXCEPTION 'FAIL % gave % (%), wanted %', stmt, SQLSTATE, SQLERRM, code; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL % did not fail', stmt;
END $$;
GRANT EXECUTE ON FUNCTION public.s_check(boolean, text), public.s_fails(text, text) TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

\set as_member 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"11111111-1111-4111-8111-111111111111","aal":"aal2"}'', false); SET ROLE authenticated;'
\set as_admin 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal2"}'', false); SET ROLE authenticated;'
\set as_guest 'RESET ROLE; SELECT set_config(''request.jwt.claims'', '''', false); SET ROLE anon;'
\set as_service 'RESET ROLE; SET ROLE service_role;'

-- A published book with a version, pages, an upload and a job, plus everything members can attach to it.
CREATE FUNCTION public.s_book(p_key text, p_title text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE ed uuid := gen_random_uuid(); b jsonb; vid uuid; up uuid; fid text := 's1-10-' || md5(p_key) || md5(p_key);
  member uuid := '11111111-1111-4111-8111-111111111111'; cm uuid;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title, cover_url)
    VALUES (ed, p_key, 'digital', p_title, 'https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p1s0-' || right(fid, 16) || '-aaaaaaaa.jpg');
  INSERT INTO public.reading_permissions (edition_id, confirmed_by, confirmed_at) VALUES (ed, '22222222-2222-4222-8222-222222222222', now());
  PERFORM set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal2"}', true);
  b := public.reading_admin_begin_version(ed, 'a.pdf', 10, 5242880);
  vid := (b->>'versionId')::uuid; up := (b->>'uploadId')::uuid;
  PERFORM public.reading_admin_bind_upload(vid, fid, ARRAY[]::integer[], 1, false, false);
  PERFORM public.reading_admin_mark_storage(up, 'production');
  PERFORM public.reading_admin_record_part(up, 1, 'e', 10);
  PERFORM public.reading_admin_complete_upload(up, 10);
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint)
    VALUES (vid, 'p1', 1, 1, 'reading-pages/' || vid || '/a1/p1.fit.webp', 100, 140, repeat('a', 16));
  UPDATE public.reading_jobs SET status = 'succeeded' WHERE version_id = vid;
  UPDATE public.reading_versions SET status = 'prepared', verified_at = now(), page_count = 1 WHERE id = vid;
  PERFORM set_config('kutadgu.publish_job', 'test', true);
  UPDATE public.reading_editions SET status = 'published', audience = 'public', published_version_id = vid, published_at = now() WHERE id = ed;
  INSERT INTO public.reading_bookmarks (user_id, edition_key, page_id, page_number) VALUES (member, p_key, 'p1', 1);
  INSERT INTO public.reading_likes (user_id, edition_key) VALUES (member, p_key);
  INSERT INTO public.reading_member_progress (user_id, edition_key, page_number, page_count) VALUES (member, p_key, 1, 1);
  INSERT INTO public.reading_comments (edition_key, user_id, body) VALUES (p_key, member, 'ئىنكاس') RETURNING id INTO cm;
  INSERT INTO public.reading_comment_reports (reporter_id, comment_id, author_name, edition_key, snapshot, reason)
    VALUES (member, cm, 'a', p_key, 'ئىنكاس', 'spam');
  INSERT INTO public.reading_posts (user_id, topic, title, body, edition_key) VALUES (member, 'books', 'ماۋزۇ ' || p_key, 'يازما ' || p_title, p_key);
  INSERT INTO public.reading_notices (user_id, kind, title, body, data, dedupe_key)
    VALUES (member, 'author_book', 't', 'b', jsonb_build_object('type', 'new_book', 'editionId', p_key), 'n:' || p_key);
  INSERT INTO public.push_outbox (kind, title, body, data, dedupe_key)
    VALUES ('new_book', 't', 'b', jsonb_build_object('type', 'new_book', 'editionId', p_key), 'new-book:' || p_key);
  INSERT INTO public.reading_author_announced (edition_key) VALUES (p_key) ON CONFLICT DO NOTHING;
  INSERT INTO public.reading_view_stats (edition_id) VALUES (ed);
  RETURN ed;
END $$;

RESET ROLE;
SELECT public.s_book('dg-t171a', 'بىرىنچى') AS a \gset
SELECT public.s_book('dg-t171b', 'ئىككىنچى') AS b \gset
SELECT public.s_book('dg-t171c', 'ئۈچىنچى') AS c \gset
CREATE TABLE public.s171_books AS SELECT to_jsonb(b) AS row FROM public.books b;
CREATE TABLE public.s171_other AS SELECT
  (SELECT to_jsonb(e) FROM public.reading_editions e WHERE e.id = :'b') AS edition,
  (SELECT count(*) FROM public.reading_pages p JOIN public.reading_versions v ON v.id = p.version_id WHERE v.edition_id = :'b') AS pages;

-- only the server key may call these
:as_guest
SELECT public.s_fails(format($$SELECT public.reading_admin_delete_edition(%L)$$, :'a'), '42501');
:as_member
SELECT public.s_fails(format($$SELECT public.reading_admin_delete_edition(%L)$$, :'a'), '42501');
:as_admin
SELECT public.s_fails(format($$SELECT public.reading_admin_delete_edition(%L)$$, :'a'), '42501');
SELECT public.s_fails($$SELECT public.reading_storage_cleanup_pending(0)$$, '42501');

:as_service
SELECT public.s_fails($$SELECT public.reading_admin_delete_edition(gen_random_uuid())$$, 'P0002');
-- while a publish holds the edition
RESET ROLE;
INSERT INTO public.reading_edition_leases (edition_id, token, until) VALUES (:'a', gen_random_uuid(), now() + interval '1 minute');
:as_service
SELECT public.s_fails(format($$SELECT public.reading_admin_delete_edition(%L)$$, :'a'), '55P03');
RESET ROLE;
DELETE FROM public.reading_edition_leases;

-- a published, public book is deleted
:as_service
SELECT public.reading_admin_delete_edition(:'a') AS r \gset
SELECT public.s_check((:'r'::jsonb)->>'editionKey' = 'dg-t171a' AND (:'r'::jsonb)->>'repeat' = 'false' AND (:'r'::jsonb)->>'busy' = 'false', 'deleted');
SELECT public.s_check((public.reading_admin_delete_edition(:'a')->>'cleanupId') = (:'r'::jsonb)->>'cleanupId', 'a repeat returns the same cleanup record');
SELECT public.s_check(public.reading_storage_cleanup_get(((:'r'::jsonb)->>'cleanupId')::uuid)->>'editionId' = :'a', 'cleanup knows the edition');
SELECT public.s_check(public.reading_storage_cleanup_get(((:'r'::jsonb)->>'cleanupId')::uuid)->>'coverUrl' LIKE '%reading-crop%', 'and the cover');
SELECT public.s_check(jsonb_array_length(public.reading_storage_cleanup_get(((:'r'::jsonb)->>'cleanupId')::uuid)->'keptCovers') = 2, 'the other books keep their covers');
SELECT public.s_check(jsonb_array_length(public.reading_storage_cleanup_get(((:'r'::jsonb)->>'cleanupId')::uuid)->'versionIds') = 1, 'one version to clean');
SELECT public.s_check(public.reading_storage_cleanup_pending(0) ? ((:'r'::jsonb)->>'cleanupId'), 'listed as unfinished');
SELECT public.s_check(public.reading_storage_cleanup_pending(120) = '[]'::jsonb, 'but not yet old enough for the scheduled pass');
SELECT public.reading_storage_cleanup_done(((:'r'::jsonb)->>'cleanupId')::uuid);
SELECT public.s_check(public.reading_storage_cleanup_pending(0) = '[]'::jsonb, 'done');

RESET ROLE;
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_editions WHERE id = :'a'), 'edition gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_versions WHERE edition_id = :'a'), 'versions gone');
SELECT public.s_check((SELECT count(*) FROM public.reading_pages) = 2 AND (SELECT count(*) FROM public.reading_uploads) >= 2, 'its pages gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = :'a'), 'permission gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_view_stats WHERE edition_id = :'a'), 'views gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_events WHERE edition_id = :'a'), 'events gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_bookmarks WHERE edition_key = 'dg-t171a'), 'bookmarks gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_likes WHERE edition_key = 'dg-t171a'), 'likes gone');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_member_progress WHERE edition_key = 'dg-t171a'), 'progress gone');
SELECT public.s_check((SELECT status FROM public.reading_comments WHERE edition_key = 'dg-t171a') = 'removed', 'comment hidden, not destroyed');
SELECT public.s_check((SELECT status FROM public.reading_comment_reports WHERE edition_key = 'dg-t171a') = 'removed', 'its report is closed');
SELECT public.s_check((SELECT edition_key IS NULL AND status = 'visible' FROM public.reading_posts WHERE title = 'ماۋزۇ dg-t171a'), 'post stays, without the book');
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_notices WHERE data->>'editionId' = 'dg-t171a'), 'notice gone');
SELECT public.s_check((SELECT status FROM public.push_outbox WHERE dedupe_key = 'new-book:dg-t171a') = 'skipped', 'unsent message not sent');
-- the other books are exactly as they were
SELECT public.s_check((SELECT to_jsonb(e) FROM public.reading_editions e WHERE e.id = :'b') = (SELECT edition FROM public.s171_other), 'other edition unchanged');
SELECT public.s_check((SELECT count(*) FROM public.reading_pages p JOIN public.reading_versions v ON v.id = p.version_id WHERE v.edition_id = :'b') = (SELECT pages FROM public.s171_other), 'other pages kept');
SELECT public.s_check((SELECT count(*) FROM public.reading_likes) = 2 AND (SELECT count(*) FROM public.reading_bookmarks) = 2 AND (SELECT count(*) FROM public.reading_member_progress) = 2, 'other members data kept');
SELECT public.s_check((SELECT count(*) FROM public.reading_comments WHERE status = 'visible') = 2 AND (SELECT count(*) FROM public.reading_posts WHERE edition_key IS NOT NULL) = 2, 'other comments and links kept');

-- a hidden book linked to a shop book: only the reading edition goes
UPDATE public.reading_editions SET status = 'hidden', book_id = 41 WHERE id = :'b';
-- and one that is being prepared right now
UPDATE public.reading_jobs SET status = 'running' WHERE version_id IN (SELECT id FROM public.reading_versions WHERE edition_id = :'c');
:as_service
SELECT public.s_check(public.reading_admin_delete_edition(:'b')->>'busy' = 'false', 'hidden book deleted');
SELECT public.s_check(public.reading_admin_delete_edition(:'c')->>'busy' = 'true', 'the Worker is told a preparation was running');
RESET ROLE;
SELECT public.s_check(NOT EXISTS (SELECT to_jsonb(b) FROM public.books b EXCEPT SELECT row FROM public.s171_books)
  AND (SELECT count(*) FROM public.books) = (SELECT count(*) FROM public.s171_books), 'no shop book changes');
SELECT public.s_check((SELECT count(*) FROM public.reading_editions WHERE edition_key LIKE 'dg-t171%') = 0, 'all gone');

CREATE TABLE public.s171_done AS SELECT 1 AS ok;
