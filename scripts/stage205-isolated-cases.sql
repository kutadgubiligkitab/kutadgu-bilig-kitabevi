-- Stage 205 cases, run by scripts/stage205-isolated-postgres.sh. Not for production.
set client_min_messages = warning;
CREATE FUNCTION public.t_check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS
  $$ begin if ok is not true then raise exception 'FAIL: %', what; end if; end $$;
CREATE FUNCTION public.t_fails(sql text, want text, what text) RETURNS void LANGUAGE plpgsql AS $$
declare got text := 'no error';
begin
  begin execute sql; exception when others then got := sqlstate || ' ' || sqlerrm; end;
  if position(want in got) = 0 then raise exception 'FAIL: % (wanted %, got %)', what, want, got; end if;
end $$;

-- who may call what, and who may touch the new table
SELECT public.t_check(NOT has_function_privilege('anon', f, 'execute') AND has_function_privilege('authenticated', f, 'execute'), 'grants ' || f)
FROM unnest(ARRAY['public.reading_admin_details(uuid)', 'public.reading_admin_save_details(uuid,text,text,text,jsonb,boolean,boolean)',
  'public.reading_admin_restore_details(uuid,bigint)', 'public.reading_admin_cover_source(uuid,text,uuid)',
  'public.reading_admin_update_digital(uuid,text,text,text)']) f;
SELECT public.t_check(NOT has_function_privilege('authenticated', f, 'execute') AND NOT has_function_privilege('anon', f, 'execute')
  AND has_function_privilege('service_role', f, 'execute'), 'server only ' || f)
FROM unnest(ARRAY['public.reading_cover_upload_begin(uuid,text,uuid)', 'public.reading_cover_upload_stored(text)',
  'public.reading_cover_uploads_expired(integer)', 'public.reading_cover_uploads_removed(text[])', 'public.reading_cover_files_in_use(text[])']) f;
SELECT public.t_check(NOT has_function_privilege(r, f, 'execute'), 'helper closed ' || f || ' ' || r)
FROM unnest(ARRAY['private.reading_cover_referenced(text)', 'private.reading_guard_cover()', 'private.reading_guard_shared_cover()', 'private.reading_names_edit_cover(text)']) f, unnest(ARRAY['anon','authenticated','service_role']) r;
SELECT public.t_check(NOT has_table_privilege(r, 'private.reading_cover_uploads', 'SELECT, INSERT, UPDATE, DELETE')
  AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'private.reading_cover_uploads'::regclass), 'upload table closed ' || r)
FROM unnest(ARRAY['anon','authenticated','service_role']) r;

CREATE TABLE public.t_ctx AS SELECT
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid AS book, 'aaaaaaaa-0000-0000-0000-000000000002'::uuid AS linked,
  'bbbbbbbb-0000-0000-0000-000000000001'::uuid AS v1,
  'book-covers/reading-edit/aaaaaaaa-0000-0000-0000-000000000001/11111111-2222-3333-4444-555555555555.jpg'::text AS key1,
  'book-covers/reading-edit/aaaaaaaa-0000-0000-0000-000000000001/22222222-2222-3333-4444-555555555555.jpg'::text AS key2;
CREATE FUNCTION public.t_url(k text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ select 'https://www.kutadgubilik.com/__r2/' || k $$;
CREATE FUNCTION public.t_seen() RETURNS jsonb LANGUAGE sql AS
  $$ select jsonb_build_object('title', d->'title', 'author', d->'author', 'cover', d->'cover', 'own', d->'own')
     from (select public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001') d) s $$;
CREATE FUNCTION public.t_save(p_title text, p_cover text, p_seen jsonb DEFAULT public.t_seen()) RETURNS jsonb LANGUAGE sql AS
  $$ SELECT public.reading_admin_save_details('aaaaaaaa-0000-0000-0000-000000000001', p_title, 'A', p_cover, p_seen) $$;
GRANT SELECT ON public.t_ctx TO authenticated, service_role;

-- a browser role cannot use the server's functions, even as an admin
SET test.admin = 'yes';
SET ROLE authenticated;
SELECT public.t_fails(format('SELECT public.reading_cover_upload_begin(%L, %L, %L)', book, key1, book), '42501', 'browser cannot record an upload') FROM public.t_ctx;
SELECT public.t_fails('SELECT * FROM private.reading_cover_uploads', '42501', 'browser cannot read uploads');
RESET ROLE;

-- M1: a linked book is refused whole, its cover included
UPDATE public.reading_editions SET cover_url = 'https://example.com/old.jpg' WHERE id = (SELECT linked FROM public.t_ctx);
SELECT public.t_fails(format('SELECT public.reading_admin_update_digital(%L, ''x'', ''y'', %s)', linked, c), '55006 A linked book', 'linked cover ' || c)
FROM public.t_ctx, unnest(ARRAY['NULL', quote_literal('https://example.com/new.jpg')]) c;
SELECT public.t_check((SELECT cover_url = 'https://example.com/old.jpg' AND title = 'Own title' FROM public.reading_editions WHERE id = (SELECT linked FROM public.t_ctx))
  AND NOT EXISTS (SELECT 1 FROM public.reading_events WHERE edition_id = (SELECT linked FROM public.t_ctx)), 'linked book unchanged');

-- M2: a well-formed address is not enough; the server must have recorded the stored file
SELECT public.t_fails(format('SELECT public.t_save(''x'', %L)', public.t_url(key1)), '55006 cover_not_stored', 'unrecorded upload') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.reading_cover_upload_begin(%L, %L, %L)', linked, replace(key1, '000000000001/', '000000000002/'), book), '55006 A linked book', 'no upload for a linked book') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.reading_cover_upload_begin(%L, %L, %L)', book, k, book), '22023', 'upload key ' || k)
FROM public.t_ctx, unnest(ARRAY[replace(key1, '000000000001/', '000000000002/'), 'book-covers/x.jpg', key1 || 'x', replace(key1, '.jpg', '.svg')]) k;
SELECT public.reading_cover_upload_begin(book, key1, book) FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.t_save(''x'', %L)', public.t_url(key1)), '55006 cover_not_stored', 'begun but not stored') FROM public.t_ctx;
SELECT public.reading_cover_upload_stored(key1) FROM public.t_ctx;

-- M4: another book cannot take it, and no other spelling of our storage is accepted, by any write
SELECT public.t_fails(format('UPDATE public.reading_editions SET cover_url = %L WHERE id = %L', u, linked), '22023', 'other book ' || u)
FROM public.t_ctx, unnest(ARRAY[public.t_url(key1), replace(public.t_url(key1), 'reading-edit', 'reading%2Dedit'),
  replace(public.t_url(key1), 'book-covers/', 'book-covers/./'), replace(public.t_url(key1), 'book-covers/', 'book-covers/x/../'),
  replace(public.t_url(key1), 'www.', ''), replace(public.t_url(key1), '__r2', '__R2'), '/__r2/' || key1,
  replace(public.t_url(key1), '/__r2/', E'/__r\t2/'), replace(public.t_url(key1), '/__r2/', E'\\__r2\\'), public.t_url(key1) || '?a=1']) u;
SELECT public.t_fails(format('INSERT INTO public.reading_editions (id, edition_key, kind, title, cover_url, status, audience) VALUES (gen_random_uuid(), ''dg-steal'', ''digital'', ''t'', %L, ''draft'', ''public'')', public.t_url(key1)), '22023', 'a new book cannot take it') FROM public.t_ctx;
-- a normal outside address and our other cover folders still work
UPDATE public.reading_editions SET cover_url = 'https://example.com/a%20b.jpg?x=1' WHERE id = (SELECT linked FROM public.t_ctx);
UPDATE public.reading_editions SET cover_url = 'https://www.kutadgubilik.com/__r2/book-covers/reading-crop/p1s0-0123456789abcdef-01234567.jpg' WHERE id = (SELECT linked FROM public.t_ctx);

-- M3 and L3: a cover save with the switches, all in one; the unfinished upload keeps its choice
INSERT INTO public.reading_versions (id, edition_id, version, status, prep_params)
SELECT 'bbbbbbbb-0000-0000-0000-000000000009', book, 'v9', 'uploading', '{"useOwnCover": true}' FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.t_save(''x'', NULL, %L)', public.t_seen() || '{"own": []}'), '55006 state_changed', 'stale cover settings');
SELECT public.t_fails('SELECT public.t_save(''x'', NULL, public.t_seen() - ''own'')', '22023', 'cover settings must be sent');
SELECT public.t_fails(format('SELECT public.reading_admin_save_details(%L, ''Half'', ''A'', NULL, public.t_seen(), true, NULL)', book), '22023 Choose both', 'bad switches') FROM public.t_ctx;
SELECT public.t_check((SELECT title = 'Old title' FROM public.reading_editions WHERE id = (SELECT book FROM public.t_ctx)), 'a refused switch saves no details either');
SELECT public.reading_admin_save_details(book, 'New title', 'A', public.t_url(key1), public.t_seen(), true, true) FROM public.t_ctx;
SELECT public.t_check((SELECT title = 'New title' AND is_kids AND kids_recommended_at IS NOT NULL AND cover_url = public.t_url((SELECT key1 FROM public.t_ctx))
  FROM public.reading_editions WHERE id = (SELECT book FROM public.t_ctx)), 'details and switches saved together');
SELECT public.t_check((SELECT NOT prep_params ? 'useOwnCover' FROM public.reading_versions WHERE id = (SELECT v1 FROM public.t_ctx))
  AND (SELECT prep_params->>'useOwnCover' = 'true' FROM public.reading_versions WHERE id = 'bbbbbbbb-0000-0000-0000-000000000009'), 'unfinished upload keeps its choice');
SELECT public.t_check(NOT EXISTS (SELECT 1 FROM private.reading_cover_uploads), 'the used upload is no longer pending');

-- M3: a newer cover choice blocks the restore; without one, only the touched version goes back
INSERT INTO public.reading_versions (id, edition_id, version, status, prep_params)
SELECT 'bbbbbbbb-0000-0000-0000-000000000008', book, 'v8', 'prepared', '{"useOwnCover": true}' FROM public.t_ctx;
SELECT public.t_check(public.reading_admin_details(book)->'previous' = 'null', 'no offer after a newer choice') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.reading_admin_restore_details(%L, %s)', book, (SELECT max(id) FROM public.reading_events)), '55006 state_changed', 'newer choice kept') FROM public.t_ctx;
DELETE FROM public.reading_versions WHERE id = 'bbbbbbbb-0000-0000-0000-000000000008';
SELECT public.reading_admin_restore_details(book, (SELECT max(id) FROM public.reading_events)) FROM public.t_ctx;
SELECT public.t_check((SELECT title = 'Old title' AND cover_url IS NULL FROM public.reading_editions WHERE id = (SELECT book FROM public.t_ctx))
  AND (SELECT prep_params->>'useOwnCover' = 'true' FROM public.reading_versions WHERE id = (SELECT v1 FROM public.t_ctx))
  AND (SELECT prep_params->>'useOwnCover' = 'true' FROM public.reading_versions WHERE id = 'bbbbbbbb-0000-0000-0000-000000000009'), 'restore');
-- restoring again brings the stored picture back, with no new upload record
SELECT public.reading_admin_restore_details(book, (SELECT max(id) FROM public.reading_events)) FROM public.t_ctx;
SELECT public.t_check((SELECT cover_url = public.t_url((SELECT key1 FROM public.t_ctx)) FROM public.reading_editions WHERE id = (SELECT book FROM public.t_ctx)), 'redo');

-- L1: the picture is read from the named version only
SELECT public.t_check(public.reading_admin_cover_source(book, 'p1', v1) = 'reading/x/p1/zoom.webp' AND public.reading_admin_cover_source(book, NULL, v1) = 'reading/x/cover.webp'
  AND public.reading_admin_cover_source(book, 'nope', v1) IS NULL, 'cover source') FROM public.t_ctx;
SELECT public.t_fails(format('SELECT public.reading_admin_cover_source(%L, ''p1'', %s)', book, v), '55006 state_changed', 'version ' || v)
FROM public.t_ctx, unnest(ARRAY[quote_literal('bbbbbbbb-0000-0000-0000-000000000009'), quote_literal('bbbbbbbb-0000-0000-0000-000000000002'), 'NULL']) v;

-- a non-admin and an admin without the second step are refused by every changed function
CREATE TABLE public.t_calls (sql text);
INSERT INTO public.t_calls VALUES
  ($$SELECT public.reading_admin_details('aaaaaaaa-0000-0000-0000-000000000001')$$),
  ($$SELECT public.reading_admin_save_details('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'y', NULL, '{"own":[]}', true, true)$$),
  ($$SELECT public.reading_admin_restore_details('aaaaaaaa-0000-0000-0000-000000000001', 1)$$),
  ($$SELECT public.reading_admin_cover_source('aaaaaaaa-0000-0000-0000-000000000001', 'p1', 'bbbbbbbb-0000-0000-0000-000000000001')$$),
  ($$SELECT public.reading_admin_update_digital('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'y', NULL)$$);
GRANT SELECT ON public.t_calls TO authenticated;
SET test.admin = 'no';
SET ROLE authenticated;
SELECT public.t_fails(sql, '42501 Admin permission required', 'non-admin: ' || sql) FROM public.t_calls;
RESET ROLE;
SET test.admin = 'yes';
SET test.aal = 'aal1';
SELECT public.t_fails(sql, '42501 AAL2 required', 'aal1: ' || sql) FROM public.t_calls;
RESET test.aal;

-- L2: unused pictures are taken after a while, used ones never
SET ROLE service_role;
SELECT public.reading_cover_upload_begin(book, key2, book) FROM public.t_ctx;
SELECT public.reading_cover_upload_stored(key2) FROM public.t_ctx;
SELECT public.t_check(public.reading_cover_uploads_expired(0) = '[]'::jsonb, 'a fresh upload is left alone, whatever is asked');
RESET ROLE;
UPDATE private.reading_cover_uploads SET created_at = now() - interval '2 hours';
SET ROLE service_role;
SELECT public.t_check(public.reading_cover_uploads_expired(60) = jsonb_build_array(key2), 'unused upload taken') FROM public.t_ctx;
SELECT public.t_check(public.reading_cover_uploads_expired(60) = jsonb_build_array(key2), 'returned again until removed') FROM public.t_ctx;
RESET ROLE;
SELECT public.t_fails(format('SELECT public.t_save(''x'', %L)', public.t_url(key2)), '55006 cover_not_stored', 'a taken upload cannot be saved') FROM public.t_ctx;
SET ROLE service_role;
SELECT public.reading_cover_uploads_removed(ARRAY[key2]) FROM public.t_ctx;
RESET ROLE;
SELECT public.t_check(NOT EXISTS (SELECT 1 FROM private.reading_cover_uploads), 'removed');

-- the older save (used when a PDF is uploaded again) claims the record too, so the clean-up cannot take the file after it
SET ROLE service_role;
SELECT public.reading_cover_upload_begin(book, key2, book) FROM public.t_ctx;
SELECT public.reading_cover_upload_stored(key2) FROM public.t_ctx;
RESET ROLE;
SELECT public.reading_admin_update_digital(book, 'Old title', 'A', public.t_url(key2)) FROM public.t_ctx;
SELECT public.t_check(NOT EXISTS (SELECT 1 FROM private.reading_cover_uploads), 'the older save claimed the upload');
SELECT public.reading_admin_update_digital(book, 'Old title', 'A', public.t_url(key1)) FROM public.t_ctx;

-- M4: a shop book and a promotion can never take a reading book's stored picture, however the address is written
CREATE TABLE public.t_shop AS SELECT min(id) AS id FROM public.books;
INSERT INTO public.store_hero_campaigns (image_url) VALUES ('https://example.com/h.jpg');
INSERT INTO public.store_hero_store_slides (image_url) VALUES ('https://example.com/s.jpg');
SELECT public.t_fails(format(q, u), '22023 A reading book', 'shared use: ' || q || ' ' || u)
FROM public.t_ctx, unnest(ARRAY[public.t_url(key1), replace(public.t_url(key1), 'reading-edit', 'reading%2Dedit'),
    replace(public.t_url(key1), 'book-covers/', 'book-covers%2F'), '/__r2/' || key1, upper(public.t_url(key1))]) u,
  unnest(ARRAY['UPDATE public.books SET image_url = %L WHERE id = (SELECT id FROM public.t_shop)',
    'UPDATE public.books SET gallery_images = jsonb_build_array(''https://example.com/a.jpg'', %L::text) WHERE id = (SELECT id FROM public.t_shop)',
    'UPDATE public.store_hero_campaigns SET image_url = %L', 'UPDATE public.store_hero_store_slides SET image_url = %L',
    'INSERT INTO public.store_hero_campaigns (image_url) VALUES (%L)']) q;
UPDATE public.books SET image_url = public.t_url('book-covers/book/x.webp'), title = title WHERE id = (SELECT id FROM public.t_shop);
-- a reference written before this rule still counts as use, and the row can still be edited otherwise
ALTER TABLE public.books DISABLE TRIGGER books_guard_reading_cover;
UPDATE public.books SET image_url = public.t_url((SELECT key2 FROM public.t_ctx)) WHERE id = (SELECT id FROM public.t_shop);
ALTER TABLE public.books ENABLE TRIGGER books_guard_reading_cover;
UPDATE public.books SET image_url = image_url, title = title WHERE id = (SELECT id FROM public.t_shop);
UPDATE public.reading_events SET detail = '{}' WHERE detail::text LIKE '%22222222-2222-3333-4444-555555555555%';
SELECT public.t_check(public.reading_cover_files_in_use(ARRAY[key2]) = jsonb_build_array(key2), 'in use: a shop book') FROM public.t_ctx;
UPDATE public.books SET image_url = NULL, gallery_images = NULL WHERE id = (SELECT id FROM public.t_shop);
SELECT public.t_check(public.reading_cover_files_in_use(ARRAY[key2]) = '[]'::jsonb, 'no longer used') FROM public.t_ctx;
UPDATE public.reading_editions SET cover_url = NULL WHERE id = (SELECT book FROM public.t_ctx);
SELECT public.t_check(public.reading_cover_files_in_use(ARRAY[key1]) = jsonb_build_array(key1), 'in use: the history') FROM public.t_ctx;
DELETE FROM public.reading_versions WHERE edition_id = (SELECT book FROM public.t_ctx);
UPDATE public.reading_editions SET published_version_id = NULL, status = 'draft' WHERE id = (SELECT book FROM public.t_ctx);
DELETE FROM public.reading_editions WHERE id = (SELECT book FROM public.t_ctx);
SELECT public.t_check(public.reading_cover_files_in_use(ARRAY[key1]) = '[]'::jsonb, 'a deleted book''s history keeps nothing') FROM public.t_ctx;
