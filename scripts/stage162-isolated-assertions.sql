\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
-- Assertions for STAGE162 on a throwaway database. See stage162-isolated-run.sh.
CREATE SCHEMA test;
CREATE FUNCTION test.ok(p_condition boolean, p_name text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_condition IS NOT TRUE THEN RAISE EXCEPTION 'FAIL %', p_name; END IF;
  RETURN 'PASS ' || p_name;
END $$;
CREATE FUNCTION test.found(p_search text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(item->>'title', ',' ORDER BY item->>'title'), '')
  FROM jsonb_array_elements(public.query_public_book_catalog(jsonb_build_object('search', p_search))->'items') AS item
$$;

INSERT INTO public.books (title, author, price, isbn) VALUES
  ('old-form', 'a', 10, '7537129703'),
  ('new-form', 'a', 10, '9787228000005'),
  ('x-form', 'a', 10, '097522980X'),
  ('wrong-check', 'a', 10, '7537129704'),
  ('french', 'a', 10, '9791090636071');

SELECT test.ok(private.kutadgu_isbn_forms('978-7-5371 2970-1') = ARRAY['9787537129701','7537129703'], '13 digits give the 10 digit form');
SELECT test.ok(private.kutadgu_isbn_forms('7537129704') = ARRAY['7537129704'], 'a wrong check digit has one form');
SELECT test.ok(private.kutadgu_isbn_forms('9791090636071') = ARRAY['9791090636071'], '979 has no 10 digit form');
SELECT test.ok(private.kutadgu_isbn_forms(NULL) = '{}'::text[] AND private.kutadgu_isbn_forms('X') = ARRAY['X'] AND private.kutadgu_isbn_forms('abc') = '{}'::text[], 'odd input is safe');

SELECT test.ok(test.found('9787537129701') = 'old-form', 'scanning 13 digits finds the 10 digit book');
SELECT test.ok(test.found('978-7537129701') = 'old-form', 'hyphens are ignored');
SELECT test.ok(test.found('7537129703') = 'old-form', 'the number as stored still finds it');
SELECT test.ok(test.found('7228000005') = 'new-form', 'the 10 digit form finds the 13 digit book');
SELECT test.ok(test.found('9780975229804') = 'x-form', 'an X check digit converts');
SELECT test.ok(test.found('9787537129704') = '', 'a wrong check digit is not converted');
SELECT test.ok(test.found('old-form') = 'old-form', 'title search is unchanged');

SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","aal":"aal2","role":"authenticated"}', false) <> '';
SELECT test.ok((public.admin_preview_book_volume_members(NULL, '9787537129701')->0->>'title') = 'old-form', 'add to set finds the other form');
SELECT test.ok((public.admin_preview_book_volume_members(NULL, '978 7537129701')->0->>'title') = 'old-form', 'add to set ignores spaces');
SELECT test.ok(jsonb_array_length(public.admin_preview_book_volume_members(NULL, '9787000000009')) = 0, 'an unknown number finds nothing');

INSERT INTO public.analytics_events (event_name, search_query, result_count) VALUES
  ('search', '9787537129701', 0), ('search', '9787000000009', 0);
SELECT test.ok((public.get_kutadgu_missing_searches(7)->>'total_words')::int = 1
  AND (public.get_kutadgu_missing_searches(7)->>'words_found_now')::int = 1, 'the report knows the other form is in the shop');

SELECT test.ok((SELECT string_agg(isbn, ',' ORDER BY id) FROM public.books)
  = '7537129703,9787228000005,097522980X,7537129704,9791090636071', 'no stored number changed');
