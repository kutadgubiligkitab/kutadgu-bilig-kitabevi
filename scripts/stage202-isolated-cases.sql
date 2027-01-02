-- Stage 202 cases, run by scripts/stage202-isolated-postgres.sh. Not for production.
set client_min_messages = warning;
CREATE FUNCTION public.t_check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS
  $$ begin if ok is not true then raise exception 'FAIL: %', what; end if; end $$;
CREATE FUNCTION public.t_fails(sql text, want text, what text) RETURNS void LANGUAGE plpgsql AS $$
declare got text := 'no error';
begin
  begin execute sql; exception when others then got := sqlstate || ' ' || sqlerrm; end;
  if position(want in got) = 0 then raise exception 'FAIL: % (wanted %, got %)', what, want, got; end if;
end $$;

-- who may call what
SELECT public.t_check(NOT has_function_privilege('anon', f, 'execute') AND has_function_privilege('authenticated', f, 'execute'), 'grants ' || f)
FROM unnest(ARRAY['public.reading_admin_details(uuid)', 'public.reading_admin_save_details(uuid,text,text,text,jsonb)',
  'public.reading_admin_restore_details(uuid,bigint)', 'public.reading_admin_cover_source(uuid,text)',
  'public.reading_admin_update_digital(uuid,text,text,text)']) f;
SELECT public.t_check(NOT has_function_privilege('authenticated', f, 'execute') AND NOT has_function_privilege('anon', f, 'execute'), 'helper closed ' || f)
FROM unnest(ARRAY['private.reading_clean_line(text)', 'private.reading_details_snapshot(uuid)', 'private.reading_details_source(uuid)']) f;

-- a signed-in person who is not an admin, and an admin without the second step, are refused by every function
CREATE TABLE public.t_calls (sql text);
INSERT INTO public.t_calls VALUES
  ($$SELECT public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001')$$),
  ($$SELECT public.reading_admin_save_details('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'y', NULL, '{"title":"Old title","author":"Old author","cover":null}')$$),
  ($$SELECT public.reading_admin_restore_details('aaaaaaaa-0000-0000-0000-000000000001', 1)$$),
  ($$SELECT public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', 'p1')$$),
  ($$SELECT public.reading_admin_update_digital('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'y', NULL)$$);
GRANT SELECT ON public.t_calls TO authenticated;
SET test.admin = 'no';
SET ROLE authenticated;
SELECT public.t_fails(sql, '42501 Admin permission required', 'non-admin: ' || sql) FROM public.t_calls;
SELECT public.t_fails('SELECT * FROM public.reading_events', '42501', 'history table closed to a browser role');
SELECT public.t_fails('UPDATE public.reading_editions SET title = ''x''', '42501', 'editions table closed to a browser role');
RESET ROLE;
SET test.admin = 'yes';
SET test.aal = 'aal1';
SELECT public.t_fails(sql, '42501 AAL2 required', 'aal1: ' || sql) FROM public.t_calls;
RESET test.aal;
SELECT public.t_check((SELECT count(*) FROM public.reading_events) = 0 AND (SELECT title FROM public.reading_editions WHERE edition_key = 'dg-unlinked01') = 'Old title', 'refused calls wrote nothing');

-- editing an unlinked book
SELECT public.t_check(d->>'linked' = 'false' AND d->>'title' = 'Old title' AND d->'previous' = 'null'::jsonb
    AND d#>>'{source,versionId}' = 'bbbbbbbb-0000-0000-0000-000000000001' AND d->'own' = '["bbbbbbbb-0000-0000-0000-000000000001"]', 'details')
FROM (SELECT public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001') d) s;
SELECT public.t_check(public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', 'p1') = 'reading/x/p1/zoom.webp'
  AND public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', 'p2') = 'reading/x/p2/fit.webp'
  AND public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', NULL) = 'reading/x/cover.webp'
  AND public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', 'nope') IS NULL, 'cover source');

CREATE TABLE public.t_ctx AS SELECT '{"title":"Old title","author":"Old author","cover":null}'::jsonb AS seen,
  'https://www.kutadgubilik.com/__r2/book-covers/reading-edit/aaaaaaaa-0000-0000-0000-000000000001/11111111-2222-3333-4444-555555555555.jpg'::text AS cover;
CREATE FUNCTION public.t_save(p_title text, p_author text, p_cover text, p_seen jsonb) RETURNS jsonb LANGUAGE sql AS
  $$ SELECT public.reading_admin_save_details('aaaaaaaa-0000-0000-0000-000000000001', p_title, p_author, p_cover, p_seen) $$;

SELECT public.t_fails(format('SELECT public.t_save(''  '', NULL, NULL, %L)', seen), '22023 A title is required', 'empty title') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.t_save(repeat(''a'', 301), NULL, NULL, %L)', seen), '22023 Too long', 'long title') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.t_save(''x'', repeat(''a'', 201), NULL, %L)', seen), '22023 Too long', 'long author') FROM public.t_ctx;
SELECT public.t_fails('SELECT public.t_save(''x'', ''y'', NULL, NULL)', '22023', 'no seen values');
SELECT public.t_fails('SELECT public.t_save(''x'', ''y'', NULL, ''{"title":"Older","author":"Old author","cover":null}'')', '55006 state_changed', 'stale window');
SELECT public.t_fails(format('SELECT public.t_save(''x'', ''y'', %L, %L)', u, seen), '22023 The cover must be', 'cover url ' || u)
FROM public.t_ctx, unnest(ARRAY['https://example.com/a.jpg', 'javascript:alert(1)',
  replace(cover, '000000000001/', '000000000002/'), cover || '?x=1', replace(cover, '.jpg', '.svg'), replace(cover, 'https://', 'http://')]) u;
SELECT public.t_check((SELECT count(*) FROM public.reading_events) = 0, 'refused saves wrote nothing');

-- the text is cleaned: line breaks and runs of spaces become one space, control and direction characters go, the joiner stays
SELECT public.t_check(d->>'title' = E'يېڭى نامى \u200C تېكىست' AND d->>'author' = 'New author' AND d->>'cover' = (SELECT cover FROM public.t_ctx)
    AND d->'own' = '[]' AND d#>>'{previous,title}' = 'Old title' AND d#>>'{previous,author}' = 'Old author' AND d#>'{previous,cover}' = 'null', 'save')
FROM (SELECT public.t_save(E'  يېڭى\u202E   نامى\n\u200C تېكىست\u200B\u0007 ', E'\tNew \u00A0 author\uFEFF', cover, seen) d FROM public.t_ctx) s;
SELECT public.t_check(count(*) = 1 AND bool_and(actor = auth.uid() AND action = 'details_changed' AND created_at IS NOT NULL
    AND detail#>>'{before,title}' = 'Old title' AND detail#>>'{after,author}' = 'New author'), 'history says who, when, old and new')
FROM public.reading_events;
SELECT public.t_check((SELECT NOT prep_params ? 'useOwnCover' AND prep_params->>'fileId' = 'f' FROM public.reading_versions WHERE id = 'bbbbbbbb-0000-0000-0000-000000000001'), 'own page cover set aside');
-- saving the same again writes no second record
SELECT public.t_save(d->>'title', d->>'author', NULL, jsonb_build_object('title', d->>'title', 'author', d->>'author', 'cover', d->>'cover'))
FROM (SELECT public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001') d) s;
SELECT public.t_check((SELECT count(*) FROM public.reading_events) = 1, 'an unchanged save records nothing');

-- restoring the previous version
SELECT public.t_fails('SELECT public.reading_admin_restore_details(''aaaaaaaa-0000-0000-0000-000000000001'', 999999)', '55006 state_changed', 'unknown change');
SELECT public.t_check(d->>'title' = 'Old title' AND d->>'author' = 'Old author' AND d->'cover' = 'null' AND d->'own' = '["bbbbbbbb-0000-0000-0000-000000000001"]'
    AND d#>>'{previous,author}' = 'New author', 'restore')
FROM (SELECT public.reading_admin_restore_details('aaaaaaaa-0000-0000-0000-000000000001', (SELECT max(id) FROM public.reading_events)) d) s;
SELECT public.t_check((SELECT action = 'details_restored' AND actor = auth.uid() FROM public.reading_events ORDER BY id DESC LIMIT 1), 'restore is recorded');
SELECT public.t_fails('SELECT public.reading_admin_restore_details(''aaaaaaaa-0000-0000-0000-000000000001'', (SELECT min(id) FROM public.reading_events))', '55006 state_changed', 'an older change cannot be undone');
-- a change made by something else: nothing is offered and nothing is restored
UPDATE public.reading_editions SET title = 'Changed elsewhere' WHERE edition_key = 'dg-unlinked01';
SELECT public.t_check(public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001')->'previous' = 'null', 'no stale offer');
SELECT public.t_fails('SELECT public.reading_admin_restore_details(''aaaaaaaa-0000-0000-0000-000000000001'', (SELECT max(id) FROM public.reading_events))', '55006 state_changed', 'no stale restore');

-- the older save (PDF uploaded again) records history for an unlinked book too
SELECT public.reading_admin_update_digital('aaaaaaaa-0000-0000-0000-000000000001', ' Crop  title ', NULL, 'https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p1s0-0123456789abcdef-01234567.jpg');
SELECT public.t_check((SELECT title = 'Crop title' AND author IS NULL FROM public.reading_editions WHERE edition_key = 'dg-unlinked01')
  AND (SELECT detail#>>'{before,title}' = 'Changed elsewhere' FROM public.reading_events ORDER BY id DESC LIMIT 1), 'older save records history');

-- a linked book: title and author stay read-only
SELECT public.t_check(d->>'linked' = 'true' AND d#>>'{shop,title}' = (SELECT btrim(title) FROM public.books ORDER BY id LIMIT 1) AND d->'previous' = 'null', 'linked details show the shop values')
FROM (SELECT public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000002') d) s;
SELECT public.t_fails(c, '55006 A linked book', 'linked: ' || c) FROM unnest(ARRAY[
  $$SELECT public.reading_admin_save_details('aaaaaaaa-0000-0000-0000-000000000002', 'x', 'y', NULL, '{"title":"Own title","author":"Own author","cover":null}')$$,
  $$SELECT public.reading_admin_restore_details('aaaaaaaa-0000-0000-0000-000000000002', 1)$$,
  $$SELECT public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000002', NULL)$$]) c;
SELECT public.reading_admin_update_digital('aaaaaaaa-0000-0000-0000-000000000002', 'Other', 'Other', NULL);
SELECT public.t_check((SELECT title = 'Own title' AND author = 'Own author' FROM public.reading_editions WHERE edition_key = 'dg-linked0001'), 'linked title and author unchanged');
