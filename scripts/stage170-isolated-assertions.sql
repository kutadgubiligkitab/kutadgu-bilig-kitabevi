-- Stage 170 assertions on a throwaway database. Never production.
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
\set as_admin1 'RESET ROLE; SELECT set_config(''request.jwt.claims'', ''{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal1"}'', false); SET ROLE authenticated;'
\set as_guest 'RESET ROLE; SELECT set_config(''request.jwt.claims'', '''', false); SET ROLE anon;'

RESET ROLE;
UPDATE public.books SET submission_status = 'pending' WHERE id = 43;
:as_admin
SELECT public.reading_admin_create_digital('Loose title', 'Loose author', NULL)->'edition'->>'id' AS d1 \gset
SELECT public.reading_admin_create_digital('Second title', '', NULL)->'edition'->>'id' AS d2 \gset
SELECT public.reading_admin_ensure_edition_for_book(42)->'edition'->>'id' AS b2 \gset
RESET ROLE;
CREATE TABLE public.s170_before AS SELECT id, to_jsonb(e) - 'book_id' AS rest FROM public.reading_editions e;
CREATE TABLE public.s170_books AS SELECT to_jsonb(b) AS row FROM public.books b;

-- only an admin with the second factor
:as_guest
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 41)$$, :'d1'), '42501');
:as_member
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 41)$$, :'d1'), '42501');
:as_admin1
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 41)$$, :'d1'), '42501');

:as_admin
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 9999)$$, :'d1'), 'P0002');
SELECT public.s_fails($$SELECT public.reading_admin_link_book(gen_random_uuid(), 41)$$, 'P0002');
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 43)$$, :'d1'), '22023');
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 42)$$, :'d1'), '23505');
-- a reading book made from a shop book stays with it
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, NULL)$$, :'b2'), '55006');
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 44)$$, :'b2'), '55006');

SELECT public.s_check(public.reading_admin_link_book(:'d1', 41)->>'bookId' = '41', 'link');
SELECT public.s_check(public.reading_admin_link_book(:'d1', 41)->>'bookId' = '41', 'the same link again is harmless');
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 41)$$, :'d2'), '23505');
SELECT public.s_fails(format($$SELECT public.reading_admin_link_book(%L, 44)$$, :'d1'), '55006');
SELECT public.s_check((public.reading_admin_get(:'d1')->'edition'->'bookId') = '41'::jsonb, 'admin sees the link');
RESET ROLE;
SELECT public.s_check((SELECT public._reading_meta(e)->'bookId' = '41'::jsonb AND public._reading_meta(e)->>'title' = 'Loose title' FROM public.reading_editions e WHERE e.id = :'d1'), 'linked: book id given, own title kept');
SELECT public.s_check((SELECT public._reading_meta(e)->'bookId' = 'null'::jsonb FROM public.reading_editions e WHERE e.id = :'d2'), 'not linked: no book id');
SELECT public.s_check((SELECT public._reading_meta(e)->'bookId' = '42'::jsonb FROM public.reading_editions e WHERE e.id = :'b2'), 'shop edition as before');
UPDATE public.books SET submission_status = 'pending' WHERE id = 41;
SELECT public.s_check((SELECT public._reading_meta(e)->'bookId' = 'null'::jsonb AND public._reading_meta(e)->>'title' = 'Loose title' FROM public.reading_editions e WHERE e.id = :'d1'), 'a shop book that is not approved is not offered, the reading book stays');
UPDATE public.books SET submission_status = 'approved' WHERE id = 41;
-- only book_id changed, and no book row
SELECT public.s_check(NOT EXISTS (SELECT 1 FROM public.reading_editions e JOIN public.s170_before s USING (id) WHERE to_jsonb(e) - 'book_id' <> s.rest), 'only book_id changes');
SELECT public.s_check(NOT EXISTS (SELECT to_jsonb(b) FROM public.books b EXCEPT SELECT row FROM public.s170_books), 'no book row changes');
-- a linked shop book cannot be deleted, as for shop editions
SELECT public.s_fails('DELETE FROM public.books WHERE id = 41', '23503');
-- a book-kind edition still needs a book and carries no own title
SELECT public.s_fails(format($$UPDATE public.reading_editions SET book_id = NULL WHERE id = %L$$, :'b2'), '23514');
SELECT public.s_fails(format($$UPDATE public.reading_editions SET title = 'x' WHERE id = %L$$, :'b2'), '23514');
-- choosing the linked shop book in the upload screen finds the same reading book
:as_admin
SELECT public.s_check(public.reading_admin_ensure_edition_for_book(41)->'edition'->>'id' = :'d1', 'no second edition for the book');
SELECT public.s_check(public.reading_admin_link_book(:'d1', NULL)->>'bookId' IS NULL, 'unlink');
RESET ROLE;
SELECT public.s_check((SELECT book_id IS NULL AND title = 'Loose title' FROM public.reading_editions WHERE id = :'d1'), 'unlinked, own data kept');
CREATE TABLE public.s170_done AS SELECT 1 AS ok;
