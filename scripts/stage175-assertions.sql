-- Behaviour of Stage 175 on a throwaway database that already holds Stages 168, 169, 172, 173, 174 and 175. Never run on the live project.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 3) n;
INSERT INTO public.reading_member_profiles(user_id, display_name, rules_accepted_at)
  SELECT id, 'ئەزا ' || right(id::text, 1), now() FROM auth.users WHERE id::text LIKE '00000000-0000-4000-8000-00000000000_';
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', CASE WHEN n IS NULL THEN '' ELSE '00000000-0000-4000-8000-00000000000' || n END, true),
         set_config('request.jwt.claims', CASE WHEN n IS NULL THEN '' ELSE json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n)::text END, true) $$;
CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF; END $$;
CREATE FUNCTION pg_temp.code(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN others THEN RETURN SQLSTATE; END $$;
CREATE FUNCTION pg_temp.as_admin() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('test.uid', '00000000-0000-4000-8000-000000000001', true), set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-000000000001', 'aal', 'aal2')::text, true) $$;
INSERT INTO public.admin_users(user_id) VALUES ('00000000-0000-4000-8000-000000000001');

-- ---- book requests ----
SELECT pg_temp.check(private.reading_request_key('  «ئانا  يۇرت»! ') = private.reading_request_key('انا يۈرت'), 'spelling variants are one name: ' || private.reading_request_key('  «ئانا  يۇرت»! ') || ' / ' || private.reading_request_key('انا يۈرت'));
SELECT pg_temp.check(private.reading_request_key('Book ONE') = private.reading_request_key('book   one') AND private.reading_request_key('كىتاب ١٢') = private.reading_request_key('كىتاب 12'), 'case, spaces, digits');
SELECT pg_temp.check(private.reading_request_key('ئانا') <> private.reading_request_key('دەريا') AND private.reading_request_key('!!!') = '', 'different names stay apart');

SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_request_add('ئانا يۇرت', 'زوردۇن سابىر')->>'result' = 'ok', 'asked');
SELECT pg_temp.check(public.reading_request_add('  انا   يۈرت ')->>'result' = 'ok', 'again');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_book_requests) = 1, 'the same member counts once');
SELECT pg_temp.check(public.reading_request_add('   ')->>'result' = 'invalid' AND public.reading_request_add('!!')->>'result' = 'invalid' AND public.reading_request_add(repeat('a', 201))->>'result' = 'invalid', 'invalid');
SELECT public.reading_request_add('كىتاب ' || n) FROM generate_series(2, 5) n;
SELECT pg_temp.check(public.reading_request_add('كىتاب 6')->>'result' = 'limit', 'five a day');
SELECT pg_temp.check(public.reading_request_add('ئانا يۇرت')->>'result' = 'ok', 'an earlier one is still accepted, without counting');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(public.reading_request_add('انا يۈرت')->>'result' = 'ok', 'second member');
SELECT public.reading_request_add('ئانا يۇرتۇم');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_request_groups WHERE status = 'open') = 6, 'grouped');

SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_requests()$q$) = '42501', 'a member is not admin');
SELECT pg_temp.as_admin();
SELECT pg_temp.check((public.reading_admin_requests()->'items'->0->>'count')::int = 2 AND public.reading_admin_requests()->'items'->0->>'title' = 'ئانا يۇرت' AND public.reading_admin_requests()->'items'->0->>'author' = 'زوردۇن سابىر' AND (public.reading_admin_requests()->>'total')::int = 6, 'most asked on top: ' || public.reading_admin_requests()::text);
CREATE TEMP TABLE g AS SELECT title, id FROM public.reading_request_groups;
SELECT pg_temp.check(public.reading_admin_request_merge((SELECT id FROM g WHERE title = 'ئانا يۇرت'), (SELECT id FROM g WHERE title = 'ئانا يۇرتۇم'))->>'result' = 'ok', 'merged');
SELECT pg_temp.check((public.reading_admin_requests()->'items'->0->>'count')::int = 2 AND (public.reading_admin_requests()->>'total')::int = 5, 'a member in both counts once');
SELECT pg_temp.as_user(1);
SELECT pg_temp.check(public.reading_request_add('ئانا يۇرتۇم')->>'result' = 'ok', 'the merged spelling');
SELECT pg_temp.as_admin();
SELECT pg_temp.check((public.reading_admin_requests()->'items'->0->>'count')::int = 3 AND (public.reading_admin_requests()->>'total')::int = 5, 'joins the merged group');
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_request_merge(gen_random_uuid(), gen_random_uuid())$q$) = 'ok', 'unknown ids');

-- member 2 has the «يېڭى كىتاب» switch off and a phone; member 3 has a phone
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience) VALUES ('dg-asked', 'digital', 'ئانا يۇرت', 'published', 'public');
SELECT pg_temp.as_user(2);
SELECT public.reading_notify_settings_set('{"newBook": false}');
INSERT INTO public.push_tokens(token, user_id, platform) VALUES ('ExponentPushToken[m2]', '00000000-0000-4000-8000-000000000002', 'ios'), ('ExponentPushToken[m3]', '00000000-0000-4000-8000-000000000003', 'ios');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_admin_request_added((SELECT id FROM g WHERE title = 'ئانا يۇرت'), 'nothing')$q$) = '22023', 'only a book that is there');
SELECT pg_temp.check((public.reading_admin_request_added((SELECT id FROM g WHERE title = 'ئانا يۇرت'), 'dg-asked')->>'told')::int = 3, 'all three are told');
SELECT pg_temp.check(public.reading_admin_request_added((SELECT id FROM g WHERE title = 'ئانا يۇرت'), 'dg-asked')->>'result' = 'gone', 'once');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'request_added' AND body = 'سىز تەلەپ قىلغان كىتاب قوشۇلدى: ئانا يۇرت' AND data->>'editionId' = 'dg-asked' AND data->>'type' = 'new_book') = 3, 'in the bell for all');
SELECT pg_temp.check((SELECT array_agg(user_id::text ORDER BY 1) FROM public.push_outbox WHERE kind = 'request_added') = ARRAY['00000000-0000-4000-8000-000000000003'], 'phone only with the switch on and a phone');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_bell_list('books')->'items') i WHERE i->>'kind' = 'request_added'), 'under books');
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.reading_bell_list('talk')->'items') i WHERE i->>'kind' = 'request_added'), 'not under talk');
SELECT pg_temp.check(public.reading_sender_claim()->'messages' @> '[{"token": "ExponentPushToken[m3]"}]', 'sent to the phone');
SELECT pg_temp.as_admin();
SELECT pg_temp.check(public.reading_admin_request_reject((SELECT id FROM g WHERE title = 'كىتاب 2'))->>'result' = 'ok', 'rejected');
SELECT pg_temp.check((SELECT count(*) FROM public.reading_notices WHERE kind = 'request_added') = 3, 'reject tells nobody');
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(public.reading_request_add('كىتاب 2')->>'result' = 'limit', 'still five a day after a reject');

-- ---- downloads ----
SELECT pg_temp.as_user(NULL);
SELECT pg_temp.check(pg_temp.code($q$SELECT public.reading_download_manifest('dg-read')$q$) = '42501' AND pg_temp.code($q$SELECT public.reading_download_status('{dg-read}')$q$) = '42501' AND pg_temp.code($q$SELECT public.reading_request_add('x')$q$) = '42501', 'guests are refused');
CREATE TEMP TABLE e AS WITH x AS (INSERT INTO public.reading_editions (edition_key, kind, title, status, audience, published_at) VALUES ('dg-read', 'digital', 'Read me', 'published', 'public', now()) RETURNING id) SELECT id FROM x;
CREATE TEMP TABLE v AS WITH x AS (INSERT INTO public.reading_versions (id, edition_id, seq, version, status, page_count, verified_at, source_key) SELECT gen_random_uuid(), e.id, 1, 'v1', 'prepared', 30, now(), 'reading-source/x.pdf' FROM e RETURNING id) SELECT id FROM x;
UPDATE public.reading_editions SET published_version_id = (SELECT id FROM v) WHERE id = (SELECT id FROM e);
INSERT INTO public.reading_pages (version_id, ord, page_id, number, blank, fingerprint, fit_key, fit_width, fit_height, fit_bytes, zoom_key, zoom_width, zoom_height, zoom_bytes)
  SELECT v.id, n, 'p' || lpad(n::text, 4, '0'), n, false, substr(md5(n::text), 1, 16), 'k/fit' || n, 800, 1200, 1000, 'k/zoom' || n, 1600, 2400, 3000 FROM v, generate_series(1, 30) n;
SELECT pg_temp.as_user(2);
SELECT pg_temp.check(jsonb_array_length(public.reading_download_manifest('dg-read')->'pages') = 30 AND public.reading_download_manifest('dg-read')->'pages'->0->'fit'->>'bytes' = '1000' AND public.reading_download_manifest('dg-read')->'pages'->0->'zoom'->>'bytes' = '3000', 'manifest with sizes');
SELECT pg_temp.check(public.reading_download_manifest('dg-read')::text NOT LIKE '%k/fit%', 'no storage keys');
-- three more books that can be downloaded
INSERT INTO public.reading_editions (edition_key, kind, title, status, audience, published_at) SELECT 'dg-more' || n, 'digital', 'More ' || n, 'published', 'public', now() FROM generate_series(1, 3) n;
INSERT INTO public.reading_versions (id, edition_id, seq, version, status, page_count, verified_at, source_key)
  SELECT gen_random_uuid(), m.id, 1, 'v1', 'prepared', 2, now(), 'reading-source/' || m.edition_key || '.pdf' FROM public.reading_editions m WHERE m.edition_key LIKE 'dg-more_';
UPDATE public.reading_editions m SET published_version_id = x.id FROM public.reading_versions x WHERE x.edition_id = m.id AND m.edition_key LIKE 'dg-more_';
INSERT INTO public.reading_pages (version_id, ord, page_id, number, blank, fingerprint, fit_key, fit_width, fit_height, fit_bytes)
  SELECT m.published_version_id, n, 'p000' || n, n, false, substr(md5(m.edition_key || n), 1, 16), 'k/' || m.edition_key || n, 800, 1200, 1000
  FROM public.reading_editions m, generate_series(1, 2) n WHERE m.edition_key LIKE 'dg-more_';

CREATE FUNCTION pg_temp.take(k text) RETURNS text LANGUAGE sql AS $$ SELECT public.reading_download_pages(k, '{p0001}')->>'result' $$;
CREATE FUNCTION pg_temp.full(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT (public.reading_download_manifest(k)->>'dailyLimit')::boolean $$;
CREATE FUNCTION pg_temp.used() RETURNS integer LANGUAGE sql AS $$ SELECT count(*)::integer FROM public.reading_downloads WHERE user_id = auth.uid() $$;

SELECT pg_temp.check(public.reading_download_pages('dg-read', '{p0001,p0002,nope}')->'ids' = '["p0001","p0002"]'::jsonb, 'allowed');
SELECT pg_temp.check(pg_temp.used() = 1, 'one book');
SELECT pg_temp.check(pg_temp.take('dg-read') = 'ok', 'more pages of it');
SELECT pg_temp.check(pg_temp.used() = 1, 'a book counts once however many pages');
SELECT pg_temp.check(public.reading_download_pages('dg-read', '{nope}')->>'result' = 'ok' AND pg_temp.take('nothing') = 'gone', 'nothing to sign');
SELECT pg_temp.check(NOT pg_temp.full('dg-more2'), 'room left');
SELECT pg_temp.check(pg_temp.take('dg-more1') = 'ok', 'second');
SELECT pg_temp.check(pg_temp.take('dg-more2') = 'ok', 'third');
SELECT pg_temp.check(pg_temp.full('dg-more3') AND NOT pg_temp.full('dg-read'), 'said before starting, only for a new book');
SELECT pg_temp.check(pg_temp.take('dg-more3') = 'limit', 'no fourth new book');
SELECT pg_temp.check(pg_temp.used() = 3, 'the refused one is not kept');
SELECT pg_temp.check(pg_temp.take('dg-read') = 'ok' AND pg_temp.take('dg-more2') = 'ok', 'downloading one again is free');
-- a new version of a downloaded book («يېڭىلاش») is the same book
UPDATE public.reading_versions SET version = 'v2' WHERE id = (SELECT id FROM v);
SELECT pg_temp.check(pg_temp.take('dg-read') = 'ok', 'an update is free');
UPDATE public.reading_versions SET version = 'v1' WHERE id = (SELECT id FROM v);
-- the day turns at midnight in Istanbul
UPDATE public.reading_downloads SET day = (now() AT TIME ZONE 'Europe/Istanbul')::date - 1 WHERE user_id = auth.uid();
SELECT pg_temp.check(pg_temp.take('dg-more3') = 'ok', 'yesterday does not count today');
SELECT pg_temp.check((SELECT day = (now() AT TIME ZONE 'Europe/Istanbul')::date FROM public.reading_downloads WHERE user_id = auth.uid() AND edition_key = 'dg-more3'), 'Istanbul day');
SELECT pg_temp.check(pg_temp.take('dg-read') = 'ok', 'an old one is still free the next day');
SELECT pg_temp.check((SELECT day = (now() AT TIME ZONE 'Europe/Istanbul')::date - 1 FROM public.reading_downloads WHERE user_id = auth.uid() AND edition_key = 'dg-read'), 'and keeps its first day');
SELECT pg_temp.as_user(3);
SELECT pg_temp.check(pg_temp.take('dg-read') = 'ok', 'each member has their own');
SELECT pg_temp.check((SELECT array_agg(i->>'state' || ':' || coalesce(i->>'version', '-') ORDER BY i->>'editionId') FROM jsonb_array_elements(public.reading_download_status('{dg-read,gone,dg-read}')->'items') i) = ARRAY['ok:v1', 'removed:-'], 'status');
UPDATE public.reading_editions SET locked = true WHERE edition_key = 'dg-read';
SELECT pg_temp.check(public.reading_download_manifest('dg-read') = '{"locked": true}'::jsonb AND public.reading_download_pages('dg-read', '{p0001}')->>'result' = 'locked' AND public.reading_download_status('{dg-read}')->'items'->0->>'state' = 'locked', 'locked');
UPDATE public.reading_editions SET locked = false, status = 'hidden' WHERE edition_key = 'dg-read';
SELECT pg_temp.check(public.reading_download_manifest('dg-read') IS NULL AND public.reading_download_pages('dg-read', '{p0001}')->>'result' = 'gone' AND public.reading_download_status('{dg-read}')->'items'->0->>'state' = 'removed', 'hidden counts as removed');
UPDATE public.reading_editions SET status = 'published' WHERE edition_key = 'dg-read';

-- ---- the newest place wins ----
SELECT pg_temp.as_user(3);
SELECT public.reading_progress_save('dg-read', 10, 30, '{10}');
SELECT pg_temp.check(public.reading_progress_sync('dg-read', 5, 30, '{5}', now() - interval '1 hour')->>'result' = 'ok', 'late arrival');
SELECT pg_temp.check((SELECT page_number = 10 AND seen = '{5,10}' AND updated_at > now() - interval '1 minute' FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000003' AND edition_key = 'dg-read'), 'an older place does not replace a newer one, its pages still count');
SELECT pg_temp.check((public.reading_book_state('dg-read')->'position'->>'pageNumber')::int = 10 AND public.reading_book_state('dg-read') ? 'bookmarks', 'the state gives the place');
UPDATE public.reading_member_progress SET updated_at = now() - interval '2 days' WHERE user_id = '00000000-0000-4000-8000-000000000003';
SELECT public.reading_progress_sync('dg-read', 20, 30, '{20}', now() - interval '1 hour');
SELECT pg_temp.check((SELECT page_number = 20 AND updated_at BETWEEN now() - interval '61 minutes' AND now() - interval '59 minutes' FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000003' AND edition_key = 'dg-read'), 'a newer place wins, with its own time');
SELECT public.reading_progress_sync('dg-read', 25, 30, '{25}', now() + interval '1 day');
SELECT pg_temp.check((SELECT page_number = 25 AND updated_at <= now() FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000003' AND edition_key = 'dg-read'), 'a clock ahead is not believed');
SELECT public.reading_progress_hide('dg-read', true);
SELECT public.reading_progress_sync('dg-read', 26, 30, '{26}', now() - interval '1 hour');
SELECT pg_temp.check((SELECT hidden_at IS NOT NULL FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000003' AND edition_key = 'dg-read'), 'taken off the list after it was read: stays off');
SELECT public.reading_history_reset(true);
SELECT pg_temp.check(public.reading_progress_sync('dg-read', 7, 30, '{7}', now() - interval '1 hour')->>'result' = 'ignored' AND NOT EXISTS (SELECT 1 FROM public.reading_member_progress WHERE user_id = '00000000-0000-4000-8000-000000000003'), 'cleared stays cleared');
SELECT pg_temp.check(public.reading_book_state('dg-read')->'position' = 'null'::jsonb, 'no place');

-- ---- who may call what ----
SELECT pg_temp.check(NOT has_function_privilege('anon', f, 'EXECUTE') AND has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('service_role', f, 'EXECUTE'), f)
  FROM unnest(ARRAY['public.reading_request_add(text,text)', 'public.reading_admin_requests()', 'public.reading_admin_request_merge(uuid,uuid)', 'public.reading_admin_request_reject(uuid)',
    'public.reading_admin_request_added(uuid,text)', 'public.reading_download_manifest(text)', 'public.reading_download_pages(text,text[])', 'public.reading_download_status(text[])',
    'public.reading_progress_sync(text,integer,integer,integer[],timestamp with time zone)']) f;
SELECT pg_temp.check(NOT has_function_privilege('authenticated', 'private.reading_request_key(text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'private.reading_download_full(uuid,text)', 'EXECUTE'), 'helpers are private');
SELECT pg_temp.check(bool_and(c.relrowsecurity AND NOT has_table_privilege('authenticated', c.oid, 'SELECT') AND NOT has_table_privilege('anon', c.oid, 'SELECT')), 'tables are closed')
  FROM pg_class c WHERE c.relname IN ('reading_request_groups', 'reading_book_requests', 'reading_request_aliases', 'reading_downloads');
\echo 'STAGE175 assertions: PASS'
ROLLBACK;
